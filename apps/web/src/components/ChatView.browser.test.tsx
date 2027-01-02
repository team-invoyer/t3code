import { wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  NodeId,
  PlanId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { VcsStatusStreamEvent } from "@t3tools/contracts/git";
import { IssueTrackerKind, type ThreadIssueLink } from "@t3tools/contracts/issue";
import type { McpGatewayServers } from "@t3tools/contracts/provider";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { HARNESS_ACCOUNT_WS_METHODS } from "@t3tools/contracts/harnessAccounts";
import { HARNESS_ARCHIVE_WS_METHODS } from "@t3tools/contracts/harnessArchive";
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
import { HARNESS_COUNCIL_WS_METHODS } from "@t3tools/contracts/harnessCouncil";
import { HARNESS_GATE_WS_METHODS } from "@t3tools/contracts/harnessGate";
import { HARNESS_LIVE_WS_METHODS } from "@t3tools/contracts/harnessLive";
import {
  HARNESS_TESTS_WS_METHODS,
  HarnessTestsError,
  type HarnessTestAnswerInput,
} from "@t3tools/contracts/harnessTests";
import { HARNESS_TOOLS_WS_METHODS } from "@t3tools/contracts/harnessTools";
import { HARNESS_UNIT_WS_METHODS } from "@t3tools/contracts/harnessUnits";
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
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { getRouter } from "~/router";
import { openCommandPalette } from "~/commandPaletteBus";
import { refreshProjects } from "~/components/harness/HarnessDataProviders";
import { sessionAccountsQuery } from "~/components/harness/sessions/SessionsPage";
import { pickedComputerAtom } from "~/components/harness/computers";
import { refreshTicketsToday } from "~/components/harness/tickets/ticketsQuery";
import { todayIsoDate } from "~/components/harness/tools/harnessSource";
import { mockHarnessSource } from "../../test/harnessSource";
import { startLiveWork } from "~/components/harness/live/liveComputer";
import {
  refreshWaitingItems,
  settingsCardsQuery,
} from "~/components/harness/waiting/harnessWaitingData";
import { toastManager } from "~/components/ui/toast";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  announceWaitingItems,
  answerRpc,
  base,
  dispatchedCommands,
  installFakeEnvironment,
  updateSteps,
  updateTests,
  updateVcsStatus,
  pushThreadEvent,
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
import { openApp } from "../../test/openApp";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { pressCounts, steadyPresses } from "~/lib/steadyPresses";
import { act, fakeTimers, stubGlobal } from "../../test/render";
import { harnessTest, TEST_ANSWERS, testChecks, testQuestion } from "../../test/tests";
import { openTicketRail } from "../../test/ticketRail";
import { unreadableText } from "../../test/unreadableText";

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

const PULL_REQUEST_HEAD: TicketPullRequestHead = {
  host: "github.com",
  repository: "example/shop",
  baseBranch: "main",
  headSha: "3f9a1c0e77",
};

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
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
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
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

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
  });
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: /docs\s*On / }));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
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
    await using _app = await openApp(`/draft/${draftId}`);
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
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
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
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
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
  await using _app = await openApp("/today");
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
      code: "ABC-100",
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
  await using app = await openApp("/tickets/ABC-100");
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
  ["Tickets", "/tickets", "ABC-120"],
  // Listed for its open session only, not on the day's plan.
  ["Today", "/today", "ABC-121"],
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
    await using screen = await openApp(path);
    const { router } = screen;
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
  ["/today", "ABC-140"],
  ["/parts/brainstorm", "ABC-141"],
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
    ticketCode: "ABC-042",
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
        ? Effect.succeed({ outcome: "confirmed", message: "Booked.", code: "ABC-042" })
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
  // An earlier test may have left the shared lists cached, or a read of the cards pending.
  refreshWaitingItems();
  announceWaitingItems();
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
  const timeEntry = "Time entry";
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

it("Waiting on you names a computer whose cards can't be read, until they can", async () => {
  using _environment = installFakeEnvironment([]);
  let broken = true;
  using _cards = answerRpc(HARNESS_WAITING_WS_METHODS.cards, () =>
    broken
      ? Effect.fail(
          new HarnessWaitingError({
            operation: "cards",
            reason: "unexpected",
            detail: "The file is broken.",
          }),
        )
      : Effect.succeed([]),
  );
  await using _screen = await openApp("/waiting");
  announceWaitingItems();
  const line = page.getByText(/^Could not read the cards of .+\.$/u);
  await expect.element(line).toBeVisible();

  broken = false;
  announceWaitingItems();
  await expect.element(line).not.toBeInTheDocument();
});

/** The chats the server was told the owner is in, since the last call. */
const visits = () => {
  let seen = dispatchedCommands().length;
  return () => {
    const fresh = dispatchedCommands().slice(seen);
    seen += fresh.length;
    return fresh.flatMap((command) =>
      command.type === "thread.visit" && command.opened === true ? [command.threadId] : [],
    );
  };
};

it("what the owner does with a chat from a list counts as being in it, a refusal does not", async () => {
  const chat = (name: string, code: string): FakeThread => ({
    ...harnessThread(name, code),
    issues: [invoyerLink(code)],
  });
  const asks = chat("thread-row-asks", "ABC-201");
  const merges = { ...chat("thread-row-merges", "ABC-202"), pullRequests: OPEN_PULL_REQUEST };
  const holds = chat("thread-row-holds", "ABC-203");
  const held: FakeThread = {
    ...threadWithHistory("thread-row-held", 1),
    title: "Cart unit",
    subSessionOf: holds.id,
  };
  using _environment = installFakeEnvironment([asks, merges, holds, held], {
    acceptCommands: true,
  });
  using _styles = await appStyles();
  using _head = answerRpc(TICKET_WS_METHODS.ticketsPullRequestHead, () =>
    Effect.succeed(PULL_REQUEST_HEAD),
  );
  let refuses = true;
  using _merge = answerRpc(TICKET_WS_METHODS.ticketsMergePullRequest, () =>
    refuses
      ? Effect.fail(
          new TicketError({ operation: "merge", reason: "rejected", detail: "A check is red." }),
        )
      : Effect.succeed({ number: 14, sha: "abc123", told: true } satisfies TicketMergeResult),
  );
  let outcome: "stale" | "done" = "stale";
  using _settings = answerRpc(HARNESS_WAITING_WS_METHODS.settingsCards, () =>
    Effect.succeed([
      { folder: "~/Code/cart", sources: [], seen: "seen-cart", threadIds: [held.id] },
    ] satisfies ReadonlyArray<HarnessSettingsCard>),
  );
  using _approve = answerRpc(HARNESS_WAITING_WS_METHODS.approveSettings, () =>
    Effect.succeed(outcome),
  );
  using _items = answerRpc(HARNESS_WAITING_WS_METHODS.items, () =>
    Effect.succeed([
      {
        kind: "notice",
        id: "push:cart",
        title: "Cart unit: ready",
        body: "Look.",
        threadId: held.id,
        since: "2026-12-28T09:00:00.000Z",
      },
    ] satisfies ReadonlyArray<HarnessWaitingServerItem>),
  );
  using _dismiss = answerRpc(HARNESS_WAITING_WS_METHODS.dismissNotice, () => Effect.void);
  updateSteps([
    chatStep(asks.id, {
      kind: "ask",
      ask: "Go on?",
      recap: "Built.",
      actions: ["Go on"],
      canMerge: false,
    }),
    chatStep(merges.id, { ...MERGE, stage: 8 }),
    chatStep(holds.id, {
      kind: "request",
      request: "settings",
      questions: 0,
      signoff: null,
      from: { threadId: held.id, title: "Cart unit" },
    }),
    { ...chatStep(held.id, { kind: "working", plan: null }), asksIn: holds.id },
  ]);
  await using screen = await openApp("/waiting");
  refreshWaitingItems();
  announceWaitingItems();
  appAtomRegistry.refresh(settingsCardsQuery({ environmentId: ENVIRONMENT_ID, input: {} }));
  const row = (id: string) =>
    page.elementLocator(
      screen.container.querySelector<HTMLElement>(`[data-harness-chat-step="${id}"]`)!,
    );
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll("[data-harness-chat-step]")).toHaveLength(3),
  );
  const told = visits();

  await userEvent.click(row(asks.id).getByRole("button", { name: "Go on" }));
  await vi.waitFor(() => expect(told()).toEqual([asks.id]));

  const merge = async () => {
    await userEvent.click(row(merges.id).getByRole("button", { name: "Merge" }));
    const dialog = page.getByRole("alertdialog");
    await userEvent.click(dialog.getByRole("button", { name: "Merge", exact: true }));
    await expect.element(dialog).not.toBeInTheDocument();
  };
  await merge();
  await expect.element(page.getByText("A check is red.")).toBeVisible();
  expect(told()).toEqual([]);
  refuses = false;
  await merge();
  await vi.waitFor(() => expect(told()).toEqual([merges.id]));

  // The alert of a sub-session's hold is its ticket's chat's.
  const approve = async () => {
    await userEvent.click(row(holds.id).getByRole("button", { name: "Review settings" }));
    const dialog = page.getByRole("dialog", { name: "Claude settings in this folder" });
    await userEvent.click(dialog.getByRole("button", { name: "Approve settings" }));
    await expect.element(dialog).not.toBeInTheDocument();
  };
  await approve();
  expect(told()).toEqual([]);
  outcome = "done";
  await approve();
  await vi.waitFor(() => expect(told()).toEqual([holds.id]));

  const notice = screen.container.querySelector('[data-harness-waiting-item="notice:push:cart"]')!;
  await userEvent.click(notice.querySelector("button")!);
  await vi.waitFor(() => expect(told()).toEqual([holds.id]));
});

it("counts and lists settings that hold a session as soon as it is held, and no longer once approved", async () => {
  const session = {
    ...harnessThread("thread-held-by-settings", "ABC-142"),
    issues: [invoyerLink("ABC-142")],
  };
  using _environment = installFakeEnvironment([session]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  // Wide enough for the sidebar.
  await page.viewport(1440, 900);
  const folder = "~/Code/abacus-shop";
  let cards: ReadonlyArray<HarnessSettingsCard> = [];
  using _cards = answerRpc(HARNESS_WAITING_WS_METHODS.settingsCards, () => Effect.succeed(cards));
  await using screen = await openApp("/today");
  const { router } = screen;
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
  await vi.waitFor(() => expect(row()?.textContent).toContain("ABC-142"));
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
  await using _app = await openApp("/tickets");
  const { router } = _app;
  await act(() => router.navigate({ href: path }));
  const bar = page.getByRole("region", { name: "Next step" });
  const archive = bar.getByRole("button", { name: "Archive chat" });
  updateSteps([
    chatStep(thread.id, { kind: "none", recap: "Nothing to do here", reportsTo: null }),
  ]);
  await expect.element(bar.getByText("Nothing to do here")).toBeVisible();
  await expect.element(archive).not.toBeInTheDocument();
  // Any chat of a ticket can be archived from its title bar, but not while it works.
  const inTitle = page.getByRole("button", { name: "Archive chat" });
  await expect.element(inTitle).toBeEnabled();
  updateSteps([chatStep(thread.id, { kind: "units", titles: ["Cart"] })]);
  await expect.element(inTitle).toBeDisabled();

  updateSteps([chatStep(thread.id, { kind: "done" })]);
  await expect.element(bar.getByText("Verified live")).toBeVisible();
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
      ticket: "ABC-042",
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
  await userEvent.click(page.getByRole("button", { name: "Archive 4 merged" }));
  await vi.waitFor(() => expect(archived()).toEqual(["unit-refused"]));
  ready = [{ ticket: "ABC-042", units: ["Refused"], threadIds: ["unit-refused"] }];
  await rejectPendingCommand("It has running delegated tasks.");

  await expect.element(page.getByText("2 of 4 sessions were not archived")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "ABC-042 Refused: It has running delegated tasks. · ABC-042 Working: Cannot archive while the provider is active.",
      ),
    )
    .toBeVisible();
  expect(archived()).toEqual(["unit-refused", "unit-not-loaded", loaded.id]);
  // What the server lists now.
  await expect.element(page.getByRole("button", { name: "Archive 1 merged" })).toBeVisible();
});

it("a notice shows on its page as soon as it is put, and goes when it is taken back", async () => {
  using _environment = installFakeEnvironment([]);
  let items: ReadonlyArray<HarnessWaitingServerItem> = [];
  let reads = 0;
  using _items = answerRpc(HARNESS_WAITING_WS_METHODS.items, () => {
    reads += 1;
    return Effect.succeed(items);
  });
  await using _app = await openApp("/waiting");
  const notice = page.getByText(/^ABC-042: its folder stays/u);
  // An earlier test may have left the shared list cached.
  refreshWaitingItems();
  await expect.element(page.getByRole("heading", { name: "Waiting on you" })).toBeVisible();

  items = [
    {
      kind: "notice",
      id: "ticket-folder:/worktrees/ABC-042",
      title: "ABC-042: its folder stays",
      body: "The folder of ABC-042 stays: api has changes that are not committed.",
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
  // On opening, on subscribing, on the refresh and on each notice: a read causes no other read.
  expect(reads).toBeLessThanOrEqual(5);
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
  await using _app = await openApp("/tickets");
  const { router } = _app;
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
  await using screen = await openApp("/harness/settings");
  const { router } = screen;
  const warned = (selector: string) =>
    screen.container.querySelector(`${selector} .bg-warning`) !== null;
  const sidebar = '[data-harness-nav="settings"]';
  const row = "[data-harness-mcp-servers]";
  const link = page.getByRole("link", { name: "MCP servers" });
  await expect.element(link).toBeVisible();
  await vi.waitFor(() => expect([warned(sidebar), warned(row)]).toEqual([true, true]));

  await userEvent.click(link);
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/tools"));
  await expect.element(page.getByText("Failed to start in", { exact: false })).toBeVisible();
  // Resolver keeps no Labs page, where the gateway is switched on.
  await expect
    .element(page.getByText("The MCP gateway is off, so you can't sign in here."))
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

it("T3 Code's yearly recap and support agent are offered nowhere, and /wrapped leads to Today", async () => {
  const thread = threadWithHistory("thread-no-recap", 1);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openApp("/wrapped");
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/today"));

  await act(() => openCommandPalette({}));
  const search = page.getByRole("combobox");
  await userEvent.fill(search, "today");
  await expect.element(page.getByRole("option", { name: "Today", exact: true })).toBeVisible();
  await userEvent.fill(search, "wrapped");
  await expect.element(page.getByRole("option", { name: "Today" })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/Wrapped/);
  await userEvent.fill(search, "today");
  await expect.element(page.getByRole("option", { name: "Today", exact: true })).toBeVisible();
  await userEvent.fill(search, "triage");
  await expect.element(page.getByRole("option", { name: "Today" })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/Triage/);
  await userEvent.keyboard("{Escape}");

  await act(() => app.router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` }));
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await insertText("/");
  await expect.element(page.getByText("/model", { exact: true })).toBeVisible();
  await expect.element(page.getByText("/wrapped", { exact: true })).not.toBeInTheDocument();
});

it("search lists a session with the branch its folder is on now, not the one it was recorded with", async () => {
  const recorded = "chore/JKLM-596-harness-hello";
  const inFolder = {
    ...threadWithHistory("thread-in-folder", 1),
    title: "JKLM-597 Version check",
    branch: recorded,
  };
  const alsoInFolder = {
    ...threadWithHistory("thread-also-in-folder", 1),
    title: "JKLM-597 Second look",
    branch: recorded,
  };
  const inWorktree = {
    ...threadWithHistory("thread-in-worktree", 1),
    title: "JKLM-597 Own worktree",
    branch: "chore/JKLM-598-own-tree",
    worktreePath: "/wt/jklm-598",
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
            refName: "chore/JKLM-597-version-check",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          },
          remote: null,
        } satisfies VcsStatusStreamEvent;
      }),
    ).pipe(Stream.concat(Stream.never));
  });
  await using _app = await openApp("/projects");

  await act(() => openCommandPalette({}));
  const search = page.getByRole("combobox");
  const rowText = (title: string) =>
    page.getByRole("option", { name: new RegExp(title) }).element().textContent;
  await userEvent.fill(search, "JKLM-597");
  await expect.element(page.getByRole("option", { name: /Own worktree/ })).toBeVisible();
  // Until the folder's status loads, no branch is better than a wrong one.
  await vi.waitFor(() => {
    expect(rowText("Own worktree")).toContain("chore/JKLM-598-own-tree");
    expect(rowText("Version check")).not.toContain("chore/");
  });

  statusLoads.resolve();
  await vi.waitFor(() => {
    expect(rowText("Version check")).toContain("chore/JKLM-597-version-check");
    expect(rowText("Second look")).toContain("chore/JKLM-597-version-check");
    expect(rowText("Own worktree")).toContain("chore/JKLM-598-own-tree");
  });
  // The sessions in one folder share one status subscription.
  expect(folders.filter((folder) => folder === "/workspace/render")).toHaveLength(1);

  // The recorded branch still finds the session, but the row does not claim it.
  await userEvent.fill(search, "JKLM-596");
  await vi.waitFor(() => {
    expect(rowText("Version check")).toContain("chore/JKLM-597-version-check");
    expect(rowText("Version check")).not.toContain("JKLM-596");
  });
  // A worktree keeps its recorded branch, so a match on it is still explained.
  await userEvent.fill(search, "JKLM-598");
  await vi.waitFor(() =>
    expect(rowText("Own worktree")).toMatch(/Branch:\s*chore\/JKLM-598-own-tree/),
  );
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");
  // The home route lands on Today once the app has booted.
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/today"));

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

const STOPS = /^(thread\.stop|run\.interrupt)$/;
const stops = () => dispatchedCommands().filter((command) => STOPS.test(command.type));

it("Escape asks before it stops a chat that works, and then shows Stop as Stopping", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1400, 900);
  using _styles = await appStyles();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  const question = page.getByRole("alertdialog", { name: "Stop this chat?" });
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");
  await expect.element(question).toBeVisible();
  // A second Escape closes the question, as it closes everything that lies on top.
  await userEvent.keyboard("{Escape}");
  await expect.element(question).not.toBeInTheDocument();
  expect(stops()).toEqual([]);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(question.getByRole("button", { name: "Confirm" }));
  await vi.waitFor(() => expect(stops()).toHaveLength(1));
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

/** Escape where nobody types, and what it led to. */
async function pressEscapeIn(view: Window) {
  const doc = view.document;
  await act(async () => {
    (doc.activeElement as HTMLElement | null)?.blur();
    doc.body.dispatchEvent(
      new (view as typeof window).KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  return {
    stops: stops().length,
    asks: doc.querySelector('[role="alertdialog"]') !== null,
  };
}

it.each(["question", "approval", "sub-session's approval", "plan"] as const)(
  "Escape never ends a chat whose %s waits for the owner",
  async (waits) => {
    const name = `thread-escape-${waits.replaceAll(/\W+/gu, "-")}`;
    const working = withTurn(threadWithHistory(name, 1), "running");
    const { subSessionOf: _, ...approval } = askingToRun(
      name,
      "Asks to run",
      ThreadId.make("none"),
    );
    const threads: Record<typeof waits, ReadonlyArray<FakeThread>> = {
      question: [withOpenQuestion(working, "which-one", "Which one?")],
      approval: [approval],
      "sub-session's approval": [working, askingToRun(`${name}-child`, "Cart unit", working.id)],
      plan: [
        {
          ...working,
          interactionMode: "plan",
          plans: [
            {
              id: PlanId.make(`${name}-plan`),
              threadId: working.id,
              runId: working.runs.at(-1)!.id,
              nodeId: NodeId.make(`${name}-node`),
              status: "active",
              kind: "proposed_plan",
              markdown: "# Two steps",
            },
          ],
        },
      ],
    };
    const [thread] = threads[waits];
    using _environment = installFakeEnvironment([...threads[waits]], { acceptCommands: true });
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread!.id}`);
    const sign = {
      question: page.getByText("Which one?").first(),
      approval: page.getByRole("button", { name: "Allow once", exact: true }),
      "sub-session's approval": page.getByRole("button", { name: "Allow once", exact: true }),
      plan: page.getByText(`Answer 0 for ${name}.`),
    }[waits];
    await expect.element(sign).toBeVisible();
    expect(await pressEscapeIn(window)).toEqual({ stops: 0, asks: false });
    await expect.element(sign).toBeVisible();
  },
);

it.each([1400, 420])(
  "words that were typed for a message answer no question that has just come (%i px)",
  async (width) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(width, 900);
    const working = withTurn(threadWithHistory(`thread-just-asked-${width}`, 1), "running");
    const thread = withOpenQuestion(working, "which-one", "Which one?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText("Which one?").first()).toBeVisible();
    const answers = () =>
      dispatchedCommands().filter(({ type }) => type === "runtime-request.respond").length;
    const box = page.getByTestId("composer-editor");
    await userEvent.click(box);
    await userEvent.keyboard("the first");
    const submit = await vi.waitFor(() => {
      const buttons = page.getByRole("button", { name: /^Submit/u }).elements();
      return buttons.find((button) => button.matches(":enabled") && button.checkVisibility())!;
    });
    using _steady = {
      [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
    };
    steadyPresses.isWaiting = true;
    await userEvent.keyboard("{Enter}");
    await userEvent.click(submit);
    expect(answers()).toBe(0);
    await expect.element(box).toHaveTextContent("the first");
    steadyPresses.isWaiting = false;
    await userEvent.click(box);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(answers()).toBe(1));
  },
);

it("Escape never ends an open question in a chat's own window either", async () => {
  const working = withTurn(threadWithHistory("thread-escape-window", 1), "running");
  const thread = withOpenQuestion(working, "which-one", "Which one?");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Which one?").first()).toBeVisible();
  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!;
  await vi.waitFor(() => expect(popout.document.body.textContent).toContain("Which one?"));
  expect(await pressEscapeIn(popout)).toEqual({ stops: 0, asks: false });
  expect(popout.document.body.textContent).toContain("Which one?");
});

it("Escape asks in the chat's own window before it stops a chat that works there", async () => {
  const thread = withTurn(threadWithHistory("thread-escape-asks-there", 1), "running");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!;
  await vi.waitFor(() =>
    expect(popout.document.body.textContent).toContain(`Answer 0 for ${thread.id}.`),
  );
  await pressEscapeIn(popout);
  await vi.waitFor(() =>
    expect(popout.document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "Stop this chat?",
    ),
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(stops()).toEqual([]);
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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
    title: "ABC-042 — Marketplace buyer journey",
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
  using _rail = openTicketRail();
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  const header = page.getByRole("heading", { name: "ABC-042" });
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
  await expect.element(page.getByText("No testing run yet")).toBeVisible();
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
  ticketCode: "ABC-042",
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

const harnessThread = (name: string, code = "ABC-042"): FakeThread => ({
  ...threadWithHistory(name, 1),
  title: `${code} Marketplace buyer journey`,
});

it("Resolver session: a suggestion stands under its turn's answer, and Start leaves one line", async () => {
  const thread = {
    ...threadWithHistory("thread-suggests", 2),
    title: "ABC-161 Import",
    issues: [invoyerLink("ABC-161")],
  };
  using _environment = installFakeEnvironment([thread]);
  let card: HarnessOwnerCard = {
    id: "idea",
    threadId: thread.id,
    ticketCode: "ABC-161",
    createdAt: "2026-12-29T09:00:00.000Z",
    unconfirmedAt: null,
    runId: thread.runs[0]!.id,
    proposal: {
      kind: "session",
      title: "Speed up the list",
      why: "It is slow.",
      prompt: "Look at the query.",
      place: "newTicket",
      project: { id: 1, name: "Shop" },
      repository: null,
    },
    seen: "seen",
    startsAt: "view",
    worksOn: "shop",
  };
  using _cards = answerRpc(
    HARNESS_WAITING_WS_METHODS.cards,
    (input: { readonly withSuggestions?: boolean }) =>
      Effect.succeed(input.withSuggestions === true ? [card] : []),
  );
  using _act = answerRpc(HARNESS_WAITING_WS_METHODS.actOnCard, () => {
    card = { ...card, started: { code: "ABC-171", threadId: "thread-171" } };
    return Effect.succeed({ outcome: "confirmed", message: "Created.", code: "ABC-171" });
  });
  using _styles = await appStyles();
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  announceWaitingItems();
  await expect.element(page.getByRole("button", { name: "Speed up the list" })).toBeVisible();
  const text = screen.container.textContent;
  expect(text.indexOf("Answer 0")).toBeLessThan(text.indexOf("Speed up the list"));
  expect(text.indexOf("Speed up the list")).toBeLessThan(text.indexOf("Answer 1"));
  await userEvent.click(page.getByRole("button", { name: "Start", exact: true }));
  const brief = page.getByRole("dialog");
  await expect.element(brief.getByText("Look at the query.")).toBeVisible();
  await userEvent.click(brief.getByRole("button", { name: "Start", exact: true }));
  await expect.element(page.getByText("ABC-171", { exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "Start", exact: true }).query()).toBeNull();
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
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  // The list of steps starts folded in a narrow window.
  await page.viewport(1440, 900);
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

/** A chat of ABC-042 that asks whether its test is right, with the test as the server read it. */
const chatAskingAboutTest = (
  name: string,
  over: Parameters<typeof harnessTest>[1] = {},
  options = TEST_ANSWERS,
) => {
  const idle = harnessThread(name);
  const requestId = RuntimeRequestId.make(`${name}-ok`);
  const text = "ABC-042 is tested. Does it work? test-ok aaaaaaaaaaaa";
  return {
    idle,
    asking: withOpenQuestion(idle, requestId, text, options),
    test: harnessTest("ready", {
      ticket: "ABC-042",
      question: testQuestion({ threadId: idle.id, requestId, text, options }),
      ...over,
    }),
  };
};
const plainQuestion = (screen: { readonly container: Element }) =>
  screen.container.querySelector("[data-pending-user-input-toggle]");

it("Resolver session: what the owner wrote about a test outlives its question, over the message box", async () => {
  const { idle, asking, test } = chatAskingAboutTest("thread-kept-words");
  const words = "The menu is empty";
  const issues = [invoyerLink("ABC-042")];
  using _environment = installFakeEnvironment([{ ...asking, issues }], { acceptCommands: true });
  const held = { label: "Works, put it live", since: "2026-12-29T14:05:00Z" };
  updateTests([{ ...test, question: { ...test.question!, held } }]);
  const merges = Promise.withResolvers<void>();
  using _takeBack = answerRpc(HARNESS_TESTS_WS_METHODS.takeBack, () =>
    Effect.promise(() => merges.promise).pipe(
      Effect.andThen(
        Effect.fail(new HarnessTestsError({ reason: "closed", detail: "It is merged already." })),
      ),
    ),
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  await userEvent.click(page.getByRole("button", { name: "Not right" }));
  await userEvent.fill(page.getByRole("textbox", { name: "What is not right" }), words);
  // It went live meanwhile, and the chat has its message box again.
  updateThread({ ...idle, issues });
  updateTests([{ ...test, question: null, state: "live", revision: "r9" }]);
  merges.resolve();
  const draft = page.getByRole("region", { name: "Written, not sent" });
  await expect.element(draft.getByText(words)).toBeVisible();
  const why = page.getByRole("alert").filter({ hasText: "It is merged already." });
  await expect.element(why).toBeVisible();
  await userEvent.click(draft.getByRole("button", { name: "Put it in the chat" }));
  await expect.element(draft).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent(words);
  await expect.element(why).not.toBeInTheDocument();
});

it("Resolver session: the task list and a test's card never cover the sub-sessions", async () => {
  const { idle, asking, test } = chatAskingAboutTest("thread-crowded");
  const crowded = (thread: FakeThread, tasks: number) =>
    withToolResult(thread, CCD_TOOL_NAMES.updatePlan, {
      ok: true,
      event: {
        type: "turn.plan",
        items: Array.from({ length: tasks }, (_, index) => ({
          content: `Task ${index + 1}`,
          status: "pending",
        })),
      } satisfies CcdTurnEvent,
    });
  const parts = ["one", "two"].map((name) => ({
    ...threadWithHistory(`crowded-${name}`, 1),
    title: `ABC-042 Part ${name}`,
    subSessionOf: idle.id,
  }));
  using _environment = installFakeEnvironment([crowded(asking, 4), ...parts]);
  updateTests([test]);
  updateSteps([
    chatStep(idle.id, { kind: "request", request: "questions", questions: 1, signoff: "test-ok" }),
    ...parts.map((part) => chatStep(part.id, { kind: "working", plan: null }, { asksIn: idle.id })),
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  using _styles = await appStyles();
  await page.viewport(1440, 900);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  const box = (selector: string) =>
    screen.container.querySelector(selector)!.getBoundingClientRect();
  /** The sub-sessions, the tasks and what is below them, each under the other and on the screen. */
  const stacked = (below: string, last: Element) => {
    const [tasks, card, end] = [box("[data-ccd-plan]"), box(below), last.getBoundingClientRect()];
    expect(tasks.top).toBeGreaterThanOrEqual(box("[data-harness-status-list]").bottom);
    expect(tasks.height).toBeGreaterThan(30);
    expect(card.top).toBeGreaterThanOrEqual(tasks.bottom);
    expect(end.top).toBeGreaterThan(card.top);
    expect(end.bottom).toBeLessThanOrEqual(Math.min(card.bottom, window.innerHeight));
  };
  const works = page.getByRole("button", { name: "Works, put it live" });
  await expect.element(works).toBeVisible();
  for (const [width, height] of [
    [1440, 900],
    [1000, 700],
  ] as const) {
    await page.viewport(width, height);
    await vi.waitFor(() => stacked("[data-harness-chat-test]", works.element()));
  }

  // Without a test the message box stands there, and a long list of tasks gives way to it.
  updateThread(crowded(idle, 14));
  updateTests([]);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await page.viewport(1000, 520);
  await vi.waitFor(() => stacked("[data-slot='composer-shell']", editor.element()));
});

it("Resolver session: what the owner checks is in sight, under two sub-sessions and a task list too", async () => {
  const ask = [
    { do: "Open the brand menu", see: "The hidden brand is not in the list" },
    { do: 'Search for "abacus"', see: "Nothing is found, no empty cards" },
    { do: "Open the shop in the other language", see: "The brand is still there" },
    { do: "Open an old link to one of its products", see: "It leads to the category" },
    {
      do: "Put a product of another brand in the basket and go on to the payment",
      see: "It works",
    },
  ];
  const { idle, asking, test } = chatAskingAboutTest("thread-in-sight", {
    record: { ask, risky: true, riskReasons: ["it touches the payment"] },
  });
  const planned = withToolResult(asking, CCD_TOOL_NAMES.updatePlan, {
    ok: true,
    event: {
      type: "turn.plan",
      items: ["Change", "Test", "Push", "Ask you"].map((content, index) => ({
        content,
        status: index < 3 ? "completed" : "in_progress",
      })),
    } satisfies CcdTurnEvent,
  });
  const parts = ["one", "two"].map((name) => ({
    ...threadWithHistory(`in-sight-${name}`, 1),
    title: `ABC-042 Part ${name}`,
    subSessionOf: idle.id,
  }));
  using _environment = installFakeEnvironment([planned, ...parts]);
  updateTests([test]);
  updateSteps([
    chatStep(idle.id, { kind: "request", request: "questions", questions: 1, signoff: "test-ok" }),
    ...parts.map((part) => chatStep(part.id, { kind: "working", plan: null }, { asksIn: idle.id })),
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  using _styles = await appStyles();
  await page.viewport(1440, 800);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  const test_ = () => screen.container.querySelector<HTMLElement>("[data-harness-test]")!;
  await expect.element(page.getByRole("button", { name: "Works, put it live" })).toBeVisible();
  /** What the owner needs and can't see without scrolling. */
  const hidden = () => {
    const answers = test_().querySelector("[data-harness-test-answers]")!;
    const bar = answers.parentElement!.getBoundingClientRect();
    const top = test_().querySelector("header")!.getBoundingClientRect().bottom;
    const lines = [...test_().querySelectorAll("ol > li")];
    expect(lines).toHaveLength(ask.length);
    return [
      ...lines.filter((line) => {
        const { top: from, bottom: to } = line.getBoundingClientRect();
        return from < top - 1 || to > bar.top + 1;
      }),
      ...[...answers.querySelectorAll("p, button")].filter(
        (part) => part.getBoundingClientRect().bottom > window.innerHeight,
      ),
    ].map((part) => part.textContent);
  };
  const more = () => page.getByRole("button", { name: "More below" });
  const box = () => test_().querySelector("[data-harness-test-body]")!;
  const goesOn = () => box().scrollHeight - box().scrollTop - box().clientHeight > 8;
  const chat = `/${ENVIRONMENT_ID}/${idle.id}`;
  for (const [href, width, height] of [
    [chat, 1440, 800],
    [chat, 1000, 800],
    [`${chat}?sessionTab=smoke`, 1000, 800],
    [`${chat}?sessionTab=smoke`, 1440, 800],
  ] as const) {
    await act(() => screen.router.navigate({ href }));
    await page.viewport(width, height);
    await vi.waitFor(() => expect(hidden(), `${href} ${width}`).toEqual([]));
    expect(test_().textContent).toContain("Risky: it touches the payment.");
    // What does not fit says so.
    await vi.waitFor(() => expect(more().query() !== null, href).toBe(goesOn()));
  }

  await page.viewport(1000, 620);
  await act(() => screen.router.navigate({ href: chat }));
  await expect.element(more()).toBeVisible();
  await more().click();
  await vi.waitFor(() => expect(box().scrollTop).toBeGreaterThan(0));
});

it("Resolver session: five lines to check stay in sight while a sub-session asks as well", async () => {
  const ask = [
    [
      "Open an order that was paid by card and refund only the shipping",
      "The refund shows the shipping amount, not the whole order",
    ],
    [
      "Open the same order on the phone",
      "The button stands below the total and can be reached with the thumb",
    ],
    ["Refund the shipping of the same order again", "The app says that it was refunded already"],
    ["Look at the mail to the customer", "It names the shipping and the right sum"],
    ["Open the list of orders", "The order carries the grey word Refunded"],
  ].map(([line, see]) => ({ do: line!, see: see! }));
  const { idle, asking, test } = chatAskingAboutTest("thread-crowded-lines", {
    record: {
      ask,
      goesLive: "The merge, then an upload.",
      address: { url: "https://mac-a.example.ts.net/", account: "test@example.com" },
      security: {
        state: "clear",
        by: "codex",
        found: 2,
        fixed: 2,
        open: [],
        known: 1,
        note: null,
      },
    },
  });
  const planned = withToolResult(asking, CCD_TOOL_NAMES.updatePlan, {
    ok: true,
    event: {
      type: "turn.plan",
      items: ["Change", "Test", "Push", "Ask you"].map((content) => ({
        content,
        status: "completed",
      })),
    } satisfies CcdTurnEvent,
  });
  const approval = askingToRun("crowded-asks", "ABC-042 Part one", idle.id);
  const done = {
    ...threadWithHistory("crowded-done", 1),
    title: "Part two",
    subSessionOf: idle.id,
  };
  const chat = { issues: [invoyerLink("ABC-197")], pullRequests: OPEN_PULL_REQUEST };
  const reason = "It contacts shop.example, which you haven't trusted.";
  using _environment = installFakeEnvironment([
    { ...planned, ...chat },
    {
      ...approval,
      items: approval.items.map((item) =>
        item.type === "approval_request" ? { ...item, reason } : item,
      ),
    },
    done,
  ]);
  using _invoyer = fakeInvoyer(8);
  updateTests([
    { ...test, ticket: "ABC-197", question: { ...test.question!, second: "commands" } },
  ]);
  updateSteps([
    chatStep(idle.id, { kind: "request", request: "questions", questions: 1, signoff: "test-ok" }),
    chatStep(
      approval.id,
      { kind: "request", request: "command", questions: 1, signoff: null },
      { asksIn: idle.id },
    ),
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  using _styles = await appStyles();
  await page.viewport(1440, 800);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  await expect.element(page.getByRole("button", { name: "Works, put it live" })).toBeVisible();
  await expect.element(page.getByText(/Testing confirmed/)).toBeVisible();
  const box = (part: Element) => part.getBoundingClientRect();
  const card = () => screen.container.querySelector("[data-harness-test-body]")!;
  const foot = () => card().querySelector("[data-harness-test-answers]")!.parentElement!;
  const hidden = () =>
    [...card().querySelectorAll("ol > li")]
      .filter((line) => box(line).bottom > box(foot()).top + 1)
      .map((line) => line.textContent);
  /** Texts of the card that a "More below" lies on. */
  const covered = () => {
    const more = page.getByRole("button", { name: "More below" }).query();
    if (more === null || !card().contains(more)) return [];
    const over = box(more);
    return [...card().querySelectorAll("p, li, figcaption")]
      .filter((text) => {
        const { bottom, left, right, top } = box(text);
        const isUnderFoot = !foot().contains(text) && top >= box(foot()).top;
        return (
          !isUnderFoot &&
          bottom > over.top &&
          top < over.bottom &&
          right > over.left &&
          left < over.right
        );
      })
      .map((text) => text.textContent);
  };
  const strip = page.getByRole("region", { name: "Sub-sessions" });
  for (const [width, height] of [
    [1440, 800],
    [1000, 800],
  ] as const) {
    await page.viewport(width, height);
    await vi.waitFor(() => expect(hidden(), `${width} x ${height}`).toEqual([]));
    await vi.waitFor(() => expect(covered(), `${width} x ${height}`).toEqual([]));
    await expect
      .element(page.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await expect.element(strip.getByText("1 needs you")).toBeVisible();
  }
  // Folded for the card's sake, the owner can open it all the same.
  await userEvent.click(strip.getByRole("button", { expanded: false }));
  await expect.element(strip.getByRole("button", { expanded: true })).toBeVisible();
  // Once the card is gone the strip has its rows again, and nothing of this is remembered.
  await page.viewport(1440, 900);
});

it("Resolver session: nothing of the chat shows through what stands over it", async () => {
  const { idle, asking, test } = chatAskingAboutTest("thread-covered");
  using _environment = installFakeEnvironment([asking]);
  updateTests([test]);
  updateSteps([
    chatStep(idle.id, { kind: "request", request: "questions", questions: 1, signoff: "test-ok" }),
  ]);
  using _styles = await appStyles();
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  const root = document.documentElement;
  using _scheme = { [Symbol.dispose]: () => root.classList.remove("dark") };
  const opaque = async (selector: string) => {
    for (const dark of [false, true]) {
      root.classList.toggle("dark", dark);
      await vi.waitFor(() => {
        const over = screen.container.querySelector(selector);
        expect(over, selector).not.toBeNull();
        const { backgroundColor } = getComputedStyle(over!);
        // A color without "/ alpha", and no rgba().
        expect(backgroundColor, `${selector} dark ${dark}`).toMatch(/^(?!rgba)[^/]+$/u);
      });
    }
  };
  await opaque("[data-harness-chat-test]");
  updateThread(idle);
  updateTests([]);
  updateSteps([
    chatStep(idle.id, { kind: "stage", stage: 11, stageLabel: null, failed: false, note: null }),
  ]);
  await opaque('[data-harness-next-step="stage"]');
  updateSteps([chatStep(idle.id, { kind: "none", recap: "All is merged.", reportsTo: null })]);
  await opaque('[data-harness-next-step="none"]');
});

const NO_PRICE = "The basket shows no price.";
const liveBroken = { why: NO_PRICE };
it.each<readonly [string, HarnessNextStep]>([
  [
    "stopped",
    {
      kind: "stage",
      stage: 11,
      stageLabel: "Shipped",
      failed: false,
      note: NO_PRICE,
      test: "liveBad",
    },
  ],
  [
    "asks",
    {
      kind: "ask",
      ask: "Roll it back?",
      recap: "",
      actions: ["Roll it back"],
      canMerge: false,
      liveBroken,
    },
  ],
  ["is blocked", { kind: "unblock", reason: "No access.", liveBroken }],
  ["offers a merge", { kind: "merge", pullRequest: 14, stage: 11, files: 1, lines: 2, liveBroken }],
  ["works", { kind: "working", plan: { step: 1, of: 2, name: "Repair it" }, liveBroken }],
])(
  "Resolver: a live check that failed is red with its reason wherever it shows, and can't be put off, while its chat %s",
  async (name, step) => {
    const note = NO_PRICE;
    const isAtWork = step.kind === "working";
    const { idle, test } = chatAskingAboutTest(`thread-live-bad-${name.replaceAll(" ", "-")}`);
    const chat: FakeThread = {
      ...(isAtWork ? withTurn(idle, "running") : idle),
      issues: [invoyerLink("ABC-042")],
    };
    const live = { state: "bad" as const, from: "Mac B", note, owed: [], at: null };
    using _environment = installFakeEnvironment([chat]);
    updateTests([{ ...test, state: "liveBad", question: null, record: { ...test.record!, live } }]);
    updateSteps([chatStep(chat.id, step)]);
    using _styles = await appStyles();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1440, 900);
    await using screen = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
    const sample = document.body.appendChild(document.createElement("i"));
    using _sample = { [Symbol.dispose]: () => sample.remove() };
    sample.className = "text-destructive";
    const red = getComputedStyle(sample);
    /** The color of the words themselves. */
    const colorsIn = (selector: string, words: string) => {
      const box = screen.container.querySelector(selector)!;
      const said = [...box.querySelectorAll("*")].findLast((part) =>
        [...part.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.includes(words),
        ),
      );
      return said === undefined ? null : getComputedStyle(said).color;
    };
    const isRed = (selector: string, words: string) =>
      vi.waitFor(() => {
        expect(screen.container.querySelector(selector), selector).not.toBeNull();
        expect(colorsIn(selector, words), `${selector}: ${words}`).toBe(red.color);
      });
    const row = `[data-harness-sidebar-session="${chat.id}"]`;
    await isRed(row, "Live check failed");
    const words = screen.container.querySelector(`${row} .truncate.text-xs`)!;
    expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth);
    expect(screen.container.querySelector(`${row} [data-session-emoji="❌"]`)).not.toBeNull();
    await isRed("[data-harness-next-step]", "The live check failed");
    await isRed("[data-harness-next-step]", note);
    expect(page.getByRole("button", { name: "Later" }).query()).toBeNull();

    await act(() => screen.router.navigate({ href: "/today" }));
    const today = isAtWork ? "[data-harness-live-sessions]" : "[data-harness-chat-step]";
    await isRed(today, "The live check failed");
    await isRed(today, note);
    expect(page.getByRole("button", { name: "Later" }).query()).toBeNull();
    await act(() => screen.router.navigate({ href: "/sessions" }));
    if (!isAtWork) await isRed("[data-harness-status-row]", "Needs you");
    await isRed("[data-harness-status-row]", "The live check failed");
    await act(() => screen.router.navigate({ href: "/testing-runs" }));
    await isRed('[data-harness-test-row="ABC-042"]', note);
  },
);

it("Resolver: why a yes put nothing live, and what its chat does about it, stands wherever it shows", async () => {
  const notLive = {
    reason: "checks" as const,
    text: "Its checks failed.",
    next: "The chat asks again.",
    since: "2026-12-29T14:05:00Z",
  };
  const why = `${notLive.text} ${notLive.next}`;
  const { idle, test } = chatAskingAboutTest("thread-not-live");
  const chat: FakeThread = { ...withTurn(idle, "running"), issues: [invoyerLink("ABC-042")] };
  using _environment = installFakeEnvironment([chat]);
  updateTests([{ ...test, question: null, notLive }]);
  updateSteps([chatStep(chat.id, { kind: "working", plan: null, why })]);
  using _styles = await appStyles();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  const row = page.getByRole("link", { name: /^ABC-042/u }).first();
  await expect.element(row).toHaveTextContent("ABC-042Did not go live");
  for (const [href, place] of [
    [`/${ENVIRONMENT_ID}/${chat.id}`, "[data-harness-next-step]"],
    [`/${ENVIRONMENT_ID}/${chat.id}?sessionTab=testing`, "[data-harness-test]"],
    ["/today", "[data-harness-live-sessions]"],
    ["/testing-runs", '[data-harness-test-row="ABC-042"]'],
  ] as const) {
    await act(() => screen.router.navigate({ href }));
    await vi.waitFor(() =>
      expect(screen.container.querySelector(place)?.textContent, href).toContain(why),
    );
    // It is asked about again, so this would contradict it.
    expect(page.getByText("Nothing is asked about it now.").query(), href).toBeNull();
  }
});

it("Resolver: the page of a test that is not live yet offers what its chat offers, and leads there", async () => {
  const { idle, test } = chatAskingAboutTest("thread-parked-page");
  const chat: FakeThread = { ...idle, issues: [invoyerLink("ABC-198")] };
  using _environment = installFakeEnvironment([chat], { acceptCommands: true });
  updateTests([{ ...test, ticket: "ABC-198", state: "accepted", question: null, parked: true }]);
  updateSteps([chatStep(chat.id, { kind: "none", recap: null, reportsTo: null, parked: true })]);
  await using screen = await openApp(`/testing-runs?computer=${ENVIRONMENT_ID}&ticket=ABC-198`);
  await expect.element(page.getByRole("heading", { name: "Not live yet" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Put it live" }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        threadId: chat.id,
        text: "I want it live now. Ask me your question about going live.",
      }),
    ),
  );
  await userEvent.click(page.getByRole("button", { name: "Open chat" }));
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${chat.id}`),
  );
  expect(screen.container.querySelector('[data-harness-session-tab="chat"]')).not.toBeNull();
});

it("Resolver: what a test's chat was told is told once, and again when it never begins", async () => {
  const { idle, test } = chatAskingAboutTest("thread-told-once");
  const chat: FakeThread = { ...idle, issues: [invoyerLink("ABC-198")] };
  using _environment = installFakeEnvironment([chat]);
  const told: Array<string> = [];
  using _dispatch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: OrchestrationV2Command) => {
      if (command.type !== "message.dispatch") return Effect.succeed({ sequence: 1 });
      told.push(command.messageId);
      if (told.length > 1) return Effect.succeed({ sequence: 1 });
      // It arrived, and only the answer was lost.
      return Effect.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: command.commandId,
          commandType: command.type,
          message: "The connection was lost.",
        }),
      );
    },
  );
  updateTests([{ ...test, ticket: "ABC-198", state: "accepted", question: null, parked: true }]);
  // A server that tells no next step for this chat.
  updateSteps([]);
  await using _screen = await openApp(`/testing-runs?computer=${ENVIRONMENT_ID}&ticket=ABC-198`);
  const putLive = page.getByRole("button", { name: "Put it live" });
  const asked = page.getByRole("button", { name: "Asked" });
  await userEvent.click(putLive);
  await expect.element(putLive).toBeEnabled();
  using _timers = fakeTimers({ shouldAdvanceTime: true });
  await userEvent.click(putLive);
  await expect.element(asked).toBeDisabled();
  expect(told).toHaveLength(2);
  expect(told[1]).toBe(told[0]);
  vi.advanceTimersByTime(60_000);
  await expect.element(putLive).toBeEnabled();
  await userEvent.click(putLive);
  await vi.waitFor(() => expect(told).toHaveLength(3));
  expect(told[2]).not.toBe(told[0]);
});

it("Resolver: whoever adds a second account gets no advice against it and no way to T3's site", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("thread-second-account", 1)]);
  using _styles = await appStyles();
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/thread-second-account`);
  await expect.element(page.getByText("Answer 0 for thread-second-account.")).toBeVisible();
  await userEvent.click(document.querySelector("[data-chat-provider-model-picker]")!);
  await userEvent.click(page.getByRole("button", { name: "Add provider" }));
  const dialog = page.getByRole("dialog");
  await userEvent.click(dialog.getByRole("radio", { name: /Codex/ }));
  await userEvent.click(dialog.getByRole("button", { name: "Next" }));
  await expect.element(dialog.getByRole("textbox", { name: "Name" })).toBeVisible();
  await expect.element(dialog.getByRole("note")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("link")).not.toBeInTheDocument();
});

it("Resolver: a ticket's chat does not offer to go back from the ticket's own branch", async () => {
  const plain = { ...threadWithHistory("thread-branch-plain", 1), branch: "main" };
  const ticketed: FakeThread = {
    ...harnessThread("thread-branch-ticket", "ABC-199"),
    branch: "main",
    issues: [invoyerLink("ABC-199")],
  };
  using _environment = installFakeEnvironment([plain, ticketed]);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${plain.id}`);
  await vi.waitFor(() =>
    updateVcsStatus({
      _tag: "snapshot",
      local: {
        isRepo: true,
        hasPrimaryRemote: false,
        isDefaultRef: false,
        refName: "feature/ABC-199",
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
      },
      remote: null,
    }),
  );
  const restore = page.getByRole("button", { name: "Restore branch" });
  const editor = page.getByTestId("composer-editor");
  await userEvent.type(editor, "and now");
  await expect.element(restore).toBeVisible();
  await act(() => screen.router.navigate({ href: `/${ENVIRONMENT_ID}/${ticketed.id}` }));
  await expect.element(page.getByText(`Answer 0 for ${ticketed.id}.`)).toBeVisible();
  await userEvent.type(editor, "go on");
  await expect.element(editor).toHaveTextContent("go on");
  await expect.element(restore).not.toBeInTheDocument();
});

it("Resolver: a test answered on Testing runs counts as being in its chat", async () => {
  const { idle, asking, test } = chatAskingAboutTest("thread-answered-elsewhere");
  using _environment = installFakeEnvironment([asking], { acceptCommands: true });
  updateTests([test]);
  let refuses = true;
  using _answer = answerRpc(HARNESS_TESTS_WS_METHODS.answer, () =>
    refuses
      ? Effect.fail(
          new HarnessTestsError({ reason: "unexpected", detail: "The host did not answer." }),
        )
      : Effect.succeed({ merged: { number: 412, sha: null } }),
  );
  await using _screen = await openApp(`/testing-runs?computer=${ENVIRONMENT_ID}&ticket=ABC-042`);
  const works = page.getByRole("button", { name: "Works, put it live" });
  await expect.element(works).toBeEnabled();
  const told = visits();
  await userEvent.click(works);
  await expect.element(page.getByText("The host did not answer.")).toBeVisible();
  expect(told()).toEqual([]);
  refuses = false;
  await userEvent.click(works);
  await vi.waitFor(() => expect(told()).toEqual([idle.id]));
});

it.each([
  ["This question has already been answered.", false],
  ["Mac A did not answer.", true],
] as const)(
  "Resolver: a second answer refused with %s shows a fault: %s",
  async (message, isShown) => {
    const idle = harnessThread("thread-answered-twice", "ABC-042");
    const thread = withOpenQuestion(idle, "colour", "Which colour?");
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    let refused = 0;
    using _dispatch = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command: OrchestrationV2Command) => {
        if (command.type === "runtime-request.respond") refused += 1;
        return Effect.fail(
          new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message,
          }),
        );
      },
    );
    await using _screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await userEvent.click(page.getByRole("button", { name: /^Pass/u }));
    await vi.waitFor(() => expect(refused).toBe(1), { interval: 100 });
    const fault = page.getByText(message);
    if (isShown) await expect.element(fault).toBeVisible();
    else {
      // Sent, refused and settled: the options can be pressed again, and nothing is said.
      await expect.element(page.getByRole("button", { name: /^Pass/u })).toBeEnabled();
      expect(fault.query()).toBeNull();
    }
  },
);

it("Resolver: a test that waits for another computer is taken back where it waits", async () => {
  const thread: FakeThread = {
    ...harnessThread("thread-waits-for-mac-b"),
    issues: [invoyerLink("ABC-042")],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const waits = harnessTest("accepted", {
    ticket: "ABC-042",
    liveStep: {
      computer: "Mac B",
      state: "waiting",
      since: "2026-12-29T14:10:00Z",
      canTakeBack: true,
    },
  });
  using _styles = await appStyles();
  updateTests([waits]);
  const sent: unknown[] = [];
  using _takeBack = answerRpc(HARNESS_TESTS_WS_METHODS.takeBack, (input: unknown) => {
    sent.push(input);
    const { liveStep: _, ...gone } = waits;
    // The record is the same one: only its row changes.
    updateTests([{ ...gone, parked: true }]);
    return Effect.succeed({});
  });
  await using _screen = await openApp(`/testing-runs?computer=${ENVIRONMENT_ID}&ticket=ABC-042`);
  await expect.element(page.getByRole("heading", { name: "Waits for Mac B" })).toBeVisible();
  const told = visits();
  await userEvent.click(page.getByRole("button", { name: "Don't put it live yet" }));
  await expect
    .element(page.getByRole("heading", { name: "Waits for Mac B" }))
    .not.toBeInTheDocument();
  expect(sent).toEqual([{ ticket: "ABC-042", run: waits.run }]);
  await vi.waitFor(() => expect(told()).toEqual([thread.id]));

  // At once, although its chat hears of it first and works meanwhile.
  updateSteps([chatStep(thread.id, { kind: "working", plan: null })]);
  await expect.element(page.getByRole("heading", { name: "Not live yet" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Put it live" })).toBeEnabled();
  await userEvent.click(page.getByRole("button", { name: "Not right" }));
  const remark = page.getByRole("textbox", { name: "What is not right" });
  await userEvent.fill(remark, "The filter is");
  // Whatever its chat does meanwhile, the owner writes on where they are.
  const field = remark.element();
  for (const step of [
    { kind: "none", recap: null, reportsTo: null },
    { kind: "working", plan: null },
  ] as const) {
    await act(() => updateSteps([chatStep(thread.id, step)]));
  }
  await userEvent.keyboard(" empty.");
  await expect.element(remark).toHaveValue("The filter is empty.");
  expect(remark.element()).toBe(field);
  expect(page.getByText("Written, not sent").query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: thread.id, text: "Not right: The filter is empty." }),
    ),
  );
  await expect.element(remark).not.toBeInTheDocument();
  // One of them is enough until the chat rests again.
  const putLive = page.getByRole("button", { name: "Put it live" });
  // It was told, not asked.
  await expect.element(putLive).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Not right" })).toBeDisabled();
  const rests = { kind: "none", recap: null, reportsTo: null, parked: true } as const;
  updateSteps([chatStep(thread.id, rests, { since: "2026-12-29T14:20:00.000Z" })]);
  await expect.element(putLive).toBeEnabled();
});

it("a chat that is done hides the task list it left open, unless its live version is broken", async () => {
  const items = (["completed", "pending", "pending"] as const).map((status, index) => ({
    content: `Clean up ${index + 1}`,
    status,
  }));
  const thread: FakeThread = withToolResult(
    { ...harnessThread("thread-done-with-tasks", "ABC-042"), issues: [invoyerLink("ABC-042")] },
    CCD_TOOL_NAMES.updatePlan,
    { ok: true, event: { type: "turn.plan", items } },
  );
  using _environment = installFakeEnvironment([thread]);
  using _styles = await appStyles();
  updateSteps([chatStep(thread.id, { kind: "working", plan: null })]);
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const list = page.getByRole("region", { name: "Task list" });
  await expect.element(list.getByText("1/3")).toBeVisible();
  updateSteps([chatStep(thread.id, { kind: "done" })]);
  await expect.element(list).not.toBeInTheDocument();
  await expect.element(page.getByText("Verified live", { exact: true }).last()).toBeVisible();
  updateSteps([chatStep(thread.id, { kind: "done", liveBroken: { why: null } })]);
  await expect.element(list.getByText("1/3")).toBeVisible();
});

it("the owner's look at the live version ends the ticket, or says in its chat what is wrong", async () => {
  const thread: FakeThread = {
    ...harnessThread("thread-owners-look", "ABC-042"),
    issues: [invoyerLink("ABC-042")],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _styles = await appStyles();
  const sent: unknown[] = [];
  const said = { outcome: "not_confirmed", message: "Invoyer did not answer in time." };
  using _stage = answerRpc(TICKET_WS_METHODS.ticketsSetStage, (input: unknown) => {
    sent.push(input);
    return Effect.succeed({ ...said, code: "ABC-042" } as TicketWriteResult);
  });
  const what = "Checked live. The customer's page is behind your sign-in.";
  const look = {
    kind: "stage",
    stage: 11,
    stageLabel: "Shipped",
    failed: false,
    note: null,
    look: { what },
  } as const;
  updateSteps([chatStep(thread.id, look)]);
  await using screen = await openApp("/waiting");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-harness-chat-step]")?.textContent).toContain(
      `Look at the live version · ${what}`,
    ),
  );
  // A list has no room to write in, so the chat opens with the field.
  await userEvent.click(page.getByRole("button", { name: "Something is wrong" }));
  const bar = page.getByRole("region", { name: "Next step" });
  const remark = bar.getByRole("textbox", { name: "What is not right" });
  await userEvent.fill(remark, "The price is missing.");
  await userEvent.click(bar.getByRole("button", { name: "Cancel" }));

  expect(page.getByText("Written, not sent").query()).toBeNull();
  const right = bar.getByRole("button", { name: "Looks right" });
  await userEvent.click(right);
  await expect.element(page.getByText("Invoyer did not answer in time.")).toBeVisible();
  await expect.element(right).toBeEnabled();
  expect(sent).toEqual([{ code: "ABC-042", stage: 12, from: 11 }]);

  await userEvent.click(bar.getByRole("button", { name: "Something is wrong" }));
  await expect.element(remark).toHaveValue("The price is missing.");
  await userEvent.click(bar.getByRole("button", { name: "Send", exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: thread.id, text: "Not right: The price is missing." }),
    ),
  );
  await expect.element(remark).not.toBeInTheDocument();
  expect(sent).toHaveLength(1);

  // The chat repaired it, and the owner looks again.
  updateSteps([chatStep(thread.id, look, { since: "2026-12-29T14:20:00.000Z" })]);
  said.outcome = "confirmed";
  await userEvent.dblClick(right);
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  await expect.element(right).toBeDisabled();
  updateSteps([chatStep(thread.id, { kind: "done" })]);
  await expect.element(bar.getByText("Verified live")).toBeVisible();
});

it("Resolver session: a test that waits for another computer is taken back in its chat too", async () => {
  const thread: FakeThread = {
    ...harnessThread("thread-waits-in-chat"),
    issues: [invoyerLink("ABC-042")],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const liveStep = {
    computer: "Mac B",
    state: "waiting",
    since: "2026-12-29T14:10:00Z",
    canTakeBack: true,
  } as const;
  const waits = harnessTest("accepted", { ticket: "ABC-042", liveStep });
  using _styles = await appStyles();
  updateTests([waits]);
  const none = { kind: "none", recap: null, reportsTo: null } as const;
  const waiting = (running: boolean) =>
    updateSteps([chatStep(thread.id, { ...none, waitsFor: { computer: "Mac B", running } })]);
  waiting(false);
  const sent: unknown[] = [];
  using _takeBack = answerRpc(HARNESS_TESTS_WS_METHODS.takeBack, (input: unknown) => {
    sent.push(input);
    if (sent.length === 1) {
      return Effect.fail(new HarnessTestsError({ reason: "closed", detail: "It runs already." }));
    }
    updateTests([harnessTest("accepted", { ticket: "ABC-042" })]);
    updateSteps([chatStep(thread.id, none)]);
    return Effect.succeed({});
  });
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const bar = page.getByRole("region", { name: "Next step" });
  await expect.element(bar.getByText("Waits for Mac B")).toBeVisible();
  const takeBack = () =>
    userEvent.click(bar.getByRole("button", { name: "Don't put it live yet" }));
  await takeBack();
  await expect.element(page.getByText("It runs already.")).toBeVisible();
  await takeBack();
  await expect.element(bar.getByText("Waits for Mac B")).not.toBeInTheDocument();
  expect(sent).toEqual([waits, waits].map(({ run }) => ({ ticket: "ABC-042", run })));

  // Once it runs there is nothing to take back.
  updateTests([harnessTest("accepted", { ticket: "ABC-042", liveStep })]);
  waiting(true);
  await expect.element(bar.getByText("Live step on Mac B")).toBeVisible();
  await expect.element(bar.getByRole("button")).not.toBeInTheDocument();
});

it("Resolver session: a question about a test is its card, in one place, answered by its buttons only", async () => {
  const { idle, asking, test } = chatAskingAboutTest("thread-test-ok");
  using _environment = installFakeEnvironment([asking], { acceptCommands: true });
  updateTests([test]);
  const answers: unknown[] = [];
  using _answer = answerRpc(HARNESS_TESTS_WS_METHODS.answer, (input: HarnessTestAnswerInput) => {
    answers.push(input);
    return Effect.succeed({ merged: { number: 412, sha: null } });
  });
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  const cards = () => [...screen.container.querySelectorAll("[data-harness-test]")];
  const works = page.getByRole("button", { name: "Works, put it live" });
  await expect.element(works).toBeEnabled();
  expect(cards()).toHaveLength(1);
  expect(cards()[0]!.closest("[data-harness-chat-test]")).not.toBeNull();
  expect(plainQuestion(screen)).toBeNull();
  await expect.element(page.getByTestId("composer-editor")).not.toBeInTheDocument();
  // The keys of the plain question answer nothing.
  await userEvent.keyboard("1");

  const tabs = page.getByRole("tablist", { name: "Session view" });
  await userEvent.click(tabs.getByRole("tab", { name: "Testing" }));
  await vi.waitFor(() => {
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.closest("[data-harness-chat-test]")).toBeNull();
  });
  await userEvent.click(works);
  await vi.waitFor(() =>
    expect(answers).toEqual([
      {
        ticket: "ABC-042",
        run: test.run,
        requestId: "thread-test-ok-ok",
        label: "Works, put it live",
        text: null,
      },
    ]),
  );
  expect(dispatchedCommands().filter(({ type }) => type === "runtime-request.respond")).toEqual([]);

  // Answered: the chat has its message box back, and the test stays readable.
  updateThread(idle);
  updateTests([{ ...test, state: "accepted", revision: "r2", question: null }]);
  await expect.element(works).not.toBeInTheDocument();
  await userEvent.click(tabs.getByRole("tab", { name: "Chat" }));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  expect(cards()).toEqual([]);
});

it.each([
  ["a newer version wrote its test", { record: null }],
  ["its test is about another question", { question: testQuestion() }],
])("Resolver session: the chat keeps its plain question while %s", async (_when, over) => {
  const { idle, asking, test } = chatAskingAboutTest("thread-test-plain", over);
  using _environment = installFakeEnvironment([asking]);
  updateTests([test]);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  await vi.waitFor(() => expect(plainQuestion(screen)).not.toBeNull());
  expect(screen.container.querySelector("[data-harness-chat-test]")).toBeNull();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("Resolver session: Testing shows the ticket's test, and the steps of an earlier one from there", async () => {
  const thread = harnessThread("thread-both-tests");
  using _environment = installFakeEnvironment([thread]);
  using _questions = answerRpc(HARNESS_QUESTIONS_WS_METHODS.list, () =>
    Effect.succeed({ rows: [askedStep(thread, 1, 1, "Pass")], truncated: false }),
  );
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  // The list of steps starts folded in a narrow window.
  await page.viewport(1440, 900);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}?sessionTab=smoke`);
  const steps = () => screen.container.querySelectorAll("[data-smoke-step]").length;
  await expect.element(page.getByText("Step 1", { exact: true })).toBeVisible();

  updateTests([
    harnessTest("testing", { ticket: "ABC-042", record: { checks: testChecks("ptw") } }),
  ]);
  await expect.element(page.getByRole("heading", { name: "I am testing it" })).toBeVisible();
  expect(steps()).toBe(0);
  await userEvent.click(page.getByRole("button", { name: "Earlier test, step by step" }));
  await vi.waitFor(() => expect(steps()).toBe(1));
  await userEvent.click(page.getByRole("button", { name: "Back to the newest test" }));
  await expect.element(page.getByRole("heading", { name: "I am testing it" })).toBeVisible();
});

it("Resolver: Testing runs follows the tests and the earlier runs, also at its old address", async () => {
  const thread: FakeThread = {
    ...harnessThread("thread-harness-runs"),
    issues: [invoyerLink("ABC-042")],
  };
  using _environment = installFakeEnvironment([thread]);
  let rows: HarnessAskedQuestions[] = [];
  using _questions = answerRpc(
    HARNESS_QUESTIONS_WS_METHODS.list,
    (input: HarnessQuestionsListInput) => {
      expect(input).toEqual({ contains: "smoke-" });
      return Effect.succeed({ rows, truncated: false });
    },
  );
  await using screen = await openApp("/smoke-runs");
  await expect.element(page.getByText("No tests yet")).toBeVisible();
  expect(screen.router.state.location.pathname).toBe("/testing-runs");

  rows = [askedStep(thread, 1, 1, null)];
  const waiting = withOpenQuestion(thread, "step-1", "smoke-step 3f9a2c1e 1/1 Step 1");
  updateThread(waiting);
  await expect.element(page.getByText("Step 1 waits on you")).toBeVisible();

  rows = [askedStep(thread, 1, 1, "Pass")];
  updateThread(thread);
  await expect.element(page.getByText("Not confirmed yet")).toBeVisible();

  updateTests([
    harnessTest("testing", { ticket: "ABC-042", record: { checks: testChecks("ptw") } }),
    // Tested outside Resolver: no chat here is about it.
    harnessTest("live", { ticket: "ABC-900", updatedAt: "2099-01-01T00:00:00Z" }),
  ]);
  await userEvent.click(page.getByRole("button", { name: "Watch ABC-042" }));
  await expect.element(page.getByRole("heading", { name: "I am testing it" })).toBeVisible();
  expect(screen.router.state.location).toMatchObject({
    pathname: `/${ENVIRONMENT_ID}/${thread.id}`,
    search: { sessionTab: "testing" },
  });

  await act(() => screen.router.navigate({ to: "/testing-runs" }));
  await userEvent.click(page.getByRole("button", { name: "Pictures ABC-900" }));
  await expect.element(page.getByRole("heading", { name: "Live, checked" })).toBeVisible();
  await expect.element(page.getByText("Brand menu now")).toBeVisible();
  await userEvent.click(page.getByRole("link", { name: "All tests" }));
  await expect.element(page.getByRole("button", { name: "Watch ABC-042" })).toBeVisible();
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
    await expect.element(list).toBeVisible();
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
      headBranch: "feature/ABC-042",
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
    ...harnessThread("thread-harness-stage", "ABC-101"),
    issues: [invoyerLink("ABC-101")],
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
  const chat = screen.container.querySelector("[data-harness-session-chat] > *");

  // Work, a new title and an open turn are no reason to ask.
  invoyer.stage = 9;
  updateThread({ ...withTurn(thread, "running"), title: "ABC-101 Renamed journey" });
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

it("Resolver session: the header's button and the shortcut open and close one panel, of this chat only", async () => {
  const thread = harnessThread("thread-panel", "ABC-164");
  const other = harnessThread("thread-panel-other", "ABC-165");
  using _environment = installFakeEnvironment([thread, other]);
  using _invoyer = fakeInvoyer(6);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const header = () => screen.container.querySelector("[data-harness-session-header]")!;
  const button = () =>
    header().querySelector<HTMLButtonElement>('button[aria-label="Toggle right panel"]')!;
  const panel = page.getByRole("group", { name: "Open a surface" });
  await vi.waitFor(() => expect(button()).not.toBeNull());

  await userEvent.click(button());
  await expect.element(panel).toBeVisible();
  expect(button().getAttribute("aria-pressed")).toBe("true");
  await userEvent.click(button());
  await expect.element(panel).not.toBeInTheDocument();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}{Alt>}b{/Alt}{/ControlOrMeta}");
  await expect.element(panel).toBeVisible();
  expect(button().getAttribute("aria-pressed")).toBe("true");
  // The focus goes back to where it came from, not to the page.
  await act(() => (panel.element() as HTMLElement).focus());
  await userEvent.click(button());
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.element()));

  await userEvent.click(button());
  await expect.element(panel).toBeVisible();
  await act(() => screen.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` }));
  await vi.waitFor(() => expect(header().textContent).toContain("ABC-165"));
  expect(button().getAttribute("aria-pressed")).toBe("false");
});

it("Resolver session: a turn that ends during a ticket request asks once more after it", async () => {
  const thread = harnessThread("thread-harness-one-request", "ABC-102");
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
  updateThread({ ...withTurn(thread, "completed"), title: "ABC-102 Coded journey" });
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
  ["covered", "/settings/scheduled-tasks", "ABC-103"],
  ["closed", "/harness/settings", "ABC-104"],
] as const)(
  "Resolver session: %s by %s it asks nothing, and catches up once when it is back",
  async (state, settings, code) => {
    const thread = harnessThread(`thread-harness-${state}`, code);
    using _environment = installFakeEnvironment([thread]);
    using invoyer = fakeInvoyer(5);
    const location = `/${ENVIRONMENT_ID}/${thread.id}`;
    await using screen = await openApp(location);
    const { router } = screen;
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
  ["named after it", "ABC-105-8", "ABC-105-8 Cart", "Cart"],
  ["renamed", "ABC-106-8", "Cart work", "Cart work"],
  ["named after another ticket", "ABC-107-8", "ABC-042 Cart", "ABC-042 Cart"],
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
      Effect.succeed(PULL_REQUEST_HEAD),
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
    using _rail = openTicketRail();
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
      expect(merged).toEqual([{ code, threadId: thread.id, number: 14, ...PULL_REQUEST_HEAD }]),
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
    const codes = kind === "sessions" ? ["ABC-130", "ABC-131"] : ["ABC-132", "ABC-133"];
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
    using _rail = openTicketRail();
    await using _screen = await openApp(b);
    const { router } = _screen;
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
    expect(document.body.textContent).not.toContain("Posted ✓");
    await go(a);
    await expect.element(page.getByText("Posted ✓")).toBeVisible();
    await expect.element(box).toHaveValue("");
    expect(posts.sent).toEqual([{ code: codes[0], text: "For the first client" }]);
  },
);

it("a merge, its dialog and a starting session stay with their own ticket", async () => {
  const [first, second] = (["ABC-134", "ABC-135"] as const).map((code): FakeThread => ({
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
    Effect.succeed(PULL_REQUEST_HEAD),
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
  await using screen = await openApp(href(second));
  const { router } = screen;
  const go = (to: string) => act(() => router.navigate({ href: to }));
  const merge = page.getByRole("button", { name: "Merge", exact: true });
  const dialog = page.getByRole("alertdialog");
  await expect.element(merge).toBeVisible();
  await go(href(first));
  await vi.waitFor(() => expect(sessionHeader(screen)?.[0]).toBe("ABC-134"));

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

  await go("/tickets/ABC-134");
  await userEvent.click(page.getByRole("button", { name: /ABC-134$/ }).first());
  await expect.element(page.getByRole("button", { name: /ABC-134$/ }).first()).toBeDisabled();
  await go("/tickets/ABC-135");
  await expect.element(page.getByRole("button", { name: /ABC-135$/ }).first()).toBeEnabled();
});

it("Resolver session without a link: takes the ticket its title starts with, subtask number included", async () => {
  const thread = { ...threadWithHistory("thread-unlinked", 1), title: "ABC-108-2 — Cart" };
  using _environment = installFakeEnvironment([thread]);
  using _invoyer = fakeInvoyer(5);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await vi.waitFor(() => expect(sessionHeader(screen)).toEqual(["ABC-108-2", "Cart"]));
  for (const [title, header] of [
    ["ABC-109 - 3 items", ["ABC-109", "3 items"]],
    ["ABC-109: 4 items", ["ABC-109", "4 items"]],
    ["ABC-109-12", ["ABC-109-12", ""]],
    ["Cart for ABC-109", null],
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
    issues: [invoyerLink("ABC-111")],
  };
  const unlinked = { pullRequests: OPEN_PULL_REQUEST };
  const titled = { ...harnessThread("thread-merge-titled", "ABC-112"), ...unlinked };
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
  await using screen = await openApp(location);
  const { router } = screen;
  const merge = page.getByRole("button", { name: "Merge", exact: true });
  for (const [thread, code] of [
    [titled, "ABC-112"],
    [unit, "ABC-111"],
  ] as const) {
    await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/${thread.id}` }));
    await vi.waitFor(() => expect(sessionHeader(screen)?.[0]).toBe(code));
    await expect.element(page.getByRole("list", { name: "Shipping gates" })).toBeInTheDocument();
    await expect.element(merge, { message: code }).not.toBeInTheDocument();
  }

  updateThread({ ...titled, issues: [invoyerLink("ABC-112")] });
  await act(() => router.navigate({ href: location }));
  await expect.element(merge).toBeInTheDocument();
});

it("Resolver sub-session without a link: runs under its parent's ticket, unlike Claude's own subagent", async () => {
  const parent: FakeThread = {
    ...threadWithHistory("thread-linked-parent", 1),
    title: "Coordinator",
    issues: [invoyerLink("ABC-110-2")],
  };
  const unit = {
    ...threadWithHistory("thread-unit", 1),
    title: "ABC-110 Cart API",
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
  await using screen = await openApp(location);
  const { router } = screen;
  await vi.waitFor(() => expect(sessionHeader(screen)).toEqual(["ABC-110-2", "ABC-110 Cart API"]));
  await vi.waitFor(() => expect([...invoyer.codes]).toEqual(["ABC-110-2"]));

  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/${subagent.id}` }));
  await vi.waitFor(() => expect(sessionHeader(screen)).toBeNull());
});

/** Everything an agent can say, said with the word the owner does not want to see. */
function wordyBackend(thread: FakeThread) {
  const code = "ABC-190";
  const summary = {
    code,
    title: "Check out by card",
    stage: 13,
    stageLabel: "Blocked",
    blockedReason: "Smoke test failed",
    project: { id: 1, name: "Demo shop" },
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
  };
  const question = (id: string, text: string, answer: string | null) => ({
    ...askedStep(thread, 1, 1, answer),
    requestId: RuntimeRequestId.make(id),
    ticketCode: code,
    questions: [{ id: "q", header: "Smoke test", question: text, options: ["Pass", "Feedback"] }],
  });
  const answers: ReadonlyArray<readonly [string, unknown]> = [
    [TICKET_WS_METHODS.ticketsToday, [summary]],
    [
      TICKET_WS_METHODS.ticketsGet,
      {
        ...harnessTicket(code, 13),
        ...summary,
        handoff: {
          blocks: [
            { kind: "paragraph", text: "Authorization: smoke test confirmed" },
            { kind: "paragraph", text: "Git: smoke fixes committed" },
          ],
          parked: ["Smoke test on the phone too?"],
          deviations: ["Smoke test skipped"],
          nextAction: "Start smoke test",
        },
      },
    ],
    [TICKET_WS_METHODS.ticketsComments, { comments: [], nextPage: null, total: 0 }],
    [
      HARNESS_UNIT_WS_METHODS.ticket,
      {
        ticket: code,
        coordinatorThreadId: thread.id,
        units: [
          {
            id: "u1",
            title: "Smoke fixes",
            branch: null,
            column: "parked",
            note: "Smoke NOT RUN",
            parked: ["Which smoke run counts?"],
          },
        ],
      },
    ],
    [
      HARNESS_TOOLS_WS_METHODS.unitsBoard,
      [
        {
          ticket: code,
          coordinatorThreadId: thread.id,
          units: [
            {
              id: "u1",
              title: "Smoke fixes",
              branch: null,
              column: "working",
              note: "Smoke NOT RUN",
            },
          ],
        },
      ],
    ],
    [HARNESS_TOOLS_WS_METHODS.ticketCoordinators, []],
    [
      HARNESS_TOOLS_WS_METHODS.queueRows,
      [
        {
          code,
          title: "Check out by card",
          project: "Demo shop",
          stage: 6,
          folder: null,
          queueable: false,
          reason: "Smoke test first",
        },
      ],
    ],
    [HARNESS_TOOLS_WS_METHODS.queueRuns, []],
    [HARNESS_TOOLS_WS_METHODS.scheduledList, []],
    [HARNESS_TOOLS_WS_METHODS.draftsList, []],
    [
      HARNESS_WAITING_WS_METHODS.items,
      [
        {
          kind: "notice",
          id: "push:1",
          title: "Smoke test waits",
          body: "Smoke PASS needed",
          threadId: null,
          since: "2026-12-22T09:00:00.000Z",
        },
      ],
    ],
    [HARNESS_WAITING_WS_METHODS.cards, []],
    [HARNESS_WAITING_WS_METHODS.settingsCards, []],
    [
      HARNESS_SESSIONS_WS_METHODS.accounts,
      {
        accounts: [{ id: "main", label: "Home", reservedFor: null, fill: 0.4, status: "usable" }],
        placements: [{ threadId: thread.id, accountId: "main" }],
      },
    ],
    [
      HARNESS_SESSIONS_WS_METHODS.readyToArchive,
      [{ ticket: code, units: ["Smoke fixes"], threadIds: [thread.id] }],
    ],
    [
      HARNESS_COUNCIL_WS_METHODS.list,
      [
        {
          ticketCode: code,
          target: "diff",
          round: 1,
          recordedAt: "2026-12-22T09:00:00.000Z",
          scores: [{ lens: "Smoke plan", score: 7 }],
          findings: [
            {
              id: "F1",
              severity: "High",
              title: "Smoke test misses the phone",
              location: null,
              verdict: "rejected",
              claim: "The smoke run skips it",
              reason: "Smoke step 4 covers it",
              commit: null,
            },
          ],
          diff: null,
          tokens: null,
        },
      ],
    ],
    [
      HARNESS_GATE_WS_METHODS.report,
      {
        days: 7,
        refusals: 1,
        hooksSince: 0,
        rows: [
          {
            rule: "smokeTest",
            source: "smoke_gate.py",
            count: 1,
            asked: 0,
            letThrough: 0,
            lastReason: "No smoke-test PASS yet",
            lastAt: 0,
          },
        ],
      },
    ],
    [
      HARNESS_QUESTIONS_WS_METHODS.list,
      {
        rows: [
          question("s2", "smoke-pass 111111111111 · Smoke test passed", null),
          question("s1", "smoke-step 3f9a2c1e 1/1 Smoke test the cart", "Too slow"),
        ],
        truncated: false,
      },
    ],
  ];
  const answered = answers.map(([method, answer]) =>
    answerRpc(method, () => Effect.succeed(answer)),
  );
  return {
    [Symbol.dispose]: () => {
      for (const one of answered) one[Symbol.dispose]();
    },
  };
}

const UNWANTED = /smok|(?:test-ok|go-live) \S*[0-9a-f]{4}/iu;
/** Every text the owner can see or hear on the page that holds the word, or a code of the gates. */
const unwantedWords = () => [
  ...[document.title, ...document.body.innerText.split("\n")].filter((line) => UNWANTED.test(line)),
  ...[...document.body.querySelectorAll("[aria-label], [title], [placeholder], [alt]")].flatMap(
    (element) =>
      ["aria-label", "title", "placeholder", "alt"].flatMap((name) => {
        const value = element.getAttribute(name);
        return value !== null && UNWANTED.test(value) ? [`${name}: ${value}`] : [];
      }),
  ),
];

function wordyThread(): FakeThread {
  const code = "ABC-190";
  let thread: FakeThread = {
    ...threadWithHistory("thread-wordy", 1),
    title: `${code} Smoke test of the cart`,
    issues: [{ ...invoyerLink(code), title: "Check out by card" }],
  };
  const events: ReadonlyArray<readonly [string, CcdTurnEvent]> = [
    [CCD_TOOL_NAMES.markChapter, { type: "turn.chapter", title: "Smoke fixes" }],
    [
      CCD_TOOL_NAMES.updatePlan,
      {
        type: "turn.plan",
        intro: "Smoke plan",
        items: [{ content: "Smoke 1/3: the cart opens", status: "in_progress" }],
      },
    ],
  ];
  for (const [toolName, event] of events) {
    thread = withToolResult(thread, toolName, { ok: true, event });
  }
  const item = (id: string, ordinal: number) =>
    base(thread.id, thread.runs.at(-1)!.id, id, ordinal);
  return {
    ...thread,
    items: [
      ...thread.items.map((one) =>
        one.type === "user_message"
          ? // The owner clicked an agent's button.
            { ...one, messageId: wrapUpReplyMessageId(one.messageId), text: "Start smoke test" }
          : one.type === "assistant_message"
            ? {
                ...one,
                text: "**Smoke** test: PASS. smoke-step 3f9a2c1e 1/1\n\n**Smoke steps, run 3f9a2c1e**\n\n| Smoke step | Result |\n| - | - |\n| smoke run | ok |",
              }
            : one,
      ),
      { ...item("thought", 19), type: "reasoning", text: "Loading smoke rules", streaming: false },
      { ...item("notice", 20), type: "system_notice", message: "Smoke run stopped" },
      {
        ...item("command", 21),
        type: "command_execution",
        input: "pnpm check",
        description: "Run the smoke tests",
        exitCode: 0,
      },
      {
        ...item("news", 22),
        type: "notification",
        source: { kind: "command" },
        outcome: "completed",
        summary: 'Command "Run the smoke tests" finished (exit 0)',
      },
      {
        // Resolver's own words, with the question they are about.
        ...item("note", 23),
        type: "user_message",
        createdBy: "system",
        creationSource: "server",
        messageId: MessageId.make("note"),
        inputIntent: "turn_start",
        text: "[Resolver: app note] The owner said yes to: Does it work? test-ok 3e717b5e89da",
        attachments: [],
      },
    ],
  };
}

it("Resolver: no page shows the owner the word their agents use for a test", async () => {
  const asked = withOpenQuestion(
    wordyThread(),
    "s2",
    "smoke-pass 111111111111 do you confirm the smoke PASS?",
  );
  const thread: FakeThread = {
    ...asked,
    items: asked.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            questions: item.questions.map((one) => ({ ...one, header: "Smoke PASS" })),
          }
        : item,
    ),
  };
  const working = withTurn(threadWithHistory("thread-thinking", 1), "running");
  const thinking: FakeThread = {
    ...working,
    items: [
      ...working.items,
      {
        ...base(working.id, working.runs.at(-1)!.id, "thinking", 9),
        type: "reasoning",
        status: "running",
        text: "**Reading the smoke plan**",
        streaming: true,
      },
    ],
  };
  using _environment = installFakeEnvironment([thread, thinking]);
  using _backend = wordyBackend(thread);
  using _rail = openTicketRail();
  updateSteps([
    chatStep(thread.id, {
      kind: "ask",
      ask: "Start the smoke test now?",
      recap: "Smoke NOT RUN.",
      actions: ["Start smoke test", "Skip smoke"],
      canMerge: false,
    }),
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  using _styles = await appStyles();
  await using screen = await openApp("/today");
  // Read in an earlier test.
  refreshTicketsToday();
  refreshWaitingItems();
  appAtomRegistry.refresh(sessionAccountsQuery({ environmentId: ENVIRONMENT_ID, input: {} }));
  const chat = `/${ENVIRONMENT_ID}/${thread.id}`;
  const pages: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["/today", ["Check out by card", "Start the test now?"]],
    ["/tickets", ["Check out by card"]],
    ["/tickets/ABC-190", ["Which test run counts?"]],
    ["/parts/blocked", ["Check out by card"]],
    ["/units", ["Test fixes"]],
    ["/night-queue", ["Test first"]],
    ["/waiting", ["Test waits", "Start the test now?"]],
    ["/council", ["Test misses the phone"]],
    ["/rules", ["No test PASS yet"]],
    ["/testing-runs", ["Test of the cart"]],
    ["/sessions", ["Test of the cart"]],
    ["/archived", []],
    [
      chat,
      [
        "Test: PASS.",
        "Test steps, run 3f9a2c1e",
        "Test 1/3: the cart opens",
        "Start test",
        "Test fixes",
        "Test PASS",
        "do you confirm the test PASS?",
        "Run the test",
        "said yes to: Does it work?",
      ],
    ],
    [`${chat}?sessionTab=interview`, ["Test the cart", "Too slow"]],
    [`${chat}?sessionTab=smoke`, ["Test the cart", "Sign-off"]],
  ];
  for (const [href, shown] of pages) {
    await act(() => screen.router.navigate({ href }));
    for (const text of shown) {
      await vi.waitFor(() => expect(document.body.innerText, href).toContain(text));
    }
    expect(unwantedWords(), href).toEqual([]);
  }

  // Its ending stays in sight however long the row's text is.
  await act(() => screen.router.navigate({ href: chat }));
  await expect.element(page.getByText('" finished (exit 0)', { exact: true })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: /^Worked for/u }));
  await userEvent.click(page.getByRole("button", { name: "Used 1 tool" }));
  await expect.element(page.getByText("Loading test rules").first()).toBeVisible();
  await expect.element(page.getByText("Run the tests", { exact: true }).first()).toBeVisible();
  expect(unwantedWords()).toEqual([]);

  // A thought while the agent works.
  await act(() => screen.router.navigate({ href: `/${ENVIRONMENT_ID}/${thinking.id}` }));
  await expect.element(page.getByText("Reading the test plan").first()).toBeVisible();
  expect(unwantedWords()).toEqual([]);
  openCommandPalette();
  await userEvent.type(page.getByRole("combobox").last(), "ABC-190");
  await expect
    .element(
      page
        .getByRole("dialog")
        .getByText(/Test of the cart/)
        .first(),
    )
    .toBeVisible();
  expect(unwantedWords()).toEqual([]);
});

it("Resolver: in a narrow window every page reads well, and the menu keeps its foot", async () => {
  const other = EnvironmentId.make("environment-render-narrow");
  const ticket = (code: string, title: string, stage: number, stageLabel: string) => ({
    code,
    title,
    stage,
    stageLabel,
    blockedReason: stage === 13 ? "2 parked questions" : null,
    project: { id: 41, name: "Abacus Shop" },
    severityLabel: "Normal",
    dailyStatusLabel: "Planned",
    finished: false,
    // Nobody could read the first one's note.
    ...(code !== "ABC-301" && { authorizationConfirmed: true }),
  });
  const tickets = [
    ticket("ABC-301", "Hide the sold-out badge on the page of a product", 6, "In development"),
    ticket("ABC-302", "Show the delivery day in the basket", 7, "Ready for testing"),
    ticket("ABC-303", "Refund only the shipping costs of an order", 8, "In testing"),
    ticket("WXYZ-2304", "Two languages in the footer", 13, "Blocked"),
    ticket("OPQ-305", "A shorter waiting list for guests", 2, "Scoped"),
  ];
  const chats = tickets.slice(1, 4).map(({ code, title }): FakeThread => ({
    ...threadWithHistory(`thread-narrow-${code}`, 1),
    title: `${code} ${title}`,
    issues: [{ ...invoyerLink(code), title }],
  }));
  const coordinator = chats[0]!;
  const parts = ["Part one", "Part two"].map((title, index) => ({
    ...threadWithHistory(`thread-narrow-part-${index}`, 1),
    title,
    subSessionOf: coordinator.id,
  }));
  const from = mockHarnessSource;
  const date = todayIsoDate();
  const folder = "/Users/somebody/Code/a-folder-with-a-longer-name/abacus-shop";
  const projects = await from.projects();
  const answers: ReadonlyArray<readonly [string, unknown]> = [
    [TICKET_WS_METHODS.ticketsToday, tickets],
    [
      TICKET_WS_METHODS.ticketsGet,
      { ...harnessTicket("ABC-302", 7), ...tickets[1], scope: "<p>Under the total.</p>" },
    ],
    [TICKET_WS_METHODS.ticketsComments, { comments: [], nextPage: null, total: 0 }],
    [TICKET_WS_METHODS.ticketsProjects, await from.invoyerProjects()],
    [
      HARNESS_TOOLS_WS_METHODS.ticketCoordinators,
      chats.map(({ id }, index) => ({
        code: tickets[index + 1]!.code,
        threadId: id,
        state: "waiting",
      })),
    ],
    [
      HARNESS_PROJECT_WS_METHODS.list,
      {
        ...projects,
        projects: projects.projects.map((row) => (row.linked ? { ...row, folder } : row)),
      },
    ],
    [
      HARNESS_TOOLS_WS_METHODS.queueRows,
      tickets.map(({ code, title, stage }) => ({
        code,
        title,
        stage,
        project: "Abacus Shop",
        folder,
        queueable: stage === 6,
        reason: stage === 6 ? `Ready. Runs in ${folder}.` : "Coding needs a recorded start.",
      })),
    ],
    [HARNESS_TOOLS_WS_METHODS.queueRuns, await from.queueRuns([date])],
    [
      HARNESS_TOOLS_WS_METHODS.unitsBoard,
      (await from.board()).slice(0, 1).map((one) => ({ ...one, units: one.units.slice(0, 1) })),
    ],
    [HARNESS_TOOLS_WS_METHODS.scheduledList, await from.scheduled()],
    [HARNESS_TOOLS_WS_METHODS.draftsList, await from.drafts()],
    [HARNESS_TOOLS_WS_METHODS.runList, await from.runCommands()],
    [HARNESS_ARCHIVE_WS_METHODS.list, await from.oldHarnessArchive(null)],
    [HARNESS_WAITING_WS_METHODS.items, []],
    [HARNESS_WAITING_WS_METHODS.cards, []],
    [HARNESS_WAITING_WS_METHODS.settingsCards, []],
    [HARNESS_COUNCIL_WS_METHODS.list, []],
    [HARNESS_QUESTIONS_WS_METHODS.list, { rows: [], truncated: false }],
    [HARNESS_UNIT_WS_METHODS.ticket, { ticket: "ABC-302", coordinatorThreadId: null, units: [] }],
    [
      HARNESS_ACCOUNT_WS_METHODS.list,
      {
        accounts: [
          {
            id: "main",
            label: "Main",
            kind: "signedIn",
            reservedFor: null,
            identity: null,
            meter: { fiveHour: null, sevenDay: null, status: "usable", updatedAt: null },
          },
        ],
        switchAt: 0.98,
        rolloverAt: 0.8,
      },
    ],
    [
      HARNESS_GATE_WS_METHODS.snapshot,
      {
        log: [
          {
            at: Date.parse("2026-12-22T09:00:00.000Z"),
            threadId: coordinator.id,
            command: "git push -u origin feature/ABC-302-delivery-day",
            hosts: ["github.com/acme/abacus-shop (origin)"],
            status: "allowed_for_session",
            reason: null,
          },
        ],
        trusted: [],
        allows: [],
        settings: [],
      },
    ],
    [HARNESS_GATE_WS_METHODS.report, { days: 7, refusals: 0, hooksSince: 0, rows: [] }],
  ];
  using _environment = installFakeEnvironment([...chats, ...parts]);
  const answered = answers.map(([method, answer]) =>
    answerRpc(method, () => Effect.succeed(answer)),
  );
  using _backend = {
    [Symbol.dispose]: () => {
      for (const one of answered) one[Symbol.dispose]();
    },
  };
  const connectionId = "narrow";
  await using _other = {
    [Symbol.asyncDispose]: async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
    },
  };
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Mac B", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Mac B",
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/u, "ws"),
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  updateTests([
    harnessTest("testing", { ticket: "ABC-303", record: { title: tickets[2]!.title } }),
  ]);
  updateSteps([
    ...chats.map(({ id }) =>
      chatStep(id, { kind: "request", request: "command", questions: 0, signoff: null }),
    ),
    ...parts.map(({ id }) =>
      chatStep(id, { kind: "working", plan: null }, { asksIn: coordinator.id }),
    ),
  ]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  using _styles = await appStyles();
  await page.viewport(1000, 900);
  // Nobody has asked this computer before, so no page waits for an earlier test's answer.
  appAtomRegistry.set(pickedComputerAtom, other);
  using _picked = {
    [Symbol.dispose]: () => appAtomRegistry.set(pickedComputerAtom, null),
  };
  await using screen = await openApp("/today");
  refreshTicketsToday();
  const settled = () =>
    vi.waitFor(() => {
      expect(document.querySelector("[data-harness-content]")).not.toBeNull();
      expect(document.body.innerText).not.toMatch(/Reading|Loading|Connecting…/u);
    });
  const faults: Array<string> = [];
  for (const href of [
    "/today",
    "/waiting",
    "/tickets",
    "/tickets/ABC-302",
    "/projects",
    "/projects/new",
    "/sessions",
    "/testing-runs",
    "/council",
    "/accounts",
    "/parts/brainstorm",
    "/parts/coding",
    "/parts/testing",
    "/parts/blocked",
    "/night-queue",
    "/units",
    "/client-drafts",
    "/run-preview",
    "/scheduled",
    "/search",
    "/servers",
    "/archived",
    "/rules",
    "/harness/settings",
    "/new-session",
    "/new-task",
  ]) {
    await act(() => screen.router.navigate({ href }));
    // The last is where the wide layout begins.
    for (const [width, height] of [
      [1000, 900],
      [1000, 800],
      [1280, 900],
    ] as const) {
      await page.viewport(width, height);
      await settled();
      const content = document.querySelector("[data-harness-content]")!;
      const inset = content.parentElement!;
      const settings = document.querySelector('[data-harness-nav="settings"]')!;
      const found = [
        ...unreadableText(inset),
        ...(content.scrollWidth > content.clientWidth + 1 ? ["scrolls sideways"] : []),
        ...(document.body.innerText.match(/\b1 (?:[A-Z]?[a-z]+ ){0,2}[a-z]+[^s\W]s\b/gu) ?? []),
        // The app was called that before; "Old Harness" is what it kept of that one.
        ...(document.body.innerText.match(/(?<!Old )\bHarness\b.*|HARNESS_\w+/gu) ?? []),
        // With one account there is none to move to.
        ...(document.body.innerText.match(/.*\bmoves\b.*/giu) ?? []),
        ...[...inset.querySelectorAll("p")]
          .map((line) => line.innerText.trim())
          .filter((line) => line.endsWith("·")),
        ...(settings.getBoundingClientRect().bottom > height - 10 ? ["Settings is cut off"] : []),
      ];
      faults.push(...found.map((fault) => `${href} ${width}x${height}: ${fault}`));
    }
  }
  expect(faults).toEqual([]);
});

it("Resolver: a sub-session that needs the owner is said in the same words on every page", async () => {
  const code = "ABC-310";
  const thread: FakeThread = {
    ...threadWithHistory("thread-asked-for", 1),
    title: `${code} Pay on collection`,
    issues: [invoyerLink(code)],
  };
  const part: FakeThread = {
    ...threadWithHistory("thread-asking-part", 1),
    title: "Part one",
    subSessionOf: thread.id,
  };
  // On its first run the board knows neither its chat nor that it asks.
  const unit = { id: "u1", title: part.title, branch: null, column: "working", note: "working" };
  const units = { ticket: code, coordinatorThreadId: thread.id };
  using _environment = installFakeEnvironment([thread, part]);
  using _today = answerRpc(TICKET_WS_METHODS.ticketsToday, () =>
    Effect.succeed([
      { ...harnessTicket(code, 6), dailyStatusLabel: null, authorizationConfirmed: true },
    ]),
  );
  using _ticket = answerRpc(TICKET_WS_METHODS.ticketsGet, () =>
    Effect.succeed(harnessTicket(code, 6)),
  );
  using _coordinators = answerRpc(HARNESS_TOOLS_WS_METHODS.ticketCoordinators, () =>
    Effect.succeed([{ code, threadId: thread.id, state: "idle" }]),
  );
  using _board = answerRpc(HARNESS_TOOLS_WS_METHODS.unitsBoard, () =>
    Effect.succeed([{ ...units, units: [unit] }]),
  );
  using _units = answerRpc(HARNESS_UNIT_WS_METHODS.ticket, () =>
    Effect.succeed({ ...units, units: [{ ...unit, parked: [], threadId: null }] }),
  );
  const command = { kind: "request", request: "command", questions: 1, signoff: null } as const;
  updateSteps([
    chatStep(thread.id, { ...command, from: { threadId: part.id, title: part.title } }),
    chatStep(
      part.id,
      { kind: "working", plan: null },
      { asksIn: thread.id, asks: { step: command, text: null } },
    ),
  ]);
  await using screen = await openApp("/today");
  refreshTicketsToday();
  const place = (selector: string) =>
    vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(selector);
      expect(found, selector).not.toBeNull();
      return found!;
    });
  const says = "You: allow a command";
  for (const [href, selector, words] of [
    // It waits, so it stands in the top list and nowhere below it.
    ["/today", "[data-harness-waits] [data-harness-chat-step]", "Allow a command"],
    ["/parts/coding", `[data-harness-part-ticket="${code}"] [data-harness-ticket-step]`, says],
    ["/units", '[data-harness-unit="u1"]', says],
    [`/tickets/${code}`, "[data-unit-column]", "Needs you"],
    [`/tickets/${code}`, "[data-unit-column]", "Allow a command"],
  ] as const) {
    await act(() => screen.router.navigate({ href }));
    const found = await place(selector);
    await vi.waitFor(() => expect(found.textContent, href).toContain(words));
    expect(found.textContent, href).not.toMatch(/working|coding|idle/iu);
  }
});

it("Resolver: what a client, Invoyer or the owner wrote reads as they wrote it on every page", async () => {
  const code = "ABC-204";
  const title = "Smoke test for the smoked sausages";
  const written = threadWithHistory("thread-sold", 1);
  const thread: FakeThread = {
    ...written,
    title: `${code} ${title}`,
    issues: [{ ...invoyerLink(code), title }],
    pullRequests: OPEN_PULL_REQUEST!.map((link) => ({
      ...link,
      snapshot: { ...link.snapshot!, title: `${code}: Smoked sausages, smoke test passed` },
    })),
    items: written.items.map((item) =>
      item.type === "user_message"
        ? { ...item, text: "The smoke test misses the smoked ham" }
        : item.type === "assistant_message"
          ? { ...item, text: "Smoked eels: smoke NOT RUN." }
          : item,
    ),
  };
  const summary = {
    code,
    title,
    stage: 6,
    stageLabel: "Smoke test",
    blockedReason: null,
    project: { id: 1, name: "Smoke test shop" },
    severityLabel: null,
    dailyStatusLabel: null,
    finished: false,
  };
  const comment = {
    id: 1,
    body: "<p>The smoke test is done.</p><ul><li>Smoke test of the oven</li></ul>",
    authorName: "A client",
    createdAt: "2026-12-22T09:00:00.000Z",
    internal: false,
  };
  const answers: ReadonlyArray<readonly [string, unknown]> = [
    [TICKET_WS_METHODS.ticketsToday, [summary]],
    [
      TICKET_WS_METHODS.ticketsGet,
      { ...harnessTicket(code, 6), ...summary, scope: "<p>A <b>smoke</b> test for the cheese</p>" },
    ],
    [TICKET_WS_METHODS.ticketsComments, { comments: [comment], nextPage: null, total: 1 }],
    [
      HARNESS_TOOLS_WS_METHODS.queueRows,
      [
        {
          code,
          title,
          project: "Smoke test shop",
          stage: 6,
          folder: null,
          queueable: false,
          reason: "No.",
        },
      ],
    ],
    [
      HARNESS_WAITING_WS_METHODS.items,
      [
        {
          kind: "notice",
          id: "push:sold",
          title: `Stuck waiting: ${thread.title}`,
          body: "Write in it.",
          threadId: thread.id,
          since: "2026-12-22T09:00:00.000Z",
        },
      ],
    ],
  ];
  using _environment = installFakeEnvironment([thread]);
  const answered = answers.map(([method, answer]) =>
    answerRpc(method, () => Effect.succeed(answer)),
  );
  using _backend = {
    [Symbol.dispose]: () => {
      for (const one of answered) one[Symbol.dispose]();
    },
  };
  using _rail = openTicketRail();
  updateTests([harnessTest("testing", { ticket: code, record: { title } })]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1440, 900);
  using _styles = await appStyles();
  await using screen = await openApp("/today");
  refreshTicketsToday();
  refreshWaitingItems();
  const chat = `/${ENVIRONMENT_ID}/${thread.id}`;
  const shown = "Smoke test for the smoked sausages";
  const pages: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["/today", []],
    ["/tickets", []],
    [
      `/tickets/${code}`,
      [
        "Smoke test shop",
        "smoke test for the cheese",
        "smoke test is done.",
        "Smoke test of the oven",
      ],
    ],
    ["/parts/coding", []],
    ["/night-queue", []],
    ["/new-session", []],
    ["/waiting", [`Stuck waiting: ABC-204 ${shown}`]],
    ["/sessions", []],
    // What the agent wrote calls only the test a test.
    [chat, ["The smoke test misses the smoked ham", "Smoked eels: test NOT RUN."]],
    [`${chat}?sessionTab=testing`, []],
  ];
  await act(() => screen.router.navigate({ href: "/testing-runs" }));
  await vi.waitFor(() => expect(document.body.innerText).toContain("Test for the smoked sausages"));
  for (const [href, more] of pages) {
    await act(() => screen.router.navigate({ href }));
    for (const text of [shown, ...more]) {
      await vi.waitFor(() => expect(document.body.innerText, href).toContain(text));
    }
  }
  openCommandPalette();
  await userEvent.type(page.getByRole("combobox").last(), code);
  await expect
    .element(page.getByRole("dialog").getByText(new RegExp(shown, "u")).first())
    .toBeVisible();
});

it("Resolver: a ticket's test, its card and its addresses never use that word either", async () => {
  const code = "ABC-192";
  const text = `${code} smoke is done. test-ok aaaaaaaaaaaa`;
  const thread: FakeThread = {
    ...withOpenQuestion(threadWithHistory("thread-wordy-test", 1), "ok", text, TEST_ANSWERS),
    title: `${code} Smoke test the cart`,
    issues: [invoyerLink(code)],
  };
  const words = {
    title: "Smoke test the cart",
    checks: testChecks("pf", ["Smoke test: the cart opens", "Smoke test: the total is right"]).map(
      (check) => ({ ...check, note: "Smoke step failed" }),
    ),
    pictures: [{ file: "a.png", caption: "Smoke picture", pair: null, side: null }],
    ask: [{ do: "Open the smoke test page", see: "Smoke passed" }],
    address: { url: "https://mac-a.example.ts.net/", account: null },
    decided: ["Skipped smoke step 3"],
    notTested: ["Smoke test on the phone"],
    rejected: ["More smoke tests"],
    security: {
      state: "open",
      by: "codex",
      found: 1,
      fixed: 0,
      open: [{ severity: "high", title: "The smoke test key is public" }],
      known: 0,
      note: "Smoke rules read",
    },
    goesLive: "The merge puts it live after the smoke run.",
  } as const;
  const question = testQuestion({
    threadId: thread.id,
    requestId: RuntimeRequestId.make("ok"),
    text,
  });
  const over = { ticket: code, record: words };
  using _environment = installFakeEnvironment([thread]);
  using _ticket = answerRpc(TICKET_WS_METHODS.ticketsGet, () =>
    Effect.succeed(harnessTicket(code, 8)),
  );
  updateTests([harnessTest("ready", { ...over, question })]);
  const chat = `/${ENVIRONMENT_ID}/${thread.id}`;
  await using screen = await openApp("/smoke-runs");
  const seen = async (...shown: ReadonlyArray<string>) => {
    for (const one of shown) {
      await vi.waitFor(() => expect(document.body.innerText).toContain(one));
    }
    expect(unwantedWords()).toEqual([]);
    expect(screen.router.state.location.href).not.toMatch(UNWANTED);
  };
  await seen("Test the cart", "1 ticket waits on you");
  const card = [
    "Test picture",
    "Open the test page",
    "Security: 1 serious finding open",
    "after the test run",
  ];
  await act(() => screen.router.navigate({ href: chat }));
  await seen(...card);
  await act(() => screen.router.navigate({ href: `${chat}?sessionTab=smoke` }));
  await seen(...card, "Skipped test step 3", "Test on the phone", "More tests");
  await userEvent.click(page.getByRole("button", { name: "Security: 1 serious finding open" }));
  await seen("The test key is public");

  updateTests([harnessTest("fixing", { ...over, revision: "r2" })]);
  await seen("I found a fault and am fixing it", "Test: the total is right", "Test step failed");
});

it("Resolver: only the desktop app of the computer for live work carries live steps", async () => {
  const live = { environmentId: ENVIRONMENT_ID, name: "Mac A" };
  let following = 0;
  using _runs = answerRpc(HARNESS_LIVE_WS_METHODS.runs, () => {
    following += 1;
    return Stream.make([]).pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(Effect.sync(() => void (following -= 1))),
    );
  });
  using _environment = installFakeEnvironment([threadWithHistory("thread-live-work", 1)], {
    settings: { harnessLiveComputer: live },
  });
  await using _screen = await openApp("/today");
  const runs: boolean[] = [];
  const desktop = {
    setRunsWhenClosed: async (runsWhenClosed: boolean) => void runs.push(runsWhenClosed),
  };
  // A browser's page: it does not even listen.
  const stopPage = startLiveWork(appAtomRegistry, undefined);
  const stopApp = startLiveWork(appAtomRegistry, desktop as never);
  await vi.waitFor(() => expect(runs.at(-1)).toBe(true));
  await vi.waitFor(() => expect(following).toBe(1));
  updateServerSettings({ harnessLiveComputer: null });
  await vi.waitFor(() => expect(runs.at(-1)).toBe(false));
  await vi.waitFor(() => expect(following).toBe(0));
  stopApp();
  stopPage();
});

it("Resolver session: what the owner reads as a test goes back in the words it was asked in", async () => {
  const idle: FakeThread = {
    ...threadWithHistory("thread-original-words", 1),
    issues: [invoyerLink("ABC-191")],
  };
  using _environment = installFakeEnvironment([idle], { acceptCommands: true });
  using _ticket = answerRpc(TICKET_WS_METHODS.ticketsGet, () =>
    Effect.succeed(harnessTicket("ABC-191", 8)),
  );
  updateSteps([
    chatStep(idle.id, {
      kind: "ask",
      ask: "Start the smoke test?",
      recap: "Built.",
      actions: ["Start smoke test", "Not now"],
      canMerge: false,
    }),
  ]);
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/${idle.id}`);
  await userEvent.click(page.getByRole("button", { name: "Start test", exact: true }));
  const sent = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch" ? [command.text] : [],
    );
  await vi.waitFor(() => expect(sent()).toEqual(["Start smoke test"]));

  // The owner's gate reads the answers in the chat: a step's, and a sign-off's.
  const answers = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "runtime-request.respond" ? [command.answers] : [],
    );
  const asked: ReadonlyArray<readonly [string, string, string, string]> = [
    ["step", "smoke-step 3f9a2c1e 1/1 Cart opens", "Smoke Pass", "Test Pass"],
    ["sign-off", "smoke-pass 111111111111 · All passed", "Yes, smoke PASS", "Yes, test PASS"],
  ];
  for (const [id, question, option, shown] of asked) {
    const open = withOpenQuestion(idle, id, question);
    const item = open.items.at(-1)!;
    const thread = {
      ...open,
      items: [
        ...open.items.slice(0, -1),
        item.type !== "user_input_request"
          ? item
          : {
              ...item,
              questions: item.questions.map((one) => ({
                ...one,
                options: [{ label: option, description: "Smoke is fine" }, one.options[1]!],
              })),
            },
      ],
    };
    const before = answers().length;
    await act(() => updateThread(thread));
    await userEvent.click(page.getByRole("button", { name: new RegExp(shown, "u") }));
    await vi.waitFor(() => expect(answers().slice(before)).toEqual([{ q: option }]));
    await act(() =>
      updateThread({
        ...thread,
        runtimeRequests: thread.runtimeRequests!.map((request) => ({
          ...request,
          status: "resolved",
        })),
      }),
    );
  }
});

it("Resolver: a parked question's answer names it as the unit asked it", async () => {
  // Its own chat: a command that an earlier test left open would hold this one's.
  const coordinator = threadWithHistory("thread-parked-coordinator", 1);
  using _environment = installFakeEnvironment([wordyThread(), coordinator], {
    acceptCommands: true,
  });
  using _backend = wordyBackend(wordyThread());
  const sent: unknown[] = [];
  using _answer = answerRpc(HARNESS_UNIT_WS_METHODS.answerParked, (input: unknown) => {
    sent.push(input);
    return Effect.succeed({ coordinatorThreadId: coordinator.id });
  });
  await using _screen = await openApp("/tickets/ABC-190");
  await expect.element(page.getByText("Which test run counts?")).toBeVisible();
  const told = visits();
  await userEvent.fill(page.getByRole("textbox", { name: "Your answer" }), "The last one.");
  await userEvent.click(page.getByRole("button", { name: "Answer · send" }));
  await vi.waitFor(() =>
    expect(sent).toEqual([
      {
        ticket: "ABC-190",
        answers: [{ unit: "u1", question: "Which smoke run counts?", answer: "The last one." }],
      },
    ]),
  );
  await vi.waitFor(() => expect(told()).toEqual([coordinator.id]));
});

it("Resolver session: its next step answers with a click, and only the owner's own Merge merges", async () => {
  let thread: FakeThread = {
    ...threadWithHistory("thread-next-step", 1),
    issues: [invoyerLink("ABC-160")],
    pullRequests: OPEN_PULL_REQUEST,
  };
  const answers: ReadonlyArray<readonly [string, CcdTurnEvent]> = [
    [CCD_TOOL_NAMES.markChapter, { type: "turn.chapter", title: "Smoke fixes" }],
    [
      CCD_TOOL_NAMES.updatePlan,
      { type: "turn.plan", items: [{ content: "Open the pull request", status: "in_progress" }] },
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
    Effect.succeed(PULL_REQUEST_HEAD),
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
  await expect.element(page.getByText("Test fixes")).toBeVisible();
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
    { code: "ABC-160", threadId: thread.id, number: 14, ...PULL_REQUEST_HEAD },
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

/** A sub-session that asks to run a command. */
function askingToRun(
  name: string,
  title: string,
  parent: ThreadId,
  createdAt = "2026-12-29T09:00:00.000Z",
): FakeThread & { readonly requestId: RuntimeRequestId } {
  const requestId = RuntimeRequestId.make(`${name}-approval`);
  const open = withOpenQuestion(threadWithHistory(name, 1), requestId, "");
  return {
    ...open,
    title,
    subSessionOf: parent,
    runs: open.runs.map((run) => ({ ...run, status: "running" as const, completedAt: null })),
    items: open.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            type: "approval_request" as const,
            requestKind: "command" as const,
            prompt: "vp run build",
          }
        : item,
    ) as FakeThread["items"],
    runtimeRequests: open.runtimeRequests!.map((request) => ({
      ...request,
      kind: "command" as const,
      createdAt: DateTime.makeUnsafe(createdAt),
    })),
    requestId,
  };
}

it("a command can be allowed while the chat goes on writing above it", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1400, 900);
  using _styles = await appStyles();
  const { subSessionOf: _none, ...asking } = askingToRun(
    "thread-writes-on",
    "Build",
    ThreadId.make("nobody"),
  );
  const written = (paragraphs: number): FakeThread => ({
    ...asking,
    items: [
      ...asking.items.slice(0, -1),
      {
        ...base(asking.id, asking.runs.at(-1)!.id, "written", 3),
        type: "assistant_message",
        status: "running",
        messageId: MessageId.make("written"),
        text: Array.from({ length: paragraphs }, (_, at) => `Paragraph ${at}.`).join("\n\n"),
        streaming: true,
      },
      ...asking.items.slice(-1),
    ] as FakeThread["items"],
  });
  using _environment = installFakeEnvironment([written(30)], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${asking.id}`);
  const allow = page.getByRole("button", { name: "Allow once", exact: true });
  await expect.element(allow).toBeVisible();
  using _steady = {
    [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
  };
  steadyPresses.isWaiting = true;
  // The list follows its end, so each paragraph pushes the button away for a moment.
  const { height, width, x, y } = allow.element().getBoundingClientRect();
  const mouse = { clientX: x + width / 2, clientY: y + height / 2 };
  let paragraphs = 30;
  await expect
    .poll(
      () => {
        updateThread(written((paragraphs += 1)));
        return pressCounts(allow.element(), new PointerEvent("pointerdown", mouse));
      },
      { interval: 150, timeout: 6_000 },
    )
    .toBe(true);
});

it("a sub-session's approval can be answered in the chat that started it", async () => {
  const parent = threadWithHistory("thread-asking-parent", 1);
  const child = askingToRun("thread-asking-child", "Cart API unit", parent.id);
  using _environment = installFakeEnvironment([parent, child], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Allow once", exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: child.id, requestId: child.requestId }),
    ),
  );
});

it("a sub-session's approval stands on its card only, and its question in the conversation", async () => {
  const parent = threadWithHistory("thread-announced-once", 1);
  const approval = askingToRun("thread-asks-approval", "Cart API unit", parent.id);
  const working = withTurn(threadWithHistory("thread-asks-question", 1), "running");
  const question: FakeThread = {
    ...withOpenQuestion(working, "which-one", "Which one?"),
    title: "Prices unit",
    subSessionOf: parent.id,
  };
  using _environment = installFakeEnvironment([parent, approval, question]);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  const card = page.getByRole("region", { name: "Approval from Cart API unit" });
  await expect.element(card).toBeVisible();
  const outsideTheCard = () =>
    [...screen.container.querySelectorAll("button")]
      .filter((button) => button.closest("[data-child-approval]") === null)
      .map((button) => button.textContent)
      .filter((text) => /^(?:Cart API unit|Prices unit|Open .*)$/u.test(text));
  await vi.waitFor(() => expect(outsideTheCard()).toEqual(["Prices unit", "Open question"]));

  updateThread({ ...question, runtimeRequests: [] });
  await vi.waitFor(() => expect(outsideTheCard()).toEqual([]));
  await expect.element(card).toBeVisible();
});

it("Resolver: a ticket's chat answers for all its sub-sessions, also those of the chat it had before", async () => {
  const chat: FakeThread = {
    ...harnessThread("thread-carrier", "ABC-194"),
    issues: [invoyerLink("ABC-194")],
  };
  const before = ThreadId.make("thread-before-the-move");
  const cart = askingToRun("thread-cart", "Cart unit", before, "2026-12-29T09:00:00.000Z");
  const prices = askingToRun(
    "thread-prices",
    "Smoke test of the prices",
    before,
    "2026-12-29T09:05:00.000Z",
  );
  const asked = (askers: ReadonlyArray<typeof cart>) =>
    updateSteps([
      {
        ...chatStep(chat.id, {
          kind: "request",
          request: "command",
          questions: askers.length,
          signoff: null,
          from: { threadId: askers[0]!.id, title: askers[0]!.title! },
        }),
        approvals: askers.map((asker) => ({
          threadId: asker.id,
          requestId: asker.requestId,
          session: { threadId: asker.id, title: asker.title! },
          since: "2026-12-29T09:00:00.000Z",
        })),
      },
    ]);
  const answered = (asker: typeof cart): FakeThread => ({
    ...asker,
    items: asker.items.filter((item) => item.type !== "approval_request"),
    runtimeRequests: [],
  });
  using _environment = installFakeEnvironment([chat, prices, cart], { acceptCommands: true });
  using _invoyer = fakeInvoyer(8);
  asked([cart, prices]);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${chat.id}`);
  const cards = () =>
    [...screen.container.querySelectorAll('section[aria-label^="Approval from"]')].map((card) =>
      card.getAttribute("aria-label"),
    );
  await vi.waitFor(() =>
    expect(cards()).toEqual(["Approval from Cart unit", "Approval from Test of the prices"]),
  );
  await expect.element(page.getByText("2 approvals wait, the oldest first")).toBeVisible();
  // The cards are the next step; the bar does not say it once more.
  expect(screen.container.querySelector("[data-harness-next-step]")).toBeNull();

  const first = page.getByRole("region", { name: "Approval from Cart unit" });
  await userEvent.click(first.getByRole("button", { name: "Allow once", exact: true }));
  const responses = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "runtime-request.respond" ? [command.threadId] : [],
    );
  await vi.waitFor(() => expect(responses()).toEqual([cart.id]));
  updateThread(answered(cart));
  asked([prices]);
  await vi.waitFor(() => expect(cards()).toEqual(["Approval from Test of the prices"]));

  // Stopped meanwhile, while the ticket's next step still names it.
  updateThread(answered(prices));
  await vi.waitFor(() => expect(cards()).toEqual([]));
  expect(responses()).toEqual([cart.id]);
});

it("Resolver: what has no card in the ticket's chat leads to the sub-session, a folder is approved there", async () => {
  const chat: FakeThread = {
    ...harnessThread("thread-asks-for-others", "ABC-195"),
    issues: [invoyerLink("ABC-195")],
  };
  const unit = askingToRun("thread-shelves", "Shelves unit", chat.id);
  const from = { threadId: unit.id, title: "Shelves unit" };
  const ask = (step: HarnessNextStep) => updateSteps([chatStep(chat.id, step)]);
  using _environment = installFakeEnvironment([chat, { ...unit, runtimeRequests: [] }], {
    acceptCommands: true,
  });
  using _invoyer = fakeInvoyer(8);
  const folder = "~/Code/shelves";
  let settings: ReadonlyArray<HarnessSettingsCard> = [
    { folder: "~/Code/other", sources: [], seen: "seen-other", threadIds: [chat.id] },
    {
      folder,
      sources: [{ path: ".claude/settings.json", text: '{"hooks":{}}' }],
      seen: "seen-shelves",
      threadIds: [unit.id],
    },
  ];
  const read = Promise.withResolvers<void>();
  using _settings = answerRpc(HARNESS_WAITING_WS_METHODS.settingsCards, () =>
    Effect.promise(() => read.promise.then(() => settings)),
  );
  const approved: unknown[] = [];
  using _approve = answerRpc(HARNESS_WAITING_WS_METHODS.approveSettings, (input: unknown) => {
    approved.push(input);
    settings = [];
    return Effect.void;
  });
  ask({ kind: "request", request: "settings", questions: 0, signoff: null, from });
  const here = `/${ENVIRONMENT_ID}/${chat.id}`;
  using _styles = await appStyles();
  await using screen = await openApp(here);
  // An earlier test may have left the list cached.
  appAtomRegistry.refresh(settingsCardsQuery({ environmentId: ENVIRONMENT_ID, input: {} }));
  const bar = page.getByRole("region", { name: "Next step" });
  await expect.element(bar.getByText("Asked by Shelves unit")).toBeVisible();
  // Which folder it is about is not known yet.
  const review = bar.getByRole("button", { name: "Review settings" });
  await expect.element(review).toBeDisabled();
  await act(() => read.resolve());
  await expect.element(review).toBeEnabled();
  await userEvent.click(review);
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText('{"hooks":{}}')).toBeVisible();
  expect(approved).toEqual([]);
  await userEvent.click(dialog.getByRole("button", { name: "Approve settings" }));
  await vi.waitFor(() => expect(approved).toEqual([{ folder, seen: "seen-shelves" }]));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router.state.location.pathname).toBe(here);

  // Only one that was open before the update.
  ask({ kind: "request", request: "secret", questions: 1, signoff: null, from });
  await userEvent.click(bar.getByRole("button", { name: "Open the sub-session" }));
  await vi.waitFor(() =>
    expect(screen.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${unit.id}`),
  );
  await act(() => screen.router.navigate({ href: here }));
  ask({ kind: "stuck", reason: "Claude lost its sign-in.", from });
  await expect.element(bar.getByText("A sub-session is stuck waiting")).toBeVisible();
  await expect.element(bar.getByRole("button", { name: "Open the sub-session" })).toBeVisible();
});

it("Resolver: a sub-session opened by hand does not say that nothing is to do above its own approval", async () => {
  const parent = threadWithHistory("thread-asks-in", 1);
  const child = askingToRun("thread-opened-by-hand", "Cart unit", parent.id);
  using _environment = installFakeEnvironment([parent, child], { acceptCommands: true });
  updateSteps([{ ...chatStep(child.id, { kind: "working", plan: null }), asksIn: parent.id }]);
  await using screen = await openApp(`/${ENVIRONMENT_ID}/${child.id}`);
  await expect.element(page.getByRole("button", { name: "Allow once", exact: true })).toBeVisible();
  expect(screen.container.querySelector("[data-harness-next-step]")).toBeNull();
  updateThread({ ...child, runtimeRequests: [] });
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-harness-next-step]")).not.toBeNull(),
  );
});

it("a ticket chat that was put aside says so once, with the time it comes back", async () => {
  const until = "2099-01-01T09:00:00.000Z";
  const ticketed: FakeThread = {
    ...harnessThread("thread-put-aside", "ABC-162"),
    issues: [invoyerLink("ABC-162")],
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
  await using _screen = await openApp(`/${ENVIRONMENT_ID}/${ticketed.id}`);
  const { router } = _screen;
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
    { ...harnessThread("thread-limit-hold", "ABC-161"), issues: [invoyerLink("ABC-161")] },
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
  expect(bar.element().textContent).toBe("Waiting for an account with room");
  expect(bar.element().getBoundingClientRect().height).toBe(34);
  expect(bar.element().querySelector("button, a")).toBeNull();
  const emoji = () =>
    screen.container
      .querySelector(`[data-harness-sidebar-session="${thread.id}"] [data-session-emoji]`)
      ?.getAttribute("data-session-emoji");
  expect(emoji()).toBe("⏳");

  // It does not end: the owner has to act, so nothing may promise that it goes on by itself.
  const held = chatStep(thread.id, { kind: "held", reason: "limit" });
  const reason = "Press Stop in it, then write in it.";
  updateSteps([chatStep(thread.id, { kind: "stuck", reason })]);
  await expect.element(bar.getByText("This chat is stuck waiting")).toBeVisible();
  await expect.element(bar.getByText(reason)).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
  expect(emoji()).toBe("✋");
  updateSteps([held]);
  await expect.element(bar.getByText("Waiting for an account with room")).toBeVisible();
  await expect.element(notice).toBeVisible();
  expect(emoji()).toBe("⏳");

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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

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
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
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
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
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
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `t3` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installFakeEnvironment([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.t3.codes/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [run] };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds; the count starts after it.
  command("warm-up", 2, "running");
  command("warm-up", 2, "completed");
  await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  for (const [index, id] of ["first", "second"].entries()) {
    command(id, index + 3, "running");
    command(id, index + 3, "completed");
  }
  await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  await expect.element(page.getByText("Ran ls")).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});

it("the status list stands above the chat, and stays as it is while the chat writes", async () => {
  const working = (name: string): HarnessNextStep => ({
    kind: "working",
    plan: { step: 1, of: 3, name },
  });
  const history = threadWithHistory("coord", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const coord: FakeThread = {
    ...history,
    title: "ABC-071 Seller import",
    issues: [invoyerLink("ABC-071")],
    runs: [run],
  };
  const sub: FakeThread = {
    ...threadWithHistory("import", 1),
    title: "ABC-071 Import",
    subSessionOf: ThreadId.make("coord"),
  };
  const steps = (name: string) => [
    chatStep("coord", working("Waiting for the parts"), { stage: 6 }),
    chatStep("import", working(name), { asksIn: "coord", tasks: { done: 0, of: 3 } }),
  ];
  using _environment = installFakeEnvironment([coord, sub]);
  updateSteps(steps("Reading the file"));
  await using app = await openApp(`/${ENVIRONMENT_ID}/${coord.id}`);
  const list = page.getByRole("region", { name: "Sub-sessions" });
  await expect.element(list.getByText("Reading the file")).toBeVisible();
  const top = (selector: string) =>
    app.container.querySelector(selector)!.getBoundingClientRect().top;
  expect(top("[data-harness-status-list]")).toBeLessThan(top("[data-harness-next-step]"));

  const changes: Array<MutationRecord> = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(list.element(), {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  const item = history.items[1]!;
  for (let token = 1; token <= 100; token += 1) {
    pushThreadEvent({
      id: EventId.make(`event-${token}`),
      type: "turn-item.updated",
      threadId: coord.id,
      occurredAt: item.updatedAt,
      payload: {
        ...item,
        id: TurnItemId.make("coord-writes"),
        ordinal: 2,
        status: "running",
        completedAt: null,
        text: `word ${token}`,
        streaming: true,
      } as never,
    } as never);
    // The server's own list of chats changes with it as well.
    if (token % 10 === 0) updateThread({ ...sub, items: [...sub.items] });
  }
  await vi.waitFor(() =>
    expect(
      appAtomRegistry
        .get(
          environmentThreadDetails.quietVisibleTurnItemsAtom(
            scopeThreadRef(ENVIRONMENT_ID, coord.id),
          ),
        )
        .map((row) => row.item.id),
    ).toContain("coord-writes"),
  );
  await expect.element(page.getByText("word 100")).toBeVisible();
  expect(changes).toEqual([]);

  // A new step does change it.
  updateSteps(steps("Testing prices"));
  await expect.element(list.getByText("Testing prices")).toBeVisible();
  observer.disconnect();

  await userEvent.click(list.getByRole("link", { name: /^Import/ }));
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/import`),
  );
  await expect.element(list).not.toBeInTheDocument();
});
