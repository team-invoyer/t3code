import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { DraftId } from "~/composerDraftStore";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  title: "Test PR",
  issuesSupported: false,
  isDraft: false,
  unresolvedThreadsBlockMerge: false,
  headSha: "shown-head",
  status: "success" as PullRequestCheck["status"],
  extraStatus: null as PullRequestCheck["status"] | null,
  mergeMethods: ["merge"] as Array<"merge" | "squash" | "rebase">,
  perform: vi.fn(),
  newThread: vi.fn(),
  prepareThread: vi.fn(),
  refresh: vi.fn(),
  checkoutError: null as Error | null,
  addToast: vi.fn(),
  updateToast: vi.fn(),
  projects: [] as unknown[],
  pullRequests: [] as unknown[],
}));

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => state.perform) as never,
}));

vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // Rows render a pull request only with a project, so this does not reach tests that pass none.
  useServerConfigs: (() =>
    new Map([
      [
        EnvironmentId.make("environment"),
        { environment: { capabilities: { pullRequests: true, issues: state.issuesSupported } } },
      ],
    ])) as never,
  useServerConfigEnvironmentIds: () => new Set([EnvironmentId.make("environment")]),
  useProjects: (() => state.projects) as never,
  useQuietThreadShell: ((ref: unknown) =>
    ref === null ? null : { branch: null, pullRequests: state.pullRequests }) as never,
}));
vi.mock(import("~/state/issues"), () => ({ useLinkedIssueDetail: () => null }));

const queryData = () => ({
  projectId: ProjectId.make("project"),
  workspaceRoot: "/workspace",
  url: "https://github.com/owner/repo/pull/1",
  number: 1,
  title: state.title,
  state: "open",
  isDraft: state.isDraft,
  unresolvedThreadsBlockMerge: state.unresolvedThreadsBlockMerge,
  headSha: state.headSha,
  mergeability: "mergeable",
  headBranch: "feature",
  baseBranch: "main",
  changedFiles: 1,
  additions: 1,
  deletions: 0,
  checks: [state.status, ...(state.extraStatus ? [state.extraStatus] : [])].map((status) => ({
    name: `CI-${status}`,
    status,
    description: null,
    url: null,
  })),
  capabilities: { actions: ["merge", "ready"], mergeMethods: state.mergeMethods },
  viewerPermissions: { actions: ["merge", "ready"] },
  mergeCapabilities: {
    merge: state.mergeMethods.includes("merge"),
    squash: state.mergeMethods.includes("squash"),
    rebase: state.mergeMethods.includes("rebase"),
  },
});
vi.mock(import("~/state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuerySelector: ((_atom: unknown, select: (result: unknown) => unknown) =>
    select(AsyncResult.success(queryData()))) as never,
  useEnvironmentQueryIsNewer: () => true,
  useEnvironmentQueryRefresh: () => ({ refresh: state.refresh, isPending: () => false }),
  useEnvironmentQuery: (() => ({
    data: {
      code: { additions: 1, deletions: 0 },
      tests: { additions: 0, deletions: 0 },
      mocks: { additions: 0, deletions: 0 },
      generated: { additions: 0, deletions: 0 },
      docs: { additions: 7, deletions: 3 },
    },
    isPending: false,
  })) as never,
}));

vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => state.newThread) as never,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    run: state.prepareThread,
    isAllowed: true,
    error: state.checkoutError,
  })) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.addToast,
      update: state.updateToast,
    } as never,
  };
});

import { act, render as renderUi } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { removeThreadDetailsExpanded } from "~/threadDetailsExpandedStore";
import { ThreadDetailsPrRow } from "./ThreadDetailsPrRow";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const repositoryProject = {
  id: ProjectId.make("repository"),
  environmentId: EnvironmentId.make("environment"),
  title: "repo",
  workspaceRoot: "/work/repo",
  defaultModelSelection: null,
  createdAt: "2026-11-18T00:00:00.000Z",
  updatedAt: "2026-11-18T00:00:00.000Z",
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/owner/repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
    provider: SourceControlProviderKind.make("github"),
    owner: "owner",
    name: "repo",
    displayName: "owner/repo",
  },
} satisfies EnvironmentProject;

const clickButton = async (scope: ParentNode, label: string) =>
  await act(async () => {
    [...scope.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === label)!
      .click();
  });

it("offers no merge, also when the pull request could be merged", async () => {
  await using screen = await setup();
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="Test PR"
        onOpen={vi.fn()}
      />,
    );
  });
  await expect.element(screen.getByText("Test PR").first()).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/merge/iu);
});

async function setup() {
  state.perform.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.checkoutError = null;
  state.newThread.mockReset().mockResolvedValue({
    draftId: DraftId.make("new-draft"),
    threadId: ThreadId.make("new-thread"),
  });
  state.prepareThread.mockReset();
  state.refresh.mockReset();
  state.addToast.mockReset().mockReturnValue("checkout-toast");
  state.updateToast.mockReset();

  state.issuesSupported = false;
  state.title = "Test PR";
  state.headSha = "shown-head";
  state.isDraft = false;
  state.unresolvedThreadsBlockMerge = false;
  state.status = "success";
  state.extraStatus = null;
  state.mergeMethods = ["merge"];
  state.projects = [];
  state.pullRequests = [];
  useComposerDraftStore.getState().clearComposerContent(threadRef);
  removeThreadDetailsExpanded(threadRef);
  return renderUi(null);
}

it("adds the failing checks to a given composer instead of opening a new thread", async () => {
  await using screen = await setup();
  state.status = "failure";
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="Test PR"
        onOpen={vi.fn()}
        composerTarget={threadRef}
      />,
    );
  });
  await clickButton(screen.container, "Fix");
  expect(state.newThread).not.toHaveBeenCalled();
  expect(state.prepareThread).not.toHaveBeenCalled();
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
    "https://github.com/owner/repo/pull/1",
  );
});

const rowBeside = (chat: { readonly repairs?: boolean; readonly saysOfChecks?: string }) => (
  <ThreadDetailsPrRow
    environmentId={EnvironmentId.make("environment")}
    pr={null}
    number={1}
    status={null}
    project={repositoryProject}
    label="Test PR"
    onOpen={vi.fn()}
    composerTarget={threadRef}
    chat={{ repairs: false, saysOfChecks: "", ...chat }}
  />
);

it("leaves failing checks to the chat where a test stands in place of its message box", async () => {
  await using screen = await setup();
  state.status = "failure";
  await act(() => screen.rerender(rowBeside({ repairs: true })));
  await expect.element(screen.getByText("1 failed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Fix" }).query()).toBeNull();
});

it("reads the checks again as soon as the chat says something new about them", async () => {
  await using screen = await setup();
  await act(() => screen.rerender(rowBeside({ saysOfChecks: "" })));
  await act(() => screen.rerender(rowBeside({ saysOfChecks: "" })));
  expect(state.refresh).not.toHaveBeenCalled();
  await act(() => screen.rerender(rowBeside({ saysOfChecks: "running" })));
  expect(state.refresh).toHaveBeenCalledTimes(1);
  await act(() => screen.rerender(rowBeside({ saysOfChecks: "" })));
  expect(state.refresh).toHaveBeenCalledTimes(2);
});

it("lays a right-to-left title out right to left in the row's card, so a long one keeps its opening words", async () => {
  await using screen = await setup();
  const title =
    "إصلاح عرض الفواتير في لوحة التحكم عند تغيير العملة وإعادة حساب الضرائب لكل الفواتير المفتوحة في الحساب";
  state.title = title;
  await act(async () => {
    await screen.rerender(
      <ThreadDetailsPrRow
        environmentId={EnvironmentId.make("environment")}
        pr={null}
        number={1}
        status={null}
        project={repositoryProject}
        label="#1"
        onOpen={vi.fn()}
      />,
    );
  });
  await userEvent.hover(screen.getByText(title));
  const label = page.getByText(title, { exact: true }).nth(1);
  await expect.element(label).toBeVisible();
  const element = label.element() as HTMLElement;
  const range = document.createRange();
  range.setStart(element.firstChild!, 0);
  range.setEnd(element.firstChild!, "إصلاح".length);
  const word = range.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  expect(word.left).toBeGreaterThanOrEqual(box.left - 0.5);
  expect(word.right).toBeLessThanOrEqual(box.right + 0.5);
});
