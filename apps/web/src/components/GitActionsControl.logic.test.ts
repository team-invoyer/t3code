import type { VcsStatusResult } from "@t3tools/contracts/git";
import { resolveAutoFeatureBranchName } from "@t3tools/shared/git";
import { assert, describe, it } from "vite-plus/test";
import {
  buildMenuItems,
  requiresDefaultBranchConfirmation,
  resolveChangesTotals,
  resolveLiveThreadBranchUpdate,
  resolveQuickAction,
} from "./GitActionsControl.logic";

function status(overrides: Partial<VcsStatusResult> = {}): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature/test",
    hasWorkingTreeChanges: false,
    workingTree: {
      files: [],
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  };
}

const PR = {
  number: 13,
  title: "Open PR",
  url: "https://example.com/pr/13",
  baseRef: "main",
  headRef: "feature/test",
  state: "open",
} as const;

/** Every mix of what decides an action; a push belongs to the ticket's chat, after its test. */
const everyStatus = [false, true].flatMap((hasWorkingTreeChanges) =>
  [false, true].flatMap((isDefaultRef) =>
    [false, true].flatMap((hasUpstream) =>
      [0, 2].flatMap((aheadCount) =>
        [0, 2].flatMap((behindCount) =>
          [null, PR].map((pr) =>
            status({
              hasWorkingTreeChanges,
              isDefaultRef,
              hasUpstream,
              aheadCount,
              aheadOfDefaultCount: aheadCount,
              behindCount,
              pr,
            }),
          ),
        ),
      ),
    ),
  ),
);

describe("what the Git control offers", () => {
  it("is a commit and a pull, and never a push or a pull request", () => {
    assert.lengthOf(everyStatus, 64);
    const actions = everyStatus.map((each) => resolveQuickAction(each, false));
    assert.sameMembers(
      [...new Set(actions.map((quick) => quick.action ?? quick.kind))],
      ["commit", "run_pull", "show_hint"],
    );
    const items = everyStatus.flatMap((each) => buildMenuItems(each, false));
    assert.deepEqual([...new Set(items.map(({ id }) => id))], ["commit"]);
  });

  it("is a commit of what changed, also behind the remote or without one", () => {
    const changed = status({ hasWorkingTreeChanges: true });
    const commit = { label: "Commit", disabled: false, kind: "run_action", action: "commit" };
    assert.deepEqual(resolveQuickAction(changed, false), commit as never);
    assert.deepEqual(resolveQuickAction({ ...changed, behindCount: 2 }, false), commit as never);
    assert.deepEqual(
      resolveQuickAction({ ...changed, hasPrimaryRemote: false }, false),
      commit as never,
    );
    assert.deepInclude(resolveQuickAction(status({ aheadCount: 1 }), false), {
      disabled: true,
      hint: "Worktree is clean. Make changes before committing.",
    });
  });

  it("publishes nothing, also of a folder without a remote", () => {
    const actions = everyStatus.map((each) =>
      resolveQuickAction({ ...each, hasPrimaryRemote: false }, false),
    );
    assert.sameMembers(
      [...new Set(actions.map((quick) => quick.action ?? quick.kind))],
      ["commit", "run_pull", "show_hint"],
    );
  });
});

describe("requiresDefaultBranchConfirmation", () => {
  it("requires confirmation for push actions on default ref", () => {
    assert.isFalse(requiresDefaultBranchConfirmation("commit", true));
    assert.isTrue(requiresDefaultBranchConfirmation("push", true));
    assert.isTrue(requiresDefaultBranchConfirmation("create_pr", true));
    assert.isTrue(requiresDefaultBranchConfirmation("commit_push", true));
    assert.isTrue(requiresDefaultBranchConfirmation("commit_push_pr", true));
    assert.isFalse(requiresDefaultBranchConfirmation("commit_push", false));
    assert.isFalse(requiresDefaultBranchConfirmation("push", false));
  });
});

describe("resolveLiveThreadBranchUpdate", () => {
  it("returns a branch update when live git status differs from stored thread metadata", () => {
    const update = resolveLiveThreadBranchUpdate({
      threadBranch: "feature/old-ref",
      gitStatus: status({ refName: "effect-atom" }),
    });

    assert.deepEqual(update, {
      branch: "effect-atom",
    });
  });
});

describe("resolveAutoFeatureBranchName", () => {
  it("increments suffix when the preferred ref name already exists", () => {
    const ref = resolveAutoFeatureBranchName(
      ["main", "feature/fix-toast-copy", "feature/fix-toast-copy-2"],
      "fix toast copy",
    );
    assert.equal(ref, "feature/fix-toast-copy-3");
  });
});

describe("resolveChangesTotals", () => {
  it("omits the file breakdown when workingTree.files are omitted and no branch preview is cached", () => {
    assert.deepEqual(
      resolveChangesTotals(
        status({
          workingTree: {
            files: [],
            filesOmitted: true,
            fileCount: 3,
            insertions: 7,
            deletions: 2,
          },
        }),
      ),
      { insertions: 7, deletions: 2, baseRef: null, breakdown: null },
    );
  });
});
