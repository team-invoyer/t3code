import type { PullRequestAction } from "@t3tools/contracts/pullRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  canPerformPullRequestAction,
  type PullRequestActionSubject,
} from "./pullRequestActions.ts";

const ACTIONS: ReadonlyArray<PullRequestAction> = [
  "merge",
  "ready",
  "draft",
  "close",
  "update-branch",
  "enable-auto-merge",
];

function subject(overrides: Partial<PullRequestActionSubject> = {}): PullRequestActionSubject {
  return {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    autoMergeEnabled: false,
    baseComparison: "behind",
    capabilities: { actions: ACTIONS, mergeMethods: ["squash"], updateMethods: ["merge"] },
    viewerPermissions: { actions: ACTIONS, updateMethods: ["merge"] },
    mergeCapabilities: { merge: false, squash: true, rebase: false },
    ...overrides,
  };
}

describe("canPerformPullRequestAction", () => {
  it("needs host support, viewer permission, and a state the action applies to", () => {
    expect(canPerformPullRequestAction(subject(), "draft")).toBe(true);
    expect(
      canPerformPullRequestAction(
        subject({ viewerPermissions: { actions: [], updateMethods: [] } }),
        "draft",
      ),
    ).toBe(false);
    expect(canPerformPullRequestAction(subject(), "ready")).toBe(false);
    expect(canPerformPullRequestAction(subject({ state: "merged" }), "close")).toBe(false);

    const conflicting = subject({ mergeability: "conflicting" });
    expect(canPerformPullRequestAction(conflicting, "update-branch")).toBe(false);
    expect(canPerformPullRequestAction(subject(), "update-branch")).toBe(true);
    expect(
      canPerformPullRequestAction(subject({ baseComparison: "up-to-date" }), "update-branch"),
    ).toBe(false);
  });

  it("offers no merge, however ready it is, and takes back one that waits on the host", () => {
    expect(canPerformPullRequestAction(subject(), "merge")).toBe(false);
    expect(canPerformPullRequestAction(subject(), "enable-auto-merge")).toBe(false);
    const actions = ["disable-auto-merge"] as const;
    expect(
      canPerformPullRequestAction(
        subject({
          autoMergeEnabled: true,
          capabilities: { ...subject().capabilities, actions },
          viewerPermissions: { actions },
        }),
        "disable-auto-merge",
      ),
    ).toBe(true);
  });
});
