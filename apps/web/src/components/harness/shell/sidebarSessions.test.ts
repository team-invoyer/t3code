import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId, ThreadId, type ThreadIssueLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";

import { todayThreads } from "../today/todayModel";
import { threadsWithRequests } from "../waiting/waitingSources";
import { ownerRequests, sidebarSessions } from "./sidebarSessions";

const ticketLink = (code: string) =>
  ({ tracker: "invoyer", key: code, displayKey: code }) as ThreadIssueLink;

/** `at` is the minute it was created; `parent` makes it a delegated sub-session. */
function shell(
  id: string,
  {
    code,
    at = 0,
    parent,
    lineage,
    provider = false,
    ...overrides
  }: Omit<Partial<EnvironmentThreadShell>, "lineage"> & {
    readonly code?: string;
    readonly at?: number;
    readonly parent?: string;
    readonly lineage?: Partial<EnvironmentThreadShell["lineage"]>;
    readonly provider?: boolean;
  } = {},
): EnvironmentThreadShell {
  const thread = makeThreadFixture({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-1"),
    title: id,
    lineage: {
      rootThreadId: ThreadId.make(parent ?? id),
      parentThreadId: parent === undefined ? null : ThreadId.make(parent),
      relationshipToParent: parent === undefined ? null : "subagent",
      ...lineage,
    },
  });
  return {
    ...thread,
    source: { ...thread.source, creationSource: provider ? "provider" : "mcp" },
    createdAt: new Date(Date.UTC(2026, 11, 22, 9, at)).toISOString(),
    issues: code === undefined ? [] : [ticketLink(code)],
    ...overrides,
  };
}

const running = {
  runtime: { status: "running", activeRunId: null },
} as unknown as Partial<EnvironmentThreadShell>;

const tree = (shells: ReadonlyArray<EnvironmentThreadShell>) =>
  sidebarSessions(shells).map((group) => [
    group.ticketCode,
    group.threadRef.threadId,
    group.children.map((child) => child.threadRef.threadId),
  ]);

describe("sidebarSessions", () => {
  it("nests delegated sub-sessions under their coordinator, newest coordinator first", () => {
    expect(
      tree([
        shell("coord-a", { code: "INVR-1", at: 1 }),
        shell("a-u2", { code: "INVR-1", at: 4, parent: "coord-a" }),
        shell("a-u1", { code: "INVR-1", at: 3, parent: "coord-a" }),
        shell("a-u1-helper", { code: "INVR-1", at: 5, parent: "a-u1" }),
        shell("coord-b", { code: "INVR-2", at: 2 }),
        shell("free", { at: 0 }),
      ]),
    ).toEqual([
      ["INVR-2", "coord-b", []],
      ["INVR-1", "coord-a", ["a-u1", "a-u2", "a-u1-helper"]],
      [null, "free", []],
    ]);
    expect(tree([])).toEqual([]);
  });

  it("leaves out Claude's own subagents, workflow steps, side chats and archived sessions", () => {
    const archivedAt = "2026-12-22T10:00:00.000Z";
    expect(
      tree([
        shell("coord", { code: "INVR-1" }),
        shell("native", { parent: "coord", provider: true }),
        shell("under-native", { parent: "native", at: 1 }),
        shell("step", { parent: "coord", lineage: { workflowStep: true } }),
        shell("side", {
          parent: "coord",
          lineage: { relationshipToParent: "fork", sideChat: true },
        }),
        shell("merged", { parent: "coord", archivedAt }),
        shell("shipped", { code: "INVR-2", archivedAt }),
      ]),
    ).toEqual([["INVR-1", "coord", ["under-native"]]]);
  });

  it("keeps one group when a coordinator moved to another account", () => {
    const shells = [
      shell("old", { code: "INVR-1", at: 1 }),
      shell("old-unit", { code: "INVR-1", at: 2, parent: "old" }),
      shell("new", { code: "INVR-1", at: 3 }),
      shell("new-unit", { code: "INVR-1", at: 4, parent: "new" }),
    ];
    expect(tree(shells)).toEqual([["INVR-1", "new", ["old", "old-unit", "new-unit"]]]);
    // The old one is archived, so its unit has no parent in the list any more.
    expect(tree(shells.slice(1))).toEqual([["INVR-1", "new", ["old-unit", "new-unit"]]]);
  });

  it("a fork never heads the ticket while its coordinator is open", () => {
    const fork = shell("fork", {
      code: "INVR-1",
      at: 9,
      parent: "coord",
      lineage: { relationshipToParent: "fork" },
    });
    expect(tree([shell("coord", { code: "INVR-1" }), fork])).toEqual([
      ["INVR-1", "coord", ["fork"]],
    ]);
    expect(tree([fork])).toEqual([["INVR-1", "fork", []]]);
  });

  it("without any open coordinator, only a sub-session still at work is listed", () => {
    expect(
      tree([
        shell("idle", { code: "INVR-1", parent: "gone" }),
        shell("busy", { code: "INVR-2", parent: "gone", ...running }),
      ]),
    ).toEqual([["INVR-2", "busy", []]]);
  });

  it("marks the sub-session that asks, not the coordinator that repeats it", () => {
    const [group] = sidebarSessions([
      shell("coord", { code: "INVR-1", pendingSubagentRequest: "approval", ...running }),
      shell("unit", { parent: "coord", hasPendingApprovals: true }),
    ]);
    expect(group).toMatchObject({
      waiting: false,
      state: "working",
      children: [{ waiting: true, state: "approval" }],
    });
  });

  it("marks the nearest listed session when the asking one is left out", () => {
    const [group] = sidebarSessions([
      shell("coord", { code: "INVR-1" }),
      shell("unit", { parent: "coord", pendingSubagentRequest: "user_input" }),
      shell("side", {
        parent: "unit",
        lineage: { relationshipToParent: "fork", sideChat: true },
        hasPendingUserInput: true,
      }),
    ]);
    expect(group).toMatchObject({
      waiting: false,
      children: [{ threadRef: { threadId: "unit" }, waiting: true, state: "input" }],
    });
  });

  it.each([
    ["INVR-1 Close the gaps", "Close the gaps"],
    ["INVR-1 — Close the gaps", "Close the gaps"],
    ["INVR-1: Close the gaps", "Close the gaps"],
    ["INVR-1", ""],
    ["INVR-12 Close the gaps", "INVR-12 Close the gaps"],
    ["INVR-1-3 Close the gaps", "INVR-1-3 Close the gaps"],
    ["Close INVR-1", "Close INVR-1"],
  ])("shows %j beside INVR-1 as %j", (title, shown) => {
    const [group] = sidebarSessions([shell("coord", { code: "INVR-1", title })]);
    expect(group?.title).toBe(shown);
  });

  it("keeps a sub-session named by the ticket code alone, as its row shows no code", () => {
    const [group] = sidebarSessions([
      shell("coord", { code: "INVR-1" }),
      shell("unit", { parent: "coord", title: "INVR-1", ...running }),
    ]);
    expect(group?.children.map((child) => child.title)).toEqual(["INVR-1"]);
  });
});

describe("ownerRequests", () => {
  const requests = (shells: ReadonlyArray<EnvironmentThreadShell>) =>
    Object.fromEntries(
      [...ownerRequests(shells)].map(([thread, request]) => [thread.id as string, request]),
    );

  it("counts a request once, at the session that asks", () => {
    const shells = [
      shell("coord", { pendingSubagentRequest: "approval" }),
      shell("unit", { parent: "coord", pendingSubagentRequest: "approval" }),
      shell("helper", { parent: "unit", hasPendingApprovals: true }),
    ];
    expect(requests(shells)).toEqual({ helper: "approval" });
    expect(threadsWithRequests(shells, shells[0]!.environmentId)).toEqual(["helper"]);
    expect(todayThreads(shells).waits.map((wait) => wait.threadId)).toEqual(["helper"]);
    // Two sessions asking are two requests, and the coordinator keeps its own question.
    expect(
      requests([
        shell("coord", { pendingSubagentRequest: "approval", hasPendingUserInput: true }),
        ...shells.slice(1),
        shell("other", { parent: "coord", hasPendingApprovals: true }),
      ]),
    ).toEqual({ coord: "input", helper: "approval", other: "approval" });
  });

  it("counts the parent when the asking child is not listed", () => {
    const coord = shell("coord", { pendingSubagentRequest: "approval" });
    expect(requests([coord])).toEqual({ coord: "approval" });
    const archivedAt = "2026-12-22T10:00:00.000Z";
    const child = shell("unit", { parent: "coord", hasPendingApprovals: true, archivedAt });
    expect(requests([coord, child])).toEqual({ coord: "approval" });
    // Another child's question does not stand in for the hidden approval.
    const asking = shell("asks", { parent: "coord", hasPendingUserInput: true });
    expect(requests([coord, asking])).toEqual({ coord: "approval", asks: "input" });
  });
});
