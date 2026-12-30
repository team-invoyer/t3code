import { describe, expect, it } from "vite-plus/test";
import type { PullRequestActionSubject } from "@t3tools/client-runtime/pull-request-actions";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { pullRequestNextAction, pullRequestRowMenu } from "./pullRequestActions";

import type { PullRequestAction } from "@t3tools/contracts/pullRequest";

const ALL_PR_ACTIONS: readonly PullRequestAction[] = [
  "merge",
  "ready",
  "draft",
  "update-branch",
  "enable-auto-merge",
  "disable-auto-merge",
  "approve-workflows",
  "close",
  "reopen",
  "revert",
  "delete-branch",
];

type Detail = PullRequestActionSubject;

function detail(overrides: Partial<Detail> = {}): Detail {
  return {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    autoMergeEnabled: false,
    capabilities: {
      actions: ALL_PR_ACTIONS,
      mergeMethods: ["merge", "squash", "rebase"],
      updateMethods: ["merge", "rebase"],
    },
    viewerPermissions: { actions: ALL_PR_ACTIONS, updateMethods: ["merge"] },
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    ...overrides,
  };
}

describe("mobile pull request actions", () => {
  it.each([
    ["nothing for one that could be merged", {}, null],
    ["nothing for one that waits for auto-merge", { autoMergeEnabled: true }, null],
    ["ready for a draft", { isDraft: true }, "ready"],
    ["reopen for a closed one", { state: "closed" as const }, "reopen"],
  ])("offers %s", (_, overrides, action) => {
    expect(pullRequestNextAction(detail(overrides))).toBe(action);
  });

  it.each([{ isDraft: true }, { state: "closed" as const }])(
    "offers nothing that the server leaves to the ticket's chat, for %o",
    (overrides) => {
      const viewerPermissions = { actions: ["disable-auto-merge" as const], updateMethods: [] };
      expect(pullRequestNextAction(detail({ ...overrides, viewerPermissions }))).toBeNull();
    },
  );

  it("opens and shares from a row, and changes nothing", () => {
    const menu = pullRequestRowMenu({ provider: SourceControlProviderKind.make("github") });
    expect(menu.map((action) => action.title)).toEqual([
      "Open pull request",
      "Share…",
      "Copy link",
      "Open on GitHub",
    ]);
  });
});
