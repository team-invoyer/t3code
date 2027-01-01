import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { chatShell, chatStep, chatStepMap } from "./fixtures.ts";
import {
  groupBySeverity,
  isSession,
  openSessions,
  sidebarSessions,
  ticketStepsOn,
  todaySessions,
} from "./ticketGroups.ts";

const NO_STEPS = chatStepMap([]);
const HERE = new Set([EnvironmentId.make("env-a")]);

it("lists tickets from the most to the least urgent, and those without a word on it last", () => {
  const order = (...labels: ReadonlyArray<string | null>) =>
    groupBySeverity(labels.map((severityLabel) => ({ severityLabel }) as TicketSummary)).map(
      ({ label }) => label,
    );
  expect(order("Low", null, "Normal", "High")).toEqual(["High", "Normal", "Low", null]);
  expect(order("Sev E", "Sev 3", "Sev 1")).toEqual(["Sev 1", "Sev 3", "Sev E"]);
});

const LIVE = `${LIVE_STEP_THREAD}1`;
const STAGE = { kind: "stage", stage: 8, stageLabel: null, failed: false, note: null } as const;
const WORKING = { kind: "working", plan: null } as const;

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
  const thread = chatShell(id, {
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
    createdAt: `2026-12-22T09:${String(at).padStart(2, "0")}:00.000Z`,
    issues: code === undefined ? [] : [ticketLink(code)],
    ...overrides,
  };
}

const running = {
  runtime: { status: "running", activeRunId: null },
} as unknown as Partial<EnvironmentThreadShell>;

const tree = (shells: ReadonlyArray<EnvironmentThreadShell>) =>
  sidebarSessions(shells, NO_STEPS, HERE).map((group) => [
    group.ticketCode,
    group.threadRef.threadId,
    group.children.map((child) => child.threadRef.threadId),
  ]);

describe("sidebarSessions", () => {
  it("nests delegated sub-sessions under their coordinator, newest coordinator first", () => {
    expect(
      tree([
        shell("coord-a", { code: "JKLM-1", at: 1 }),
        shell("a-u2", { code: "JKLM-1", at: 4, parent: "coord-a" }),
        shell("a-u1", { code: "JKLM-1", at: 3, parent: "coord-a" }),
        shell("a-u1-helper", { code: "JKLM-1", at: 5, parent: "a-u1" }),
        shell("coord-b", { code: "JKLM-2", at: 2 }),
        shell("free", { at: 0 }),
      ]),
    ).toEqual([
      ["JKLM-2", "coord-b", []],
      ["JKLM-1", "coord-a", ["a-u1", "a-u2", "a-u1-helper"]],
      [null, "free", []],
    ]);
    expect(tree([])).toEqual([]);
  });

  it("leaves out Claude's own subagents, workflow steps, side chats and archived sessions", () => {
    const archivedAt = "2026-12-22T10:00:00.000Z";
    expect(
      tree([
        shell("coord", { code: "JKLM-1" }),
        shell("native", { parent: "coord", provider: true }),
        shell("under-native", { parent: "native", at: 1 }),
        shell("step", { parent: "coord", lineage: { workflowStep: true } }),
        shell("side", {
          parent: "coord",
          lineage: { relationshipToParent: "fork", sideChat: true },
        }),
        shell("merged", { parent: "coord", archivedAt }),
        shell("shipped", { code: "JKLM-2", archivedAt }),
      ]),
    ).toEqual([["JKLM-1", "coord", ["under-native"]]]);
  });

  it("keeps one group when a coordinator moved to another account", () => {
    const shells = [
      shell("old", { code: "JKLM-1", at: 1 }),
      shell("old-unit", { code: "JKLM-1", at: 2, parent: "old" }),
      shell("new", { code: "JKLM-1", at: 3 }),
      shell("new-unit", { code: "JKLM-1", at: 4, parent: "new" }),
    ];
    expect(tree(shells)).toEqual([["JKLM-1", "new", ["old", "old-unit", "new-unit"]]]);
    // The old one is archived, so its unit has no parent in the list any more.
    expect(tree(shells.slice(1))).toEqual([["JKLM-1", "new", ["old-unit", "new-unit"]]]);
  });

  it("a fork never heads the ticket while its coordinator is open", () => {
    const fork = shell("fork", {
      code: "JKLM-1",
      at: 9,
      parent: "coord",
      lineage: { relationshipToParent: "fork" },
    });
    expect(tree([shell("coord", { code: "JKLM-1" }), fork])).toEqual([
      ["JKLM-1", "coord", ["fork"]],
    ]);
    expect(tree([fork])).toEqual([["JKLM-1", "fork", []]]);
  });

  it("a live step's chat stands under its ticket's, also a fork of it, and never heads it", () => {
    const lineage = { rootThreadId: ThreadId.make(LIVE) };
    const own = shell("own", { code: "JKLM-1", at: 1 });
    const live = shell(LIVE, { code: "JKLM-1", at: 5, title: "Live step of JKLM-1" });
    const fork = shell("fork", {
      code: "JKLM-1",
      at: 6,
      lineage: { ...lineage, parentThreadId: ThreadId.make(LIVE), relationshipToParent: "fork" },
    });
    expect(tree([live, own, fork])).toEqual([["JKLM-1", "own", [LIVE, "fork"]]]);
    // It started a session: that one heads the ticket no more than itself.
    expect(tree([shell("under", { code: "JKLM-1", at: 7, lineage }), own])).toEqual([
      ["JKLM-1", "own", ["under"]],
    ]);
    // Without the ticket's own chat it has a row in its own name while it works, then none.
    const [alone] = sidebarSessions([{ ...live, ...running }], NO_STEPS, HERE);
    expect([alone?.ticketCode, alone?.title]).toEqual([null, "Live step of JKLM-1"]);
    expect(tree([live])).toEqual([]);
    const unit = shell("unit", { code: "JKLM-1", at: 2, parent: "archived", ...running });
    expect(tree([{ ...live, ...running }, unit])).toEqual([["JKLM-1", "unit", [LIVE]]]);
    expect(isSession(live)).toBe(true);
  });

  it("without any open coordinator, only a sub-session still at work is listed", () => {
    expect(
      tree([
        shell("idle", { code: "JKLM-1", parent: "gone" }),
        shell("busy", { code: "JKLM-2", parent: "gone", ...running }),
      ]),
    ).toEqual([["JKLM-2", "busy", []]]);
  });

  it("puts what waits on the owner first, longest wait at the top, then the newest", () => {
    const at = (minute: number) => ({ since: `2026-12-22T09:0${minute}:00.000Z` });
    const shells = [
      shell("quiet", { at: 1 }),
      shell("waits", { code: "JKLM-1", at: 2 }),
      shell("waits-longer", { code: "JKLM-2", at: 3 }),
      shell("coord", { code: "JKLM-3", at: 4, ...running }),
      shell("unit", { parent: "coord", at: 5 }),
      shell("aside", { code: "JKLM-4", at: 6 }),
      shell("newest", { at: 7 }),
    ];
    const groups = sidebarSessions(
      shells,
      chatStepMap([
        chatStep("waits", STAGE, at(5)),
        chatStep("waits-longer", STAGE, at(1)),
        chatStep("coord", WORKING, at(0)),
        // The sub-session's own approval moves its group up, and marks only itself.
        chatStep(
          "unit",
          { kind: "request", request: "command", questions: 1, signoff: null },
          at(3),
        ),
        chatStep("aside", STAGE, { ...at(0), asideUntil: "2026-12-23T08:00:00.000Z" }),
      ]),
      HERE,
    );
    expect(groups.map((group) => [group.threadRef.threadId, group.waiting])).toEqual([
      ["waits-longer", true],
      ["coord", false],
      ["waits", true],
      ["newest", false],
      ["aside", false],
      ["quiet", false],
    ]);
    expect(groups[1]?.children).toMatchObject([{ waiting: true }]);
  });

  it("puts a live version that is broken before every other wait, and who asks first in a group", () => {
    const at = (minute: number) => ({ since: `2026-12-22T09:0${minute}:00.000Z` });
    const groups = sidebarSessions(
      [
        shell("waits", { code: "JKLM-1", at: 1 }),
        shell("done", { parent: "waits", at: 2 }),
        shell("asks", { parent: "waits", at: 3 }),
        shell("broken", { code: "JKLM-2", at: 4 }),
      ],
      chatStepMap([
        chatStep("waits", STAGE, at(1)),
        chatStep(
          "asks",
          { kind: "request", request: "command", questions: 1, signoff: null },
          at(2),
        ),
        chatStep("broken", { ...STAGE, stage: 11, test: "liveBad" }, at(8)),
      ]),
      HERE,
    );
    expect(groups.map((group) => group.threadRef.threadId)).toEqual(["broken", "waits"]);
    expect(groups[1]!.children.map((child) => child.threadRef.threadId)).toEqual(["asks", "done"]);
  });

  it.each([
    ["JKLM-1 Close the gaps", "Close the gaps"],
    ["JKLM-1 — Close the gaps", "Close the gaps"],
    ["JKLM-1: Close the gaps", "Close the gaps"],
    ["JKLM-1", ""],
    ["JKLM-12 Close the gaps", "JKLM-12 Close the gaps"],
    ["JKLM-1-3 Close the gaps", "JKLM-1-3 Close the gaps"],
    ["Close JKLM-1", "Close JKLM-1"],
  ])("shows %j beside JKLM-1 as %j", (title, shown) => {
    const [group] = sidebarSessions([shell("coord", { code: "JKLM-1", title })], NO_STEPS, HERE);
    expect(group?.title).toBe(shown);
  });

  it("keeps a sub-session named by the ticket code alone, as its row shows no code", () => {
    const [group] = sidebarSessions(
      [
        shell("coord", { code: "JKLM-1" }),
        shell("unit", { parent: "coord", title: "JKLM-1", ...running }),
      ],
      NO_STEPS,
      HERE,
    );
    expect(group?.children.map((child) => child.title)).toEqual(["JKLM-1"]);
  });
});

it("never lets another's chat head the owner's ticket, or stand among the ones at work", () => {
  const theirs = shell("theirs", {
    code: "JKLM-1",
    at: 9,
    environmentId: EnvironmentId.make("env-b"),
    ...running,
  });
  const mine = shell("mine", { code: "JKLM-1", at: 1, ...running });
  expect(tree([mine, theirs])).toEqual([["JKLM-1", "mine", []]]);
  expect(todaySessions([mine, theirs], NO_STEPS, HERE).map(({ threadId }) => threadId)).toEqual([
    "mine",
  ]);
});

it("a ticket that is verified live leaves the open sessions, unless something of it goes on", () => {
  const shells = [
    shell("live", { code: "JKLM-1" }),
    shell("live-unit", { code: "JKLM-1", parent: "live" }),
    shell("open", { code: "JKLM-2" }),
  ];
  const open = (rows: typeof shells, ...extra: ReadonlyArray<ReturnType<typeof chatStep>>) =>
    openSessions(
      sidebarSessions(rows, chatStepMap([chatStep("live", { kind: "done" }), ...extra]), HERE),
    )
      .map(({ ticketCode }) => ticketCode)
      .toSorted();
  expect(open(shells)).toEqual(["JKLM-2"]);
  expect(open(shells, chatStep("live-unit", WORKING))).toEqual(["JKLM-1", "JKLM-2"]);
  const broken = chatStep("live", { kind: "done", liveBroken: { why: null } });
  expect(open(shells, broken)).toEqual(["JKLM-1", "JKLM-2"]);
});

it("a chat whose command goes on is at work, though its thread stands still", () => {
  const steps = chatStepMap([chatStep("waits", { ...WORKING, background: "Run the tests" })]);
  const shells = [shell("waits"), shell("rests")];
  expect(todaySessions(shells, steps, HERE).map(({ threadId }) => threadId)).toEqual(["waits"]);
  expect(sidebarSessions(shells, steps, HERE).map(({ state }) => state)).toEqual([
    "working",
    "ready",
  ]);
});

it("takes a ticket's next step from the computers that count alone, and from one chat's own", () => {
  const [a, b] = [EnvironmentId.make("env-a"), EnvironmentId.make("env-b")];
  const shells = [
    shell("mine", { code: "JKLM-1", at: 1 }),
    shell("mine-unit", { code: "JKLM-1", at: 2, parent: "mine" }),
    shell("theirs", { code: "JKLM-1", at: 3, environmentId: b }),
    shell("only-theirs", { code: "JKLM-2", at: 3, environmentId: b }),
  ];
  const steps = new Map([
    ...chatStepMap([chatStep("mine", WORKING), chatStep("mine-unit", STAGE)]),
    ...chatStepMap([chatStep("theirs", WORKING), chatStep("only-theirs", STAGE)], "env-b"),
  ]);
  const on = (...computers: ReadonlyArray<EnvironmentId>) =>
    [...ticketStepsOn(new Set(computers), shells, steps)].map(([code, { threadId }]) => [
      code,
      threadId,
    ]);
  expect(on(a)).toEqual([["JKLM-1", "mine-unit"]]);
  expect(on(b).toSorted()).toEqual([
    ["JKLM-1", "theirs"],
    ["JKLM-2", "only-theirs"],
  ]);
  // The page opens the newest chat, so a part on the other computer doesn't speak for it.
  expect(new Map(on(a, b) as Array<[string, string]>).get("JKLM-1")).toBe("theirs");
  expect(on()).toEqual([]);
});
