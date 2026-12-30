import type { VcsStatusResult } from "@t3tools/contracts/git";
import { describe, expect, it } from "vite-plus/test";
import { buildMenuItems, resolveQuickAction } from "./gitActions.ts";

function status(overrides: Partial<VcsStatusResult> = {}): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature/test",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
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

describe("git actions", () => {
  it("offer a commit, a pull and the pull request, and never a push", () => {
    expect(everyStatus).toHaveLength(64);
    const actions = everyStatus.map((each) => resolveQuickAction(each, false));
    expect(new Set(actions.map(({ action, kind }) => action ?? kind))).toEqual(
      new Set(["commit", "run_pull", "open_pr", "show_hint"]),
    );
    const items = everyStatus.flatMap((each) => buildMenuItems(each, false));
    expect(new Set(items.map(({ label }) => label))).toEqual(new Set(["Commit", "View PR"]));
  });

  it("commit what changed, with and without a remote", () => {
    const changed = status({ hasWorkingTreeChanges: true });
    const commit = { kind: "run_action", action: "commit", disabled: false };
    expect(resolveQuickAction(changed, false)).toMatchObject(commit);
    expect(resolveQuickAction({ ...changed, hasPrimaryRemote: false }, false)).toMatchObject(
      commit,
    );
    expect(resolveQuickAction(status({ aheadCount: 1 }), false)).toMatchObject({
      kind: "show_hint",
      disabled: true,
      hint: "Worktree is clean. Make changes before committing.",
    });
  });
});
