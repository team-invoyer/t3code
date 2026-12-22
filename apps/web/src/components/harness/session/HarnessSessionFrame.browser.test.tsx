import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import { Atom, AtomRegistry } from "effect/reactivity";
import { use, useRef, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { ComposerPendingUserInputPanel } from "~/components/chat/ComposerPendingUserInputPanel";
import { usePasteToFocusComposer } from "~/components/chat/usePasteToFocusComposer";
import { useDictationSubmissionShortcut } from "~/speech/useDictationSubmissionShortcut";
import { environmentProjects } from "~/state/projects";
import { environmentThreadShells } from "~/state/threads";
import { chatGitStatusAtom, vcsEnvironment } from "~/state/vcs";

import { render } from "../../../../test/render";
import { HarnessSessionView } from "./HarnessSessionFrame";
import {
  useHarnessSession,
  type HarnessSessionInfo,
  type MergeOutcome,
  type SessionTicket,
} from "./sessionData";
import { sessionTestingRun, type TestingRun } from "./testingRun";

const ticket: TicketDetail = {
  code: "INVR-596",
  title: "Harness hello",
  stage: 1,
  stageLabel: "Not started",
  blockedReason: null,
  status: null,
  project: { id: 3, name: "invoyer-admin" },
  parentCode: null,
  gameplan: null,
  scope: "<p>Say hello from the harness admin page.</p>",
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
};

const session: HarnessSessionInfo = {
  environmentId: EnvironmentId.make("env-1"),
  ticketCode: "INVR-596",
  ticketTitle: "Harness hello",
  branch: "chore/INVR-596-harness-hello",
  pullRequest: null,
};

const loaded: SessionTicket = {
  ticket,
  ticketError: null,
  comments: [],
  commentsError: null,
  onPost: () => Promise.resolve({ kind: "confirmed" }),
};

const frame = (
  options: {
    readonly session?: HarnessSessionInfo;
    readonly ticket?: SessionTicket;
    readonly testingRun?: TestingRun | null;
    readonly merge?: (() => Promise<MergeOutcome>) | null;
    readonly chat?: ReactNode;
  } = {},
) => (
  <HarnessSessionView
    viewKey="env-1:thread-1"
    session={options.session ?? session}
    ticket={options.ticket ?? loaded}
    testingRun={options.testingRun ?? null}
    merge={options.merge ?? null}
  >
    {options.chat ?? <div />}
  </HarnessSessionView>
);

const withPr: HarnessSessionInfo = {
  ...session,
  pullRequest: {
    number: 42,
    state: "open",
    headBranch: "chore/INVR-596-harness-hello",
    baseBranch: "main",
  },
};
const atStage = (stage: number): SessionTicket => ({ ...loaded, ticket: { ...ticket, stage } });

describe("Session frame", () => {
  it("shows the session's own branch and ticket, with no PR or ship action it does not have", async () => {
    await using screen = await render(frame(), { router: false });
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    const header = screen.container.querySelector("[data-harness-session-header]")!;
    expect(header.textContent).toContain("chore/INVR-596-harness-hello");
    expect(header.textContent).not.toContain("PR #");
    expect(screen.container.querySelector("[data-harness-shipping-bar]")).toBeNull();
    expect(screen.container.textContent).not.toContain("Merge and ship");
    expect(screen.container.textContent).not.toContain("kasdar");
  });

  it("highlights the delivery stage the ticket is at", async () => {
    await using screen = await render(frame(), { router: false });
    const strip = screen.container.querySelector("[data-harness-delivery-strip]")!;
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    expect(strip.querySelector("[data-current]")?.textContent).toBe("Scoping");
    expect(strip.textContent).not.toContain("Testing");
    expect(screen.container.querySelector("aside")?.textContent).not.toContain("In testing");
  });

  it("lists the session's testing run with each step's answer", async () => {
    const question = (n: number, title: string) => `smoke-step 3f9a2c1e ${n}/3 ${title}`;
    const run = sessionTestingRun(
      [1, 2, 3].map((n) => ({
        requestId: `r${n}`,
        askedAt: n,
        questions: [{ id: question(n, `Step ${n}`), question: question(n, `Step ${n}`) }],
      })),
      [
        {
          id: "r1",
          status: "resolved",
          resolvedAt: 10,
          answers: { [question(1, "Step 1")]: "Pass" },
        },
        {
          id: "r2",
          status: "resolved",
          resolvedAt: 11,
          answers: { [question(2, "Step 2")]: "Label cut off" },
        },
        {
          id: "r3",
          status: "resolved",
          resolvedAt: 12,
          answers: { [question(3, "Step 3")]: "Pass" },
        },
      ],
    );
    await using screen = await render(frame({ testingRun: run }), { router: false });
    await screen.getByRole("tab", { name: "Testing" }).click();
    await expect.element(screen.getByText("Run 3f9a2c1e")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-smoke-step]")];
    expect(rows.map((row) => row.getAttribute("data-state"))).toEqual(["pass", "feedback", "pass"]);
    expect(rows[1]?.textContent).toContain("Label cut off");
    expect(screen.container.textContent).not.toContain("No testing run for this session yet.");
  });

  it("answers a question by digit only while Chat is shown", async () => {
    const onToggleOption = vi.fn(() => true);
    const onAdvance = vi.fn();
    const chat = (
      <ComposerPendingUserInputPanel
        pendingUserInputs={[
          {
            requestId: RuntimeRequestId.make("step-1"),
            createdAt: "2026-12-22T00:00:00.000Z",
            dismissible: false,
            responseCapability: "live",
            questions: [
              {
                id: "step",
                header: "Testing",
                question: "smoke-step 3f9a2c1e 1/1 Cart opens",
                options: [
                  { label: "Pass", description: "It works" },
                  { label: "Feedback", description: "It does not" },
                ],
                multiSelect: false,
              },
            ],
          },
        ]}
        cwd={undefined}
        threadRef={scopeThreadRef(session.environmentId, ThreadId.make("thread-1"))}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={0}
        onToggleOption={onToggleOption}
        onAdvance={onAdvance}
        onDismiss={vi.fn()}
      />
    );
    await using screen = await render(frame({ chat }));
    for (const name of ["Testing", "Interview"]) {
      await screen.getByRole("tab", { name }).click();
      await userEvent.keyboard("1");
      expect(onToggleOption, name).not.toHaveBeenCalled();
    }
    await screen.getByRole("tab", { name: "Chat" }).click();
    await userEvent.keyboard("1");
    expect(onToggleOption.mock.calls).toEqual([["step", "Pass"]]);
    await vi.waitFor(() => expect(onAdvance).toHaveBeenCalledOnce());
  });

  it("sends no dictation and takes no paste while Chat is hidden", async () => {
    const submit = vi.fn();
    const paste = vi.fn(() => true);
    function Listeners() {
      const composer = useRef<ChatComposerHandle | null>({
        isModelPickerOpen: () => false,
        pasteTextAtEnd: paste,
      } as never);
      useDictationSubmissionShortcut({ enabled: true, onKeyDown: submit });
      usePasteToFocusComposer(ThreadId.make("thread-1"), composer);
      return null;
    }
    const act = () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "hello");
      document.body.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    };
    await using screen = await render(frame({ chat: <Listeners /> }), { router: false });
    await screen.getByRole("tab", { name: "Testing" }).click();
    act();
    expect([submit.mock.calls.length, paste.mock.calls.length]).toEqual([0, 0]);
    await screen.getByRole("tab", { name: "Chat" }).click();
    act();
    expect([submit.mock.calls.length, paste.mock.calls.length]).toEqual([1, 1]);
  });

  it("keeps an outer background or hidden thread as it is", async () => {
    function State() {
      const background = use(BackgroundThreadContext);
      const hidden = use(HiddenThreadContext);
      return <p data-state="">{`${background} ${hidden}`}</p>;
    }
    const state = () => screen.container.querySelector("[data-state]")?.textContent;
    await using screen = await render(
      <BackgroundThreadContext value>{frame({ chat: <State /> })}</BackgroundThreadContext>,
      { router: false },
    );
    expect(state()).toBe("true false");
    await screen.getByRole("tab", { name: "Testing" }).click();
    expect(state()).toBe("true true");
  });

  it("offers Merge only from stage 9, and asks before merging", async () => {
    let calls = 0;
    const merge = () => {
      calls += 1;
      return Promise.resolve<MergeOutcome>({ ok: true, sha: "def456" });
    };
    {
      await using screen = await render(frame({ session: withPr, ticket: atStage(8), merge }), {
        router: false,
      });
      await expect.element(screen.getByRole("list", { name: "Shipping gates" })).toBeVisible();
      expect(screen.container.querySelector("[data-harness-shipping-bar] button")).toBeNull();
    }
    await using screen = await render(frame({ session: withPr, ticket: atStage(9), merge }), {
      router: false,
    });
    await screen.getByRole("button", { name: "Merge" }).click();
    await expect
      .element(page.getByText("Merging may deploy production on some projects.", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Merge PR #42?" })).toBeVisible();
    expect(calls).toBe(0);
    await page.getByRole("alertdialog").getByRole("button", { name: "Merge" }).click();
    await expect.element(screen.getByText("Merged", { exact: true }).last()).toBeVisible();
    expect(calls).toBe(1);
  });

  it.each([
    ["the folder's current branch", null, "chore/INVR-597-version-check"],
    ["its own worktree's recorded branch", "/wt/invr-596", "chore/INVR-596-harness-hello"],
  ])("shows %s", async (_name, worktreePath, expected) => {
    const environmentId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("project-1");
    const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
    const liveStatus = chatGitStatusAtom(
      vcsEnvironment.status({ environmentId, input: { cwd: "/code/invoyer" } }),
    );
    using registry = Object.assign(
      AtomRegistry.make({
        initialValues: [
          Atom.initialValue(environmentThreadShells.quietThreadShellAtom(threadRef), {
            title: "INVR-596 Harness hello",
            branch: "chore/INVR-596-harness-hello",
            pullRequests: [],
          } as never),
          Atom.initialValue(environmentThreadShells.threadWorkspaceAtom(threadRef), {
            projectId,
            worktreePath,
          }),
          Atom.initialValue(
            environmentProjects.projectAtom(scopeProjectRef(environmentId, projectId)),
            { workspaceRoot: "/code/invoyer" } as never,
          ),
          Atom.initialValue(liveStatus, {
            isRepo: true,
            refName: "chore/INVR-597-version-check",
            headSha: undefined,
            hasWorkingTreeChanges: false,
            pr: null,
          }),
        ],
      }),
      {
        [Symbol.dispose]() {
          registry.dispose();
        },
      },
    );
    function Branch() {
      return <p data-branch="">{useHarnessSession(threadRef)?.branch}</p>;
    }
    await using screen = await render(
      <RegistryContext value={registry}>
        <Branch />
      </RegistryContext>,
      { router: false },
    );
    expect(screen.container.querySelector("[data-branch]")?.textContent).toBe(expected);
  });
});
