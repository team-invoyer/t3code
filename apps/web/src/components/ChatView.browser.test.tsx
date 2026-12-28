import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  IssueTrackerKind,
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WS_METHODS,
  type McpGatewayServers,
  type OrchestrationV2ThreadLaunchInput,
  type ThreadIssueLink,
  type VcsStatusStreamEvent,
} from "@t3tools/contracts";
import { HARNESS_PROJECT_WS_METHODS } from "@t3tools/contracts/harnessProjects";
import {
  HARNESS_QUESTIONS_WS_METHODS,
  type HarnessAskedQuestions,
  type HarnessQuestionsListInput,
} from "@t3tools/contracts/harnessQuestions";
import {
  CCD_TOOL_NAMES,
  CCD_WRAP_UP_MESSAGE_ID_PREFIX,
  type CcdTurnEvent,
} from "@t3tools/contracts/harnessCcd";
import { HARNESS_TOOLS_WS_METHODS } from "@t3tools/contracts/harnessTools";
import {
  HARNESS_WAITING_WS_METHODS,
  type HarnessOwnerCard,
  type HarnessSettingsCard,
  HarnessWaitingError,
  type HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessNextStep,
  type HarnessReadyToArchive,
} from "@t3tools/contracts/harnessSessions";
import { DEFAULT_CLIENT_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  TICKET_WS_METHODS,
  TicketError,
  type TicketCommentsPage,
  type TicketDetail,
  type TicketSummary,
  type TicketMergeResult,
  type TicketPullRequestHead,
  type TicketWriteResult,
} from "@t3tools/contracts/tickets";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { openCommandPalette } from "~/commandPaletteBus";
import { refreshProjects } from "~/components/harness/HarnessDataProviders";
import { refreshTicketsToday } from "~/components/harness/tickets/ticketsQuery";
import { refreshWaitingItems } from "~/components/harness/waiting/harnessWaitingData";
import { toastManager } from "~/components/ui/toast";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  announceWaitingItems,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  updateSteps,
  rejectPendingCommand,
  threadWithHistory,
  updateServerSettings,
  updateThread,
  withFailure,
  withOpenQuestion,
  withToolResult,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { chatStep } from "../../test/chatSteps";
import { act, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// A new Invoyer token calls refreshProjects; the mounted Projects reader must ask the server again.
it("refreshProjects makes the mounted projects reader read the list again", async () => {
  using _environment = installFakeEnvironment([]);
  let lists = 0;
  using _list = answerRpc(HARNESS_PROJECT_WS_METHODS.list, () => {
    lists += 1;
    return Effect.succeed({ root: "~/Code", projects: [] });
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/today"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  // An earlier test may have left the shared query pending, which only a refresh replaces.
  await vi.waitFor(
    () => {
      if (lists === 0) refreshProjects();
      expect(lists).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
  const answered = lists;

  refreshProjects();
  await vi.waitFor(() => expect(lists).toBeGreaterThan(answered));
});

// The owner posts a comment again when it looks unposted, so a lost answer must not read as "Not posted".
it("a ticket comment whose answer was lost reads as not confirmed", async () => {
  using _environment = installFakeEnvironment([]);
  using _get = answerRpc(TICKET_WS_METHODS.ticketsGet, () =>
    Effect.succeed({
      code: "KAS-100",
      title: "Buyer journey",
      stage: 6,
      stageLabel: null,
      blockedReason: null,
      status: null,
      project: null,
      parentCode: null,
      gameplan: null,
      scope: null,
      acceptanceCriteria: null,
      testQaPlan: null,
      flowchart: null,
      estimatedHours: null,
      loggedHours: null,
      handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
    } satisfies TicketDetail),
  );
  using _comments = answerRpc(TICKET_WS_METHODS.ticketsComments, () =>
    Effect.succeed({ comments: [], nextPage: null, total: 0 } satisfies TicketCommentsPage),
  );
  let end: Effect.Effect<never, TicketError> = Effect.interrupt;
  using _post = answerRpc(TICKET_WS_METHODS.ticketsPostComment, () => end);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/tickets/KAS-100"] }));
  await router.load();
  await using app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const box = page.getByRole("textbox", { name: "Comment to the client" });
  const post = async () => {
    await userEvent.fill(box, "Quick question");
    await userEvent.click(page.getByRole("button", { name: "Post", exact: true }));
  };
  await post();
  await expect.element(page.getByText(/^Not confirmed: /u)).toBeVisible();
  // The draft goes, so a second click cannot post it twice.
  await expect.element(box).toHaveValue("");
  expect(app.container.textContent).not.toContain("Not posted");

  end = Effect.fail(
    new TicketError({ operation: "postComment", reason: "rejected", detail: "Invoyer said no" }),
  );
  await post();
  await expect.element(page.getByText("Not posted: Invoyer said no")).toBeVisible();
  await expect.element(box).toHaveValue("Quick question");
});

it.each([
  ["Tickets", "/tickets", "KAS-120"],
  // Listed for its open session only, not on the day's plan.
  ["Today", "/today", "KAS-121"],
])(
  "%s shows the stage its ticket's page just read, without waiting for the next minute",
  async (_page, path, code) => {
    using _environment = installFakeEnvironment([]);
    using invoyer = fakeInvoyer(6);
    using _today = answerRpc(
      TICKET_WS_METHODS.ticketsToday,
      (input: { readonly withOpen?: boolean }) =>
        Effect.succeed(
          input.withOpen === true || path === "/tickets"
            ? ([
                {
                  code,
                  title: "Buyer journey",
                  stage: invoyer.stage,
                  stageLabel: null,
                  blockedReason: null,
                  project: null,
                  severityLabel: null,
                  dailyStatusLabel: null,
                  finished: false,
                },
              ] satisfies TicketSummary[])
            : [],
        ),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
    await using screen = await openApp(path, router);
    const link = () => screen.container.querySelector(`a[href="/tickets/${code}"]`);
    // An earlier test may have left the shared list cached, which only a refresh replaces.
    refreshTicketsToday();
    await vi.waitFor(() => expect(link()?.textContent).toMatch(/6$/));

    invoyer.stage = 7;
    await userEvent.click(link()!);
    await expect
      .element(page.getByRole("textbox", { name: "Comment to the client" }))
      .toBeVisible();
    expect(invoyer.requests).toBe(1);
    await act(() => router.history.back());
    await vi.waitFor(() => expect(link()?.textContent).toMatch(/7$/));
  },
);

it.each([
  ["/today", "KAS-140"],
  ["/parts/brainstorm", "KAS-141"],
])(
  "%s lists a ticket once its session starts and drops it once that is archived",
  async (path, code) => {
    const session = harnessThread(`thread-starts-${code}`);
    const started = { ...session, issues: [invoyerLink(code)] };
    using _environment = installFakeEnvironment([session]);
    let open = false;
    let reads = 0;
    using _today = answerRpc(TICKET_WS_METHODS.ticketsToday, () => {
      reads += 1;
      return Effect.succeed(
        open
          ? ([
              {
                code,
                title: "Buyer journey",
                stage: 2,
                stageLabel: null,
                blockedReason: null,
                project: null,
                severityLabel: null,
                dailyStatusLabel: null,
                finished: false,
              },
            ] satisfies TicketSummary[])
          : [],
      );
    });
    using _coordinators = answerRpc(HARNESS_TOOLS_WS_METHODS.ticketCoordinators, () =>
      Effect.succeed(open ? [{ code, threadId: session.id, state: "working" as const }] : []),
    );
    await using screen = await openApp(path);
    const row = () => screen.container.querySelector(`a[href="/tickets/${code}"]`);
    // An earlier test may have left the shared list cached, which only a refresh replaces.
    refreshTicketsToday();
    await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
    expect(row()).toBeNull();

    open = true;
    updateThread(started);
    await vi.waitFor(() => expect(row()).not.toBeNull());
    await expect.element(page.getByRole("button", { name: `Continue ${code}` })).toBeVisible();

    open = false;
    // Archiving takes a session out of the open ones.
    updateThread({ ...started, deleted: true });
    await vi.waitFor(() => expect(row()).toBeNull());
  },
);

// Before the tests that open Waiting on you without answering its cards: their read stays pending.
it("a refused action on Waiting on you says why, and a booking that works shows no error", async () => {
  using _environment = installFakeEnvironment([]);
  using _styles = await appStyles();
  using toast = vi.spyOn(toastManager, "add");
  const AT = "2026-12-28T09:00:00.000Z";
  const entry = (id: string): HarnessOwnerCard => ({
    id,
    threadId: "thread-1",
    ticketCode: "KAS-042",
    createdAt: AT,
    unconfirmedAt: null,
    proposal: { kind: "timeEntry", hours: 1.5, description: id, chain: null, runningTotal: null },
    seen: `seen-${id}`,
  });
  const refuse = (detail: string) =>
    Effect.fail(new HarnessWaitingError({ operation: "test", reason: "unexpected", detail }));
  const gone = "The card is gone: it was decided already, or a newer one took its place.";
  let cards = [entry("works"), entry("gone"), entry("gone too")];
  using _cards = answerRpc(HARNESS_WAITING_WS_METHODS.cards, () => Effect.succeed(cards));
  using _act = answerRpc(
    HARNESS_WAITING_WS_METHODS.actOnCard,
    ({ id }: { readonly id: string }) => {
      cards = cards.filter((card) => card.id !== id);
      return id === "works"
        ? Effect.succeed({ outcome: "confirmed", message: "Booked.", code: "KAS-042" })
        : refuse(gone);
    },
  );
  const folder = "~/Code/shop";
  let settings: ReadonlyArray<HarnessSettingsCard> = [
    { folder, sources: [], seen: "seen-1", threadIds: [] },
  ];
  using _settings = answerRpc(HARNESS_WAITING_WS_METHODS.settingsCards, () =>
    Effect.succeed(settings),
  );
  using _approve = answerRpc(HARNESS_WAITING_WS_METHODS.approveSettings, () => {
    settings = [];
    return refuse("The settings changed since you read them.");
  });
  let items: ReadonlyArray<HarnessWaitingServerItem> = [
    { kind: "notice", id: "n1", title: "A notice", body: "Why.", threadId: null, since: AT },
  ];
  using _items = answerRpc(HARNESS_WAITING_WS_METHODS.items, () => Effect.succeed(items));
  using _dismiss = answerRpc(HARNESS_WAITING_WS_METHODS.dismissNotice, () => {
    items = [];
    return refuse("The notice could not be removed.");
  });
  await using screen = await openApp("/waiting");
  // An earlier test may have left the shared list cached.
  refreshWaitingItems();
  const row = (id: string) => screen.container.querySelector(`[data-harness-waiting-item="${id}"]`);
  /** Clicks the row's button, then `button` in the dialog `name` if that opens one. */
  const decide = async (id: string, name?: string, button?: string) => {
    await vi.waitFor(() => expect(row(id)).not.toBeNull());
    await userEvent.click(row(id)!.querySelector("button")!);
    if (name !== undefined) {
      // By name: a toast is a dialog too.
      const dialog = page.getByRole("dialog", { name });
      await userEvent.click(dialog.getByRole("button", { name: button! }));
      await expect.element(dialog).not.toBeInTheDocument();
    }
    await vi.waitFor(() => expect(row(id)).toBeNull());
  };
  const timeEntry = "Time entry on KAS-042";
  await decide("card:works", timeEntry, "Book 1.5h");
  expect(toast).not.toHaveBeenCalled();

  await decide("card:gone", timeEntry, "Book 1.5h");
  await expect.element(page.getByText(gone)).toBeVisible();
  await decide("card:gone too", timeEntry, "Dismiss");
  await decide(`settings:${folder}`, "Claude settings in this folder", "Approve settings");
  await decide("notice:n1");
  expect(toast.mock.calls).toEqual(
    [
      gone,
      gone,
      "The settings changed since you read them.",
      "The notice could not be removed.",
    ].map((title) => [{ type: "error", title }]),
  );
});

it("counts and lists settings that hold a session as soon as it is held, and no longer once approved", async () => {
  const session = {
    ...harnessThread("thread-held-by-settings", "KAS-142"),
    issues: [invoyerLink("KAS-142")],
  };
  using _environment = installFakeEnvironment([session]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  // Wide enough for the sidebar.
  await page.viewport(1440, 900);
  const folder = "~/Code/akieron-com";
  let cards: ReadonlyArray<HarnessSettingsCard> = [];
  using _cards = answerRpc(HARNESS_WAITING_WS_METHODS.settingsCards, () => Effect.succeed(cards));
  const router = getRouter(createMemoryHistory({ initialEntries: ["/today"] }));
  await using screen = await openApp("/today", router);
  const badge = () => screen.container.querySelector('[data-harness-nav="waiting"]')?.textContent;
  await expect.element(page.getByText("Nothing waits on you")).toBeVisible();
  expect(badge()).toBe("Waiting on you");

  cards = [
    {
      folder,
      sources: [{ path: `${folder}/.claude/settings.local.json`, text: "{}" }],
      seen: "seen-1",
      threadIds: [session.id],
    },
  ];
  updateThread({ ...session, lastError: "The owner has not approved the Claude settings." });
  updateSteps([
    chatStep(session.id, { kind: "request", request: "settings", questions: 0, signoff: null }),
  ]);
  await expect.element(page.getByText("1 chat waits on you")).toBeVisible();
  expect(badge()).toBe("Waiting on you1");
  const review = page.getByRole("main").getByRole("button", { name: "Review settings" });
  await userEvent.click(review);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/waiting"));
  const row = () => screen.container.querySelector("[data-harness-chat-step]");
  await vi.waitFor(() => expect(row()?.textContent).toContain("KAS-142"));
  // The folder is not listed a second time, and its settings open from the chat's row.
  expect(screen.container.querySelector("[data-harness-waiting-item^=settings]")).toBeNull();
  await userEvent.click(review);
  await expect.element(page.getByRole("dialog").getByText("{}")).toBeVisible();
  await userEvent.keyboard("{Escape}");

  cards = [];
  updateSteps([]);
  await vi.waitFor(() => expect(row()).toBeNull());
  expect(badge()).toBe("Waiting on you");
});

it("a finished chat is archived from its bar as with the command, and the app goes to Today", async () => {
  const thread = harnessThread("thread-finished");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: ["/tickets", path] }));
  await using _app = await openApp(path, router);
  const bar = page.getByRole("region", { name: "Next step" });
  const archive = bar.getByRole("button", { name: "Archive chat" });
  updateSteps([
    chatStep(thread.id, { kind: "none", recap: "Nothing to do here", reportsTo: null }),
  ]);
  await expect.element(bar.getByText("Nothing to do here")).toBeVisible();
  await expect.element(archive).not.toBeInTheDocument();

  updateSteps([chatStep(thread.id, { kind: "done" })]);
  await expect.element(bar.getByText("Nothing is left to do here.")).toBeVisible();
  await userEvent.dblClick(archive);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/today"));
  const archived = dispatchedCommands().filter(({ type }) => type === "thread.archive");
  expect(archived).toMatchObject([{ threadId: thread.id }]);
  // The archived chat is no place to come back to.
  await act(() => router.history.back());
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/tickets"));
});

it("Archive N archives what the server lists, loaded or not, and says which stayed and why", async () => {
  const parent = harnessThread("thread-parent");
  const sub = (name: string) => ({ ...harnessThread(name), subSessionOf: parent.id });
  const loaded = sub("unit-loaded");
  const working = withTurn(sub("unit-working"), "running");
  using _environment = installFakeEnvironment([parent, loaded, working], {
    acceptCommands: true,
    holdCommand: (command) =>
      command.type === "thread.archive" && command.threadId === "unit-refused",
  });
  // The app has no shell of the first two: their ticket was archived before it started.
  let ready: ReadonlyArray<HarnessReadyToArchive> = [
    {
      ticket: "KAS-042",
      units: ["Refused", "Not loaded", "Loaded", "Working"],
      threadIds: ["unit-refused", "unit-not-loaded", loaded.id, working.id],
    },
  ];
  using _ready = answerRpc(HARNESS_SESSIONS_WS_METHODS.readyToArchive, () => Effect.succeed(ready));
  await using _app = await openApp("/sessions");
  const archived = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "thread.archive" ? [command.threadId] : [],
    );
  await userEvent.click(page.getByRole("button", { name: "Archive 4" }));
  await vi.waitFor(() => expect(archived()).toEqual(["unit-refused"]));
  ready = [{ ticket: "KAS-042", units: ["Refused"], threadIds: ["unit-refused"] }];
  await rejectPendingCommand("It has running delegated tasks.");

  await expect.element(page.getByText("2 of 4 sessions were not archived")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "KAS-042 Refused: It has running delegated tasks. · KAS-042 Working: Cannot archive while the provider is active.",
      ),
    )
    .toBeVisible();
  expect(archived()).toEqual(["unit-refused", "unit-not-loaded", loaded.id]);
  // What the server lists now.
  await expect.element(page.getByRole("button", { name: "Archive 1" })).toBeVisible();
});

it("a notice shows on its page as soon as it is put, and goes when it is taken back", async () => {
  using _environment = installFakeEnvironment([]);
  let items: ReadonlyArray<HarnessWaitingServerItem> = [];
  using _items = answerRpc(HARNESS_WAITING_WS_METHODS.items, () => Effect.succeed(items));
  await using _app = await openApp("/waiting");
  const notice = page.getByText(/^KAS-042: its folder stays/u);
  // An earlier test may have left the shared list cached.
  refreshWaitingItems();
  await expect.element(page.getByText("Nothing waits on you")).toBeVisible();

  items = [
    {
      kind: "notice",
      id: "ticket-folder:/worktrees/KAS-042",
      title: "KAS-042: its folder stays",
      body: "The folder of KAS-042 stays: api has changes that are not committed.",
      threadId: null,
      since: "2026-12-28T09:00:00.000Z",
    },
  ];
  // No chat starts or ends a turn meanwhile.
  announceWaitingItems();
  await expect.element(notice).toBeVisible();
  items = [];
  announceWaitingItems();
  await expect.element(notice).not.toBeInTheDocument();
});

// A new Invoyer token calls refreshTicketsToday; every mounted reader of the plan must ask again.
// Tickets reads the plan alone, Today with the open sessions' tickets.
it("refreshTicketsToday makes the mounted plan readers read the plan again", async () => {
  using _environment = installFakeEnvironment([]);
  const reads = { plan: 0, withOpen: 0 };
  using _today = answerRpc(
    TICKET_WS_METHODS.ticketsToday,
    (input: { readonly withOpen?: boolean }) => {
      reads[input.withOpen === true ? "withOpen" : "plan"] += 1;
      return Effect.succeed([]);
    },
  );
  const router = getRouter(createMemoryHistory({ initialEntries: ["/tickets"] }));
  await using _app = await openApp("/tickets", router);
  for (const [path, reader] of [
    ["/tickets", "plan"],
    ["/today", "withOpen"],
  ] as const) {
    await act(() => router.navigate({ to: path }));
    // An earlier test may have left the shared query pending, which only a refresh replaces.
    await vi.waitFor(
      () => {
        if (reads[reader] === 0) refreshTicketsToday();
        expect(reads[reader], path).toBeGreaterThan(0);
      },
      { timeout: 10_000 },
    );
    const answered = reads[reader];

    refreshTicketsToday();
    await vi.waitFor(() => expect(reads[reader], path).toBeGreaterThan(answered));
  }
});

it.each([
  // Pairing a phone or another computer exists on no other page.
  ["/settings/connections", "/settings/connections"],
  ["/settings/access?machine=m1", "/settings/access?machine=m1"],
  ["/settings/devices", "/settings/devices"],
  ["/settings/scheduled-tasks", "/settings/scheduled-tasks"],
  // Only here can the owner see which MCP server failed.
  ["/settings/tools", "/settings/tools"],
  ["/settings/tools?machine=m1", "/settings/tools?machine=m1"],
  ["/settings/voice#voice-raw-audio", "/settings/voice#voice-raw-audio"],
  // The root route sends an interrupted SnapShot setup here.
  ["/settings/snap-shot", "/settings/snap-shot"],
  ["/settings/connections#authorized-clients", "/settings/access#authorized-clients"],
  ["/settings", "/harness/settings"],
  ["/settings/", "/harness/settings"],
  ["/settings#theme", "/harness/settings"],
  ["/settings/general#voice-raw-audio", "/harness/settings"],
  ["/settings/providers?machine=m1", "/harness/settings"],
  ["/settings/integrations/", "/harness/settings"],
  // An anchor that moved to a page Resolver does not keep.
  ["/settings/connections#theme", "/harness/settings"],
  ["/projects/some-project", "/harness/settings"],
])("the old settings link %s opens %s", async (link, href) => {
  using _environment = installFakeEnvironment([]);
  const router = getRouter(createMemoryHistory({ initialEntries: [link] }));
  await router.load();
  // The router follows a redirect in a second load.
  await vi.waitFor(() => {
    expect(router.state.location.href).toBe(href);
    expect(router.state.matches.at(-1)).toMatchObject({
      pathname: router.state.location.pathname,
      status: "success",
    });
  });
});

it("the MCP warning leads from Settings to the failed server, and goes once that is removed", async () => {
  using _environment = installFakeEnvironment([], {
    providers: [
      {
        ...CLAUDE_PROVIDER,
        mcpStartupFailures: [
          { name: "paper", canDisable: true, definedBy: "agent", projectId: null },
        ],
      },
    ],
  });
  using _update = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { readonly patch: ServerSettingsPatch }) =>
      Effect.sync(() => updateServerSettings(patch)),
  );
  using _servers = answerRpc(WS_METHODS.mcpGatewayServers, () =>
    Effect.succeed({
      enabled: false,
      servers: [
        {
          name: "linear",
          summary: "https://mcp.linear.app/mcp",
          signIn: "signed-out",
          unavailable: "labs-off",
        },
      ],
    } satisfies McpGatewayServers),
  );
  using _styles = await appStyles();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/harness/settings"] }));
  await using screen = await openApp("/harness/settings", router);
  const warned = (selector: string) =>
    screen.container.querySelector(`${selector} .bg-warning`) !== null;
  const sidebar = '[data-harness-nav="settings"]';
  const row = "[data-harness-mcp-servers]";
  const link = page.getByRole("link", { name: "MCP servers →" });
  await expect.element(link).toBeVisible();
  await expect
    .element(page.getByText("See which MCP servers failed, and turn off or remove one."))
    .toBeVisible();
  await vi.waitFor(() => expect([warned(sidebar), warned(row)]).toEqual([true, true]));

  await userEvent.click(link);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/tools"));
  await expect.element(page.getByText("Failed to start in", { exact: false })).toBeVisible();
  // Resolver keeps no Labs page, where the gateway is switched on.
  await expect
    .element(page.getByText("The MCP gateway is off, so sign-ins don't work here."))
    .toBeVisible();
  expect(document.querySelector('a[href^="/settings/labs"]')).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Remove paper from Resolver" }));
  await userEvent.click(
    page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }),
  );
  await expect
    .element(page.getByText("Failed to start in", { exact: false }))
    .not.toBeInTheDocument();
  await act(() => router.navigate({ to: "/harness/settings" }));
  await expect.element(link).toBeVisible();
  expect([warned(sidebar), warned(row)]).toEqual([false, false]);
});

it("search lists a session with the branch its folder is on now, not the one it was recorded with", async () => {
  const recorded = "chore/INVR-596-harness-hello";
  const inFolder = {
    ...threadWithHistory("thread-in-folder", 1),
    title: "INVR-597 Version check",
    branch: recorded,
  };
  const alsoInFolder = {
    ...threadWithHistory("thread-also-in-folder", 1),
    title: "INVR-597 Second look",
    branch: recorded,
  };
  const inWorktree = {
    ...threadWithHistory("thread-in-worktree", 1),
    title: "INVR-597 Own worktree",
    branch: "chore/INVR-598-own-tree",
    worktreePath: "/wt/invr-598",
  };
  using _environment = installFakeEnvironment([inFolder, alsoInFolder, inWorktree]);
  const statusLoads = Promise.withResolvers<void>();
  const folders: string[] = [];
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, ({ cwd }: { cwd: string }) => {
    folders.push(cwd);
    return Stream.fromEffect(
      Effect.promise(async () => {
        await statusLoads.promise;
        return {
          _tag: "snapshot",
          local: {
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: false,
            refName: "chore/INVR-597-version-check",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          },
          remote: null,
        } satisfies VcsStatusStreamEvent;
      }),
    ).pipe(Stream.concat(Stream.never));
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/projects"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await act(() => openCommandPalette({}));
  const search = page.getByRole("combobox");
  const rowText = (title: string) =>
    page.getByRole("option", { name: new RegExp(title) }).element().textContent;
  await userEvent.fill(search, "INVR-597");
  await expect.element(page.getByRole("option", { name: /Own worktree/ })).toBeVisible();
  // Until the folder's status loads, no branch is better than a wrong one.
  await vi.waitFor(() => {
    expect(rowText("Own worktree")).toContain("chore/INVR-598-own-tree");
    expect(rowText("Version check")).not.toContain("chore/");
  });

  statusLoads.resolve();
  await vi.waitFor(() => {
    expect(rowText("Version check")).toContain("chore/INVR-597-version-check");
    expect(rowText("Second look")).toContain("chore/INVR-597-version-check");
    expect(rowText("Own worktree")).toContain("chore/INVR-598-own-tree");
  });
  // The sessions in one folder share one status subscription.
  expect(folders.filter((folder) => folder === "/workspace/render")).toHaveLength(1);

  // The recorded branch still finds the session, but the row does not claim it.
  await userEvent.fill(search, "INVR-596");
  await vi.waitFor(() => {
    expect(rowText("Version check")).toContain("chore/INVR-597-version-check");
    expect(rowText("Version check")).not.toContain("INVR-596");
  });
  // A worktree keeps its recorded branch, so a match on it is still explained.
  await userEvent.fill(search, "INVR-598");
  await vi.waitFor(() =>
    expect(rowText("Own worktree")).toContain("Branch: chore/INVR-598-own-tree"),
  );
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  // The home route lands on Today once the app has booted.
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/today"));

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies the Markdown selected in a thread pop-out", async () => {
  const thread = threadWithHistory("copy-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

const HARNESS_SUGGESTION = "Show me the PR diff before I decide";

it("Resolver session: shows the suggested next prompt only in an empty composer, takes it on Tab, and hides the rail on smoke", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = {
    ...threadWithHistory("thread-harness-session", 1),
    title: "KAS-042 — Marketplace buyer journey",
  };
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: HARNESS_SUGGESTION }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  using _questions = answerRpc(HARNESS_QUESTIONS_WS_METHODS.list, () =>
    Effect.succeed({ rows: [], truncated: false }),
  );
  await page.viewport(1440, 900);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const header = page.getByRole("heading", { name: "KAS-042" });
  await expect.element(header).toBeVisible();
  expect(header.element().nextElementSibling?.textContent).toBe("Marketplace buyer journey");
  const rail = page.getByText("Loading the ticket…");
  await expect.element(rail).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  const tabChip = page.getByRole("button", { name: "Use suggested prompt" });
  // The ghost is the composer placeholder, drawn outside the editable text.
  const ghostShown = () =>
    screen.container
      .querySelector('[data-slot="composer-shell"]')
      ?.textContent?.includes(`${HARNESS_SUGGESTION}⇥ Tab`) === true;
  await expect.element(tabChip).toBeVisible();
  await vi.waitFor(() => expect(ghostShown()).toBe(true));

  // Typed text replaces the ghost; clearing it brings the ghost back.
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "x" });
  await expect.element(tabChip).not.toBeInTheDocument();
  expect(ghostShown()).toBe(false);
  await userEvent.keyboard("{Backspace}");
  await expect.element(tabChip).toBeVisible();
  expect(ghostShown()).toBe(true);

  await userEvent.keyboard("{Tab}");
  await expect.element(editor).toHaveTextContent(HARNESS_SUGGESTION);
  expect(ghostShown()).toBe(false);
  await expect.element(editor).toHaveFocus();
  await expect.element(tabChip).not.toBeInTheDocument();

  const tabs = page.getByRole("tablist", { name: "Session view" });
  await userEvent.click(tabs.getByRole("tab", { name: "Testing" }));
  await expect.element(page.getByText("No testing run for this session yet.")).toBeVisible();
  await expect.element(rail).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Ticket", exact: true })).toBeDisabled();

  await userEvent.click(tabs.getByRole("tab", { name: "Chat" }));
  await expect.element(rail).toBeVisible();
});

const askedStep = (
  thread: FakeThread,
  n: number,
  total: number,
  answer: string | null,
): HarnessAskedQuestions => ({
  threadId: thread.id,
  threadTitle: thread.title,
  ticketCode: "KAS-042",
  requestId: RuntimeRequestId.make(`step-${n}`),
  status: answer === null ? "pending" : "answered",
  askedAt: new Date(2026, 11, 22, 10, n).toISOString(),
  questions: [
    {
      id: "q",
      header: "Testing",
      question: `smoke-step 3f9a2c1e ${n}/${total} Step ${n}`,
      options: ["Pass", "Feedback"],
    },
  ],
  answers: answer === null ? null : { q: answer },
  answeredAt: answer === null ? null : new Date(2026, 11, 22, 11, n).toISOString(),
});

/** The app's stylesheet, which the other tests here do without, until disposed. */
async function appStyles(): Promise<Disposable> {
  const { default: css } = await import("~/index.css?inline");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

async function openApp(
  location: string,
  router = getRouter(createMemoryHistory({ initialEntries: [location] })),
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await router.load();
  // AppRoot brings its own router.
  return render(<AppRoot router={router} />, { router: false });
}

const harnessThread = (name: string, code = "KAS-042"): FakeThread => ({
  ...threadWithHistory(name, 1),
  title: `${code} Marketplace buyer journey`,
});

it("Resolver session: Testing lists every step from the server, and reads them again when a question closes", async () => {
  const idle = harnessThread("thread-harness-testing");
  const thread = withOpenQuestion(idle, "step-12", "smoke-step 3f9a2c1e 12/12 Step 12");
  using _environment = installFakeEnvironment([thread]);
  const inputs: HarnessQuestionsListInput[] = [];
  let last: string | null = null;
  using _questions = answerRpc(
    HARNESS_QUESTIONS_WS_METHODS.list,
    (input: HarnessQuestionsListInput) => {
      inputs.push(input);
      const rows = Array.from({ length: 12 }, (_, index) =>
        askedStep(thread, index + 1, 12, index === 11 ? last : "Pass"),
      ).toReversed();
      return Effect.succeed({ rows, truncated: false });
    },
  );
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}?sessionTab=smoke`);
  const states = () =>
    [...screen.container.querySelectorAll("[data-smoke-step]")].map((row) =>
      row.getAttribute("data-state"),
    );
  await expect.element(page.getByText("Step 1", { exact: true })).toBeVisible();
  expect(states()).toEqual([...Array.from({ length: 11 }, () => "pass"), "asking"]);
  expect(inputs.every((input) => input.threadId === thread.id)).toBe(true);

  last = "Pass";
  const reads = inputs.length;
  updateThread({
    ...thread,
    runtimeRequests: thread.runtimeRequests!.map((request) => ({ ...request, status: "resolved" })),
  });
  await vi.waitFor(() => expect(states().at(-1)).toBe("pass"));
  expect(inputs.length).toBe(reads + 1);
});

it("Resolver: Testing runs reads its list again when a session starts or stops waiting", async () => {
  const thread = harnessThread("thread-harness-runs");
  using _environment = installFakeEnvironment([thread]);
  let rows: HarnessAskedQuestions[] = [];
  using _questions = answerRpc(
    HARNESS_QUESTIONS_WS_METHODS.list,
    (input: HarnessQuestionsListInput) => {
      expect(input).toEqual({ contains: "smoke-" });
      return Effect.succeed({ rows, truncated: false });
    },
  );
  await using _screen = await openApp("/smoke-runs");
  await expect.element(page.getByText("No session has run a test with you yet.")).toBeVisible();

  rows = [askedStep(thread, 1, 1, null)];
  const waiting = withOpenQuestion(thread, "step-1", "smoke-step 3f9a2c1e 1/1 Step 1");
  updateThread(waiting);
  await expect.element(page.getByText("Step 1 waits on you")).toBeVisible();

  rows = [askedStep(thread, 1, 1, "Pass")];
  updateThread(thread);
  await expect.element(page.getByText("Not confirmed yet")).toBeVisible();
});

it.each([
  ["a typed answer", "The label is cut off"],
  ["a number key", "Pass"],
])(
  "Resolver session: Interview sends %s once, with only the answer box of Chat on screen",
  async (kind, answer) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1440, 900);
    using _styles = await appStyles();
    const idle = harnessThread(`thread-harness-interview-${answer.length}`);
    const thread = withOpenQuestion(idle, "step-2", "smoke-step 3f9a2c1e 2/2 Step 2");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    using _questions = answerRpc(HARNESS_QUESTIONS_WS_METHODS.list, () =>
      Effect.succeed({
        rows: [askedStep(thread, 2, 2, null), askedStep(thread, 1, 2, "Pass")],
        truncated: false,
      }),
    );
    await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}?sessionTab=interview`);
    const answers = () =>
      dispatchedCommands().flatMap((command) =>
        command.type === "runtime-request.respond" ? [command.answers] : [],
      );
    const list = page.getByRole("list", { name: "Questions" });
    await expect.element(list.getByText("Waiting for your answer")).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    const box = screen.container.querySelector("[data-chat-composer-overlay]")!;
    // The answer box sits under the list and inside the window.
    expect(box.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      list.element().getBoundingClientRect().bottom,
    );
    expect(box.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(screen.container.querySelectorAll("[data-pending-user-input-toggle]")).toHaveLength(1);
    const timeline = screen.container.querySelector('[data-workspace-area="conversation"]')!;
    expect(timeline.checkVisibility()).toBe(false);

    if (kind === "a typed answer") {
      await userEvent.click(editor);
      await insertText(answer);
      await userEvent.keyboard("{Enter}");
    } else {
      await userEvent.keyboard("1");
    }
    await vi.waitFor(() => expect(answers()).toEqual([{ q: answer }]));

    updateThread({
      ...thread,
      runtimeRequests: thread.runtimeRequests!.map((request) => ({
        ...request,
        status: "resolved",
      })),
    });
    await expect.element(editor).not.toBeVisible();
    await userEvent.keyboard("1");
    expect(answers()).toHaveLength(1);
  },
);

const harnessTicket = (code: string, stage: number): TicketDetail => ({
  code,
  title: "Marketplace buyer journey",
  stage,
  stageLabel: null,
  blockedReason: null,
  status: null,
  project: null,
  parentCode: null,
  gameplan: null,
  scope: null,
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
});

/**
 * Invoyer behind the ticket query: its current stage, or down, and every request it got. Tickets
 * stay cached between tests, so each test here has its own.
 */
function fakeInvoyer(stage: number) {
  const invoyer = {
    stage,
    down: false,
    /** The tickets asked for. */
    codes: new Set<string>(),
    /** Requests wait here until the test lets them through; like a real one, none answers at once. */
    gate: Promise.resolve(),
    requests: 0,
    open: 0,
    mostOpen: 0,
  };
  const answer = answerRpc(TICKET_WS_METHODS.ticketsGet, (input: { readonly code: string }) =>
    Effect.gen(function* () {
      invoyer.requests += 1;
      invoyer.codes.add(input.code);
      invoyer.open += 1;
      invoyer.mostOpen = Math.max(invoyer.mostOpen, invoyer.open);
      const { stage: current, down, gate } = invoyer;
      yield* Effect.promise(() => gate);
      if (down) {
        return yield* new TicketError({
          operation: "get",
          reason: "unreachable",
          detail: "Invoyer does not answer",
        });
      }
      return harnessTicket(input.code, current);
    }).pipe(Effect.ensuring(Effect.sync(() => (invoyer.open -= 1)))),
  );
  // The browser moves the real focus when it likes; here only the test's own events count.
  const ignoreRealFocus = (event: Event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
  };
  window.addEventListener("focus", ignoreRealFocus, true);
  return Object.assign(invoyer, {
    [Symbol.dispose]: () => {
      window.removeEventListener("focus", ignoreRealFocus, true);
      answer[Symbol.dispose]();
    },
  });
}

/** The thread with one more turn, at work or finished. */
const withTurn = (thread: FakeThread, status: "running" | "completed"): FakeThread => {
  const last = thread.runs.at(-1)!;
  const ordinal = last.ordinal + 1;
  return {
    ...thread,
    runs: [
      ...thread.runs,
      {
        ...last,
        id: RunId.make(`${thread.id}-turn-${ordinal}`),
        ordinal,
        status,
        completedAt: status === "running" ? null : last.completedAt,
      },
    ],
  };
};

const OPEN_PULL_REQUEST: FakeThread["pullRequests"] = [
  {
    host: "github.com",
    repository: "team/render",
    number: 14,
    url: "https://github.com/team/render/pull/14",
    source: "created",
    linkedAt: "2026-03-17T19:12:28.000Z",
    snapshot: {
      state: "open",
      title: "Buyer journey",
      headBranch: "feature/KAS-042",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-03-17T19:12:28.000Z",
    },
    stack: null,
  },
];

const MERGE = {
  kind: "merge",
  pullRequest: 14,
  stage: 9,
  files: null,
  lines: null,
} as const;

/** The link the server gives a session for its ticket, and checks before it merges. */
const invoyerLink = (code: string): ThreadIssueLink => ({
  tracker: IssueTrackerKind.make("invoyer"),
  host: "invoyer.cloud",
  scope: "today",
  key: code,
  projectId: PROJECT_ID,
  url: "https://invoyer.cloud/",
  source: "manual",
  linkedAt: "2026-03-17T19:12:28.000Z",
  displayKey: code,
  title: code,
});

const focusWindow = () => window.dispatchEvent(new Event("focus"));
const currentStage = (screen: { readonly container: Element }) =>
  screen.container.querySelector("[data-harness-delivery-strip] [data-current]")?.textContent ??
  null;

it("Resolver session: the stage follows Invoyer when a turn ends, and stays when it is down", async () => {
  const thread: FakeThread = {
    ...harnessThread("thread-harness-stage", "KAS-101"),
    issues: [invoyerLink("KAS-101")],
    pullRequests: OPEN_PULL_REQUEST,
  };
  using _environment = installFakeEnvironment([thread]);
  using invoyer = fakeInvoyer(5);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await vi.waitFor(() => expect(currentStage(screen)).toBe("Scoping"));
  await expect.element(page.getByText(/Testing confirmed/)).toBeVisible();
  const chat = screen.container.querySelector("[data-harness-session-chat] > *");

  // Work, a new title and an open turn are no reason to ask.
  invoyer.stage = 9;
  updateThread({ ...withTurn(thread, "running"), title: "KAS-101 Renamed journey" });
  await expect.element(page.getByText("Renamed journey").first()).toBeVisible();
  expect(invoyer.requests).toBe(1);
  expect(currentStage(screen)).toBe("Scoping");

  const done = withTurn(thread, "completed");
  updateThread(done);
  await vi.waitFor(() => expect(currentStage(screen)).toBe("Testing"));
  expect(invoyer.requests).toBe(2);
  expect(screen.container.querySelector("[data-harness-session-chat] > *")).toBe(chat);

  invoyer.down = true;
  updateThread(withTurn(done, "running"));
  updateThread(withTurn(done, "completed"));
  await vi.waitFor(() => expect(invoyer.requests).toBe(3));
  // A request goes out only when none is open, so the fourth shows the failure has landed.
  const held = Promise.withResolvers<void>();
  invoyer.gate = held.promise;
  await vi.waitFor(() => {
    focusWindow();
    expect(invoyer.requests).toBe(4);
  });
  await act(() => {});
  expect(currentStage(screen)).toBe("Testing");

  held.resolve();
  Object.assign(invoyer, { gate: Promise.resolve(), down: false, stage: 12 });
  await vi.waitFor(() => {
    focusWindow();
    expect(currentStage(screen)).toBe("Verified live");
  });
  expect(invoyer.mostOpen).toBe(1);
});

it("Resolver session: a turn that ends during a ticket request asks once more after it", async () => {
  const thread = harnessThread("thread-harness-one-request", "KAS-102");
  using _environment = installFakeEnvironment([thread]);
  using invoyer = fakeInvoyer(5);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await vi.waitFor(() => expect(currentStage(screen)).toBe("Scoping"));

  const held = Promise.withResolvers<void>();
  invoyer.gate = held.promise;
  focusWindow();
  await vi.waitFor(() => expect(invoyer.requests).toBe(2));
  // The open request read the stage before this turn moved it.
  invoyer.stage = 7;
  updateThread({ ...withTurn(thread, "completed"), title: "KAS-102 Coded journey" });
  await expect.element(page.getByText("Coded journey").first()).toBeVisible();
  focusWindow();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(invoyer.requests).toBe(2);
  expect(currentStage(screen)).toBe("Scoping");

  invoyer.gate = Promise.resolve();
  held.resolve();
  await vi.waitFor(() => expect(currentStage(screen)).toBe("Coding"));
  expect(invoyer.requests).toBe(3);
  expect(invoyer.mostOpen).toBe(1);
});

// An old settings page opens over the chat, which stays mounted; Resolver Settings replaces it.
it.each([
  ["covered", "/settings/scheduled-tasks", "KAS-103"],
  ["closed", "/harness/settings", "KAS-104"],
] as const)(
  "Resolver session: %s by %s it asks nothing, and catches up once when it is back",
  async (state, settings, code) => {
    const thread = harnessThread(`thread-harness-${state}`, code);
    using _environment = installFakeEnvironment([thread]);
    using invoyer = fakeInvoyer(5);
    const location = `/${ENVIRONMENT_ID}/${thread.id}`;
    const router = getRouter(createMemoryHistory({ initialEntries: [location] }));
    await using screen = await openApp(location, router);
    await vi.waitFor(() => expect(currentStage(screen)).toBe("Scoping"));

    const chat = () => {
      const strip = screen.container.querySelector("[data-harness-delivery-strip]");
      if (strip === null) return "closed";
      return strip.closest("[inert]") === null ? "shown" : "covered";
    };
    expect(chat()).toBe("shown");
    await act(() => router.navigate({ to: settings }));
    await vi.waitFor(() => expect(chat()).toBe(state));
    expect(router.state.location.pathname).toBe(settings);
    invoyer.stage = 7;
    updateThread({ ...withTurn(thread, "completed"), title: `${code} Coded journey` });
    await vi.waitFor(() => expect(screen.container.textContent).toContain("Coded journey"));
    focusWindow();
    await act(() => {});
    expect(invoyer.requests).toBe(1);

    await act(() => router.history.back());
    await vi.waitFor(() => expect(currentStage(screen)).toBe("Coding"));
    expect(invoyer.requests).toBe(2);

    // The same for a browser tab nobody looks at.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    invoyer.stage = 8;
    updateThread({
      ...withTurn(withTurn(thread, "completed"), "completed"),
      title: `${code} Tested`,
    });
    await expect.element(page.getByText("Tested", { exact: true }).first()).toBeVisible();
    focusWindow();
    expect(invoyer.requests).toBe(2);
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(currentStage(screen)).toBe("Testing"));
    expect(invoyer.requests).toBe(3);
  },
);

const sessionHeader = (screen: { readonly container: Element }) => {
  const code = screen.container.querySelector("[data-harness-session-header] h1");
  return code === null ? null : [code.textContent, code.nextElementSibling?.textContent];
};

it.each([
  ["named after it", "KAS-105-8", "KAS-105-8 Cart", "Cart"],
  ["renamed", "KAS-106-8", "Cart work", "Cart work"],
  ["named after another ticket", "KAS-107-8", "KAS-042 Cart", "KAS-042 Cart"],
])(
  "Resolver session linked to a subtask, %s: shows, comments on and merges that subtask",
  async (_name, code, title, shown) => {
    const thread: FakeThread = {
      ...threadWithHistory(`thread-linked-${code}`, 1),
      title,
      issues: [invoyerLink(code)],
      pullRequests: OPEN_PULL_REQUEST,
    };
    using _environment = installFakeEnvironment([thread]);
    updateSteps([chatStep(thread.id, MERGE)]);
    using invoyer = fakeInvoyer(9);
    const comments = new Set<string>();
    using _comments = answerRpc(
      TICKET_WS_METHODS.ticketsComments,
      (input: { readonly code: string }) => {
        comments.add(input.code);
        return Effect.succeed({
          comments: [],
          nextPage: null,
          total: 0,
        } satisfies TicketCommentsPage);
      },
    );
    const posted: unknown[] = [];
    using _post = answerRpc(TICKET_WS_METHODS.ticketsPostComment, (input: unknown) => {
      posted.push(input);
      return Effect.succeed({
        outcome: "confirmed",
        message: "",
        code,
      } satisfies TicketWriteResult);
    });
    const merged: unknown[] = [];
    using _head = answerRpc(TICKET_WS_METHODS.ticketsPullRequestHead, () =>
      Effect.succeed({ headSha: "3f9a1c0e77" } satisfies TicketPullRequestHead),
    );
    using _merge = answerRpc(TICKET_WS_METHODS.ticketsMergePullRequest, (input: unknown) => {
      merged.push(input);
      return Effect.succeed({ number: 14, sha: "abc123", told: true } satisfies TicketMergeResult);
    });
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1440, 900);
    using _styles = await appStyles();
    await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await vi.waitFor(() => expect(sessionHeader(screen)).toEqual([code, shown]));

    await userEvent.fill(
      page.getByRole("textbox", { name: "Comment to the client" }),
      "Quick question",
    );
    await userEvent.click(page.getByRole("button", { name: "Post", exact: true }));
    await vi.waitFor(() => expect(posted).toEqual([{ code, text: "Quick question" }]));
    await userEvent.click(page.getByRole("button", { name: "Merge", exact: true }));
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Merge", exact: true }),
    );
    await vi.waitFor(() =>
      expect(merged).toEqual([{ code, threadId: thread.id, number: 14, headSha: "3f9a1c0e77" }]),
    );
    expect([...invoyer.codes, ...comments]).toEqual([code, code]);
  },
);

/** Answers comments and posts; a post waits for `gate` and records the ticket it went to. */
function fakeComments() {
  const posts = { sent: [] as unknown[], gate: Promise.resolve() };
  const list = answerRpc(TICKET_WS_METHODS.ticketsComments, () =>
    Effect.succeed({ comments: [], nextPage: null, total: 0 } satisfies TicketCommentsPage),
  );
  const post = answerRpc(
    TICKET_WS_METHODS.ticketsPostComment,
    (input: { readonly code: string }) => {
      posts.sent.push(input);
      return Effect.promise(() => posts.gate).pipe(
        Effect.as({
          outcome: "confirmed",
          message: "",
          code: input.code,
        } satisfies TicketWriteResult),
      );
    },
  );
  return Object.assign(posts, {
    [Symbol.dispose]: () => {
      list[Symbol.dispose]();
      post[Symbol.dispose]();
    },
  });
}

it.each(["sessions", "ticket pages"])(
  "a comment draft stays with its ticket when the owner switches between two %s, also while it posts",
  async (kind) => {
    const codes = kind === "sessions" ? ["KAS-130", "KAS-131"] : ["KAS-132", "KAS-133"];
    const threads = codes.map((code) => ({
      ...threadWithHistory(`thread-draft-${code}`, 1),
      title: `${code} Cart`,
      issues: [invoyerLink(code)],
    }));
    using _environment = installFakeEnvironment(threads);
    using _invoyer = fakeInvoyer(6);
    using posts = fakeComments();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1440, 900);
    const [a, b] = codes.map((code, index) =>
      kind === "sessions" ? `/${ENVIRONMENT_ID}/${threads[index]!.id}` : `/tickets/${code}`,
    ) as [string, string];
    const router = getRouter(createMemoryHistory({ initialEntries: [b] }));
    await using _screen = await openApp(b, router);
    const box = page.getByRole("textbox", { name: "Comment to the client" });
    const post = page.getByRole("button", { name: "Post", exact: true });
    const go = async (href: string) => {
      await act(() => router.navigate({ href }));
      await vi.waitFor(() => expect(router.state.location.href).toBe(href));
    };
    // Both tickets are loaded, so a switch shows the other one at once.
    await expect.element(box).toBeVisible();
    await go(a);
    await expect.element(box).toBeVisible();

    await userEvent.fill(box, "For the first client");
    await go(b);
    await expect.element(box).toHaveValue("");
    await expect.element(post).toBeDisabled();
    await userEvent.fill(box, "For the second client");
    await go(a);
    await expect.element(box).toHaveValue("For the first client");

    const held = Promise.withResolvers<void>();
    posts.gate = held.promise;
    await userEvent.click(post);
    await expect.element(page.getByRole("button", { name: "Posting…" })).toBeVisible();
    await go(b);
    await expect.element(post).toBeEnabled();
    held.resolve();
    await act(() => held.promise);
    await expect.element(box).toHaveValue("For the second client");
    expect(document.body.textContent).not.toContain("Read back");
    await go(a);
    await expect.element(page.getByText(/Read back/)).toBeVisible();
    await expect.element(box).toHaveValue("");
    expect(posts.sent).toEqual([{ code: codes[0], text: "For the first client" }]);
  },
);

it("a merge, its dialog and a starting session stay with their own ticket", async () => {
  const [first, second] = (["KAS-134", "KAS-135"] as const).map((code): FakeThread => ({
    ...threadWithHistory(`thread-merge-${code}`, 1),
    title: `${code} Cart`,
    issues: [invoyerLink(code)],
    pullRequests: OPEN_PULL_REQUEST,
  })) as [FakeThread, FakeThread];
  using _environment = installFakeEnvironment([first, second]);
  updateSteps([chatStep(first.id, MERGE), chatStep(second.id, MERGE)]);
  using _invoyer = fakeInvoyer(9);
  using _comments = fakeComments();
  const merged: unknown[] = [];
  using _head = answerRpc(TICKET_WS_METHODS.ticketsPullRequestHead, () =>
    Effect.succeed({ headSha: "3f9a1c0e77" } satisfies TicketPullRequestHead),
  );
  using _merge = answerRpc(TICKET_WS_METHODS.ticketsMergePullRequest, (input: unknown) => {
    merged.push(input);
    return Effect.succeed({ number: 14, sha: "abc123", told: true } satisfies TicketMergeResult);
  });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  using _styles = await appStyles();
  const href = (thread: FakeThread) => `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [href(second)] }));
  await using screen = await openApp(href(second), router);
  const go = (to: string) => act(() => router.navigate({ href: to }));
  const merge = page.getByRole("button", { name: "Merge", exact: true });
  const dialog = page.getByRole("alertdialog");
  await expect.element(merge).toBeVisible();
  await go(href(first));
  await vi.waitFor(() => expect(sessionHeader(screen)?.[0]).toBe("KAS-134"));

  await userEvent.click(merge);
  await expect.element(dialog).toBeVisible();
  // A notification can move the owner to another session while the dialog is open.
  await go(href(second));
  await expect.element(dialog).not.toBeInTheDocument();
  await go(href(first));
  await userEvent.click(merge);
  await userEvent.click(dialog.getByRole("button", { name: "Merge", exact: true }));
  await vi.waitFor(() => expect(merged).toHaveLength(1));
  await expect.element(merge).not.toBeInTheDocument();
  await go(href(second));
  await expect.element(merge).toBeVisible();

  await go("/tickets/KAS-134");
  await userEvent.click(page.getByRole("button", { name: /KAS-134$/ }).first());
  await expect.element(page.getByRole("button", { name: /KAS-134$/ }).first()).toBeDisabled();
  await go("/tickets/KAS-135");
  await expect.element(page.getByRole("button", { name: /KAS-135$/ }).first()).toBeEnabled();
});

it("Resolver session without a link: takes the ticket its title starts with, subtask number included", async () => {
  const thread = { ...threadWithHistory("thread-unlinked", 1), title: "KAS-108-2 — Cart" };
  using _environment = installFakeEnvironment([thread]);
  using _invoyer = fakeInvoyer(5);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await vi.waitFor(() => expect(sessionHeader(screen)).toEqual(["KAS-108-2", "Cart"]));
  for (const [title, header] of [
    ["KAS-109 - 3 items", ["KAS-109", "3 items"]],
    ["KAS-109: 4 items", ["KAS-109", "4 items"]],
    ["KAS-109-12", ["KAS-109-12", ""]],
    ["Cart for KAS-109", null],
  ] as const) {
    updateThread({ ...thread, title });
    await vi.waitFor(() => expect(sessionHeader(screen), title).toEqual(header));
  }
});

// The server merges only for the session's own link, so the button would always be refused.
it("Resolver session without a link of its own: offers no Merge, even when its ticket is accepted", async () => {
  const parent: FakeThread = {
    ...threadWithHistory("thread-merge-parent", 1),
    title: "Coordinator",
    issues: [invoyerLink("KAS-111")],
  };
  const unlinked = { pullRequests: OPEN_PULL_REQUEST };
  const titled = { ...harnessThread("thread-merge-titled", "KAS-112"), ...unlinked };
  const unit = {
    ...threadWithHistory("thread-merge-unit", 1),
    title: "Cart API",
    subSessionOf: parent.id,
    ...unlinked,
  };
  using _environment = installFakeEnvironment([parent, titled, unit]);
  updateSteps([chatStep(titled.id, MERGE), chatStep(unit.id, MERGE)]);
  using _invoyer = fakeInvoyer(9);
  const location = `/${ENVIRONMENT_ID}/${titled.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [location] }));
  await using screen = await openApp(location, router);
  const merge = page.getByRole("button", { name: "Merge", exact: true });
  for (const [thread, code] of [
    [titled, "KAS-112"],
    [unit, "KAS-111"],
  ] as const) {
    await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` }));
    await vi.waitFor(() => expect(sessionHeader(screen)?.[0]).toBe(code));
    await vi.waitFor(() => expect(currentStage(screen)).toBe("Testing"));
    await expect.element(page.getByRole("list", { name: "Shipping gates" })).toBeInTheDocument();
    await expect.element(merge, { message: code }).not.toBeInTheDocument();
  }

  updateThread({ ...titled, issues: [invoyerLink("KAS-112")] });
  await act(() => router.navigate({ href: location }));
  await expect.element(merge).toBeInTheDocument();
});

it("Resolver sub-session without a link: runs under its parent's ticket, unlike Claude's own subagent", async () => {
  const parent: FakeThread = {
    ...threadWithHistory("thread-linked-parent", 1),
    title: "Coordinator",
    issues: [invoyerLink("KAS-110-2")],
  };
  const unit = {
    ...threadWithHistory("thread-unit", 1),
    title: "KAS-110 Cart API",
    subSessionOf: parent.id,
  };
  const subagent = {
    ...threadWithHistory("thread-subagent", 1),
    title: "Explore the cart",
    providerSubagentOf: parent.id,
  };
  using _environment = installFakeEnvironment([parent, unit, subagent]);
  using invoyer = fakeInvoyer(5);
  const location = `/${ENVIRONMENT_ID}/${unit.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [location] }));
  await using screen = await openApp(location, router);
  await vi.waitFor(() => expect(sessionHeader(screen)).toEqual(["KAS-110-2", "KAS-110 Cart API"]));
  await vi.waitFor(() => expect([...invoyer.codes]).toEqual(["KAS-110-2"]));

  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/${subagent.id}` }));
  await vi.waitFor(() => expect(sessionHeader(screen)).toBeNull());
});

it("Resolver session: its next step answers with a click, and only the owner's own Merge merges", async () => {
  let thread: FakeThread = {
    ...threadWithHistory("thread-next-step", 1),
    issues: [invoyerLink("KAS-160")],
    pullRequests: OPEN_PULL_REQUEST,
  };
  const answers: ReadonlyArray<readonly [string, CcdTurnEvent]> = [
    [CCD_TOOL_NAMES.markChapter, { type: "turn.chapter", title: "Smoke fixes" }],
    [
      CCD_TOOL_NAMES.updatePlan,
      { type: "turn.plan", items: [{ content: "Open the pull request", status: "pending" }] },
    ],
    [CCD_TOOL_NAMES.wrapUp, { type: "turn.wrapUp", recap: "Built.", actions: [] }],
  ];
  for (const [toolName, event] of answers) {
    thread = withToolResult(thread, toolName, { ok: true, event });
  }
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _invoyer = fakeInvoyer(8);
  const merged: unknown[] = [];
  using _head = answerRpc(TICKET_WS_METHODS.ticketsPullRequestHead, () =>
    Effect.succeed({ headSha: "3f9a1c0e77" } satisfies TicketPullRequestHead),
  );
  using _merge = answerRpc(TICKET_WS_METHODS.ticketsMergePullRequest, (input: unknown) => {
    merged.push(input);
    return Effect.succeed({ number: 14, sha: "abc123", told: true } satisfies TicketMergeResult);
  });
  const step = (next: HarnessNextStep, minute: number) =>
    updateSteps([chatStep(thread.id, next, { since: `2026-12-22T09:0${minute}:00.000Z` })]);
  step(
    {
      kind: "ask",
      ask: "Merge it?",
      recap: "Built.",
      actions: ["Merge", "Not now"],
      canMerge: true,
    },
    1,
  );
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  using _styles = await appStyles();
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const bar = page.getByRole("region", { name: "Next step" });
  await expect.element(bar.getByText("Merge it?")).toBeVisible();
  const plan = page.getByRole("region", { name: "Task list" });
  // The wrap-up finished it.
  await expect.element(plan.getByText("1/1")).toBeVisible();
  await expect.element(page.getByText("Smoke fixes")).toBeVisible();
  // The question holds the bar, so the real Merge is at the top.
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-harness-shipping-bar] button")?.textContent).toBe(
      "Merge",
    ),
  );

  // The agent's word "Merge" is sent as a click and merges nothing.
  await userEvent.dblClick(bar.getByRole("button", { name: "Merge" }));
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({
    threadId: thread.id,
    text: "Merge",
    messageId: expect.stringContaining(CCD_WRAP_UP_MESSAGE_ID_PREFIX),
  });
  await expect.element(bar.getByRole("button", { name: "Not now" })).toBeDisabled();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

  // Now it is the pull request's turn: one merge, after asking, however often it is clicked.
  step({ ...MERGE, stage: 8 }, 2);
  await expect.element(bar.getByText("Merge pull request 14")).toBeVisible();
  expect(screen.container.querySelector("[data-harness-shipping-bar] button")).toBeNull();
  await userEvent.click(bar.getByRole("button", { name: "Merge" }));
  expect(merged).toEqual([]);
  await userEvent.dblClick(
    page.getByRole("alertdialog").getByRole("button", { name: "Merge", exact: true }),
  );
  await expect.element(bar.getByRole("button", { name: "Merged" })).toBeDisabled();
  expect(merged).toEqual([
    { code: "KAS-160", threadId: thread.id, number: 14, headSha: "3f9a1c0e77" },
  ]);

  // Without words of its own the chat goes on from its ticket, or waits until the morning.
  step({ kind: "stage", stage: 8, stageLabel: "In testing", failed: false, note: null }, 3);
  await userEvent.click(bar.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(sent().map((command) => command.text)).toEqual(["Merge", "Continue"]),
  );
  step({ kind: "stage", stage: 8, stageLabel: "In testing", failed: false, note: null }, 4);
  await userEvent.click(bar.getByRole("button", { name: "Later" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.snooze"),
  );
  expect(merged).toHaveLength(1);

  updateSteps([]);
  await expect.element(bar).not.toBeInTheDocument();
});

it("a ticket chat that was put aside says so once, with the time it comes back", async () => {
  const until = "2099-01-01T09:00:00.000Z";
  const ticketed: FakeThread = {
    ...harnessThread("thread-put-aside", "KAS-162"),
    issues: [invoyerLink("KAS-162")],
    snoozedUntil: until,
  };
  const plain: FakeThread = { ...ticketed, id: ThreadId.make("thread-snoozed"), issues: [] };
  using _environment = installFakeEnvironment([ticketed, plain], { acceptCommands: true });
  using _invoyer = fakeInvoyer(8);
  const stage = {
    kind: "stage",
    stage: 8,
    stageLabel: "In testing",
    failed: false,
    note: null,
  } as const;
  const aside = chatStep(ticketed.id, stage, { asideUntil: until });
  updateSteps([aside]);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${ticketed.id}`] }),
  );
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/${ticketed.id}`, router);
  const bar = page.getByRole("region", { name: "Next step" });
  const line = page.getByRole("button", { name: "Wake now" });
  await expect.element(bar.getByText(/^Put aside, \d+d left$/u)).toBeVisible();
  await expect.element(line).not.toBeInTheDocument();

  // Something new came in: the bar asks again, and only T3's line knows of the snooze.
  updateSteps([chatStep(ticketed.id, stage)]);
  await expect.element(line).toBeVisible();
  // Its question has a card in place of the bar.
  updateSteps([
    chatStep(
      ticketed.id,
      { kind: "request", request: "questions", questions: 1, signoff: null },
      { asideUntil: until },
    ),
  ]);
  await expect.element(bar).not.toBeInTheDocument();
  await expect.element(line).toBeVisible();

  updateSteps([aside]);
  await expect.element(line).not.toBeInTheDocument();
  await userEvent.click(bar.getByRole("button", { name: "Bring back" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.unsnooze"),
  );

  // A chat without a ticket keeps T3's line.
  updateSteps([chatStep(plain.id, stage, { asideUntil: until })]);
  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${plain.id}` }));
  await expect.element(line).toBeVisible();
});

it("a chat waiting for an account says so once, and asks for the owner once it no longer waits", async () => {
  const waits = "This session waits and continues by itself once an account has room.";
  const thread = withFailure(
    { ...harnessThread("thread-limit-hold", "KAS-161"), issues: [invoyerLink("KAS-161")] },
    {
      class: "usage_limit",
      message: `Claude usage limit reached. ${waits}`,
      code: WAITS_FOR_PROVIDER_CODE,
      retryable: null,
    },
  );
  using _environment = installFakeEnvironment([thread]);
  using _invoyer = fakeInvoyer(6);
  updateSteps([chatStep(thread.id, { kind: "held", reason: "limit" })]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  using _styles = await appStyles();
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const bar = page.getByRole("region", { name: "Next step" });
  await expect.element(bar.getByText("Waiting for an account with room")).toBeVisible();
  // The notice explains it; the bar adds only its one gray line.
  const notice = page.getByText(waits, { exact: true });
  await expect.element(notice).toBeVisible();
  expect(bar.element().textContent).toBe("Nothing for youWaiting for an account with room");
  expect(bar.element().getBoundingClientRect().height).toBe(34);
  expect(bar.element().querySelector("button, a")).toBeNull();
  const dot = () =>
    screen.container.querySelector(`[data-harness-sidebar-session="${thread.id}"] .rounded-sm`);
  expect(dot()?.classList).toContain("bg-label-tertiary");

  // It does not end: the owner has to act, so nothing may promise that it goes on by itself.
  const held = chatStep(thread.id, { kind: "held", reason: "limit" });
  const reason = "Press Stop in it, then write in it.";
  updateSteps([chatStep(thread.id, { kind: "stuck", reason })]);
  await expect.element(bar.getByText("This chat is stuck waiting")).toBeVisible();
  await expect.element(bar.getByText(reason)).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
  expect(dot()?.classList).toContain("bg-warning");
  updateSteps([held]);
  await expect.element(bar.getByText("Waiting for an account with room")).toBeVisible();
  await expect.element(notice).toBeVisible();
  expect(dot()?.classList).toContain("bg-label-tertiary");

  // The supervisor let it go: nothing may promise any more that it goes on by itself.
  const note = "It stopped · No account may run it now.";
  updateSteps([
    chatStep(thread.id, { kind: "stage", stage: 6, stageLabel: null, failed: true, note }),
  ]);
  await expect.element(bar.getByText("Continue coding")).toBeVisible();
  await expect.element(bar.getByText(note)).toBeVisible();
  await expect.element(page.getByText("Usage limit reached")).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
});

it.each(["closed", "beside the chat"])(
  "number keys answer no question under a maximized right panel, and one answer once it is %s",
  async (after) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1440, 900);
    using _styles = await appStyles();
    const idle = threadWithHistory(`thread-covered-question-${after.length}`, 1);
    const thread = withOpenQuestion(idle, "covered", "Does the label fit?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    const answers = () =>
      dispatchedCommands().flatMap((command) =>
        command.type === "runtime-request.respond" ? [command.answers] : [],
      );
    const picked = () =>
      screen.container.querySelectorAll('[data-chat-composer-overlay] [aria-pressed="true"]');
    const covered = () =>
      screen.container
        .querySelector("[data-chat-column]")!
        .getAttribute("data-chat-column-maximized-away");
    const editor = page.getByTestId("composer-editor");
    await expect.element(page.getByText("Does the label fit?").first()).toBeVisible();

    const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    await act(() => {
      useRightPanelStore.getState().open(threadRef, "diff");
      useRightPanelStore.getState().setMaximized(threadRef, true);
    });
    await vi.waitFor(() => expect(covered()).toBe("true"));
    await userEvent.keyboard("1");
    expect(picked()).toHaveLength(0);
    // The editor can still hold the focus for a moment after the panel covers it.
    editor.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "¡",
        code: "Digit1",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await act(() => {});
    expect(picked()).toHaveLength(0);
    expect(answers()).toEqual([]);

    if (after === "closed") {
      await act(() => useRightPanelStore.getState().close(threadRef));
    } else {
      await userEvent.keyboard("{ControlOrMeta>}{Alt>}e{/Alt}{/ControlOrMeta}");
    }
    await vi.waitFor(() => expect(covered()).toBe("false"));
    await userEvent.keyboard("1");
    await vi.waitFor(() => expect(answers()).toEqual([{ q: "Pass" }]));
    await userEvent.keyboard("1");
    expect(answers()).toHaveLength(1);
  },
);

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: {
      sessionId: "session-source",
      label: "Resolver · old-name",
      access: "full-access",
    },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  const files = new DataTransfer();
  files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("build.log").first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending…").first()).toBeVisible();

  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});
