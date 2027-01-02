import { assert, it } from "@effect/vitest";
import type { HarnessTestState } from "@t3tools/contracts/harnessTests";
import * as DateTime from "effect/DateTime";

import { newestChange, shownStage, type TestedChange } from "./shownStage.ts";

const link = (number: number, state: "open" | "merged") => ({
  host: "github.com",
  repository: "team/app",
  number,
  source: "created",
  snapshot: { state, headBranch: `fix/${number}`, baseBranch: "main" },
});
const chat = (code: string, ...pullRequests: ReadonlyArray<ReturnType<typeof link>>) =>
  ({
    lineage: { rootThreadId: "a", parentThreadId: null, relationshipToParent: null },
    issues: [{ tracker: "invoyer", host: "invoyer.cloud", scope: "today", key: code }],
    createdAt: DateTime.makeUnsafe(0),
    pullRequests,
  }) as unknown as Parameters<typeof newestChange>[1][number];

const tested = (
  state: HarnessTestState | null,
  over: Partial<TestedChange> = {},
): TestedChange => ({
  state,
  number: 2,
  onlyMerged: false,
  ...over,
});
const OPEN = [link(1, "merged"), link(2, "open")];
const MERGED = [link(1, "merged"), link(2, "merged")];

it.each([
  ["tested anew", 12, tested("testing"), OPEN, 8],
  ["with a fault being repaired", 12, tested("fixing"), OPEN, 8],
  ["waiting for the owner's check", 12, tested("ready"), OPEN, 8],
  ["not right", 11, tested("notRight"), OPEN, 8],
  ["accepted", 12, tested("accepted"), OPEN, 9],
  ["with a new pull request and no test", 12, null, OPEN, 8],
  ["with a new pull request beside an older test", 12, tested("live", { number: 1 }), OPEN, 8],
  ["merged, its commands wait", 11, tested("liveOwed", { onlyMerged: true }), MERGED, 10],
  // What the chat wrote last in Invoyer stands.
  ["merged and shipped", 11, tested("accepted"), MERGED, 11],
  ["merged while its test still says that it waits", 12, tested("ready"), MERGED, 12],
  ["live", 12, tested("live"), MERGED, 12],
  ["live with a broken check", 11, tested("liveBad"), MERGED, 11],
  ["without anything newer", 12, null, MERGED, 12],
  ["accepted in a project without pull requests", 11, tested("accepted", { number: null }), [], 11],
  ["not live yet", 8, tested("accepted"), OPEN, 8],
  ["blocked", 13, tested("testing"), OPEN, 13],
] as const)("a ticket that is %s, at stage %i in Invoyer", (_, stage, test, links, shown) => {
  const change = newestChange(
    "JKLM-1",
    [chat("JKLM-1", ...links), chat("JKLM-2", link(9, "open"))],
    test,
  );
  const standing = { stage, stageLabel: "Invoyer's own", title: "Bead filter" };
  const now = shownStage(standing, change);
  assert.strictEqual(now.stage, shown);
  assert.strictEqual(now.title, "Bead filter");
  const labels = { 8: "In testing", 9: "Accepted", 10: "Ready for shipping" };
  assert.strictEqual(
    now.stageLabel,
    shown === stage ? "Invoyer's own" : labels[shown as keyof typeof labels],
  );
});
