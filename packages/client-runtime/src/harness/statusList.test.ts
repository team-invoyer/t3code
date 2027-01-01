import { describe, expect, it } from "@effect/vitest";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type HarnessChatStep,
  type HarnessNextStep,
  LIVE_STEP_THREAD,
} from "@t3tools/contracts/harnessSessions";
import {
  HARNESS_UNIT_WS_METHODS,
  type HarnessTicketUnits,
  type HarnessUnitRow,
} from "@t3tools/contracts/harnessUnits";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";

import { AVAILABLE_CONNECTION_STATE } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { chatShell, chatStep, chatStepMap, subSession } from "./fixtures.ts";
import type { ChatSteps } from "./nextSteps.ts";
import {
  askingUnits,
  createStatusAtoms,
  rowCopy,
  shownRows,
  type StatusRow,
  type StatusSources,
  statesCopy,
  statesSentence,
  ticketLine,
  ticketStatuses,
} from "./statusList.ts";

const MAC_A = EnvironmentId.make("env-a");
const NOW = Date.parse("2026-12-22T09:30:00.000Z");
const at = (minute: number) => `2026-12-22T09:${String(minute).padStart(2, "0")}:00.000Z`;
const WORKING = { kind: "working", plan: null } as const;
const NONE = { kind: "none", recap: null, reportsTo: "ABC-071" } as const;
const STAGE = { kind: "stage", stage: 6, stageLabel: null, failed: false, note: null } as const;
const working = (name: string): HarnessNextStep => ({
  kind: "working",
  plan: { step: 4, of: 6, name },
});
const request = (rest: object = {}): HarnessNextStep =>
  ({ kind: "request", request: "questions", questions: 1, signoff: null, ...rest }) as never;

const issues = (code: string) => [
  { tracker: "invoyer", key: code, displayKey: code } as ThreadIssueLink,
];
const chat = (id: string, code?: string, overrides: Partial<EnvironmentThreadShell> = {}) =>
  chatShell(id, {
    title: code === undefined ? id : `${code} Seller import`,
    issues: code === undefined ? [] : issues(code),
    ...overrides,
  });
const ended = (status: string, message?: string): Partial<EnvironmentThreadShell> => ({
  latestRun: { runId: RunId.make("run"), status } as never,
  source: {
    creationSource: "mcp",
    latestVisibleMessage: message === undefined ? null : { role: "assistant", text: message },
  } as never,
});
const unit = (id: string, rest: Partial<HarnessUnitRow> = {}): HarnessUnitRow => ({
  id: `unit:${id}`,
  title: id,
  branch: null,
  column: "done",
  note: "",
  parked: [],
  threadId: id,
  end: "completed",
  report: null,
  past: false,
  ...rest,
});
const in_ = (home: string, rest: Partial<Omit<HarnessChatStep, "threadId" | "step">> = {}) => ({
  asksIn: home,
  ...rest,
});

const read = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  steps: ReadonlyArray<HarnessChatStep>,
  {
    units = [],
    lost = [],
  }: {
    readonly units?: ReadonlyArray<HarnessUnitRow>;
    readonly lost?: ReadonlyArray<EnvironmentId>;
  } = {},
) =>
  ticketStatuses({
    shells,
    steps: chatStepMap(steps),
    unitsOf: (_environmentId, code) => (code === "ABC-071" ? units : []),
    lost: new Set(lost),
  });
/** The rows of the ticket's chat `coord`, worded. */
const rows = (
  subs: ReadonlyArray<EnvironmentThreadShell>,
  steps: ReadonlyArray<HarnessChatStep>,
  options?: Parameters<typeof read>[2],
) => {
  const all = read(
    [chat("coord", "ABC-071"), ...subs],
    [chatStep("coord", STAGE, { stage: 6 }), ...steps],
    options,
  );
  return all.find((list) => list.chat.threadId === "coord")!.rows;
};
const words = (row: StatusRow) => {
  const copy = rowCopy(row, NOW, mSource);
  return [copy.name, copy.now, copy.tasks, copy.state].join(" | ");
};

describe("what a row says", () => {
  it("names the sub-session, its current step, the finished ones and how long it has worked", () => {
    const [row] = rows(
      [subSession("a", "coord", { title: "ABC-071 · Import" })],
      [
        chatStep(
          "a",
          working("Testing prices with a comma"),
          in_("coord", { since: at(12), tasks: { done: 3, of: 6 } }),
        ),
      ],
    );
    expect(words(row!)).toBe("Import | Testing prices with a comma | 3 of 6 | Working, 18 min");
    expect(rowCopy(row!, NOW, mSource).spoken).toBe(
      "Import, Testing prices with a comma, 3 of 6, Working, 18 min",
    );
  });

  it("without a task list says that it works, and why it waits by itself", () => {
    const [a, b] = rows(
      [subSession("a", "coord"), subSession("b", "coord", { createdAt: at(1) })],
      [
        chatStep("a", WORKING, in_("coord", { since: at(30) })),
        chatStep("b", { kind: "held", reason: "limit" }, in_("coord", { since: at(5) })),
      ],
    );
    expect(words(a!)).toBe("a |  |  | Working");
    expect(words(b!)).toBe("b | Waiting for an account with room |  | Working, 25 min");
  });

  it("long work counts in hours", () => {
    const [row] = rows(
      [subSession("a", "coord")],
      [chatStep("a", WORKING, in_("coord", { since: "2026-12-22T07:20:00.000Z" }))],
    );
    expect(rowCopy(row!, NOW, mSource).state).toBe("Working, 2 h 10 min");
  });

  it("every one that asks says what it asks", () => {
    const from = { from: { threadId: "a", title: "a" } };
    const list = rows(
      [
        subSession("a", "coord"),
        subSession("b", "coord", { createdAt: at(1) }),
        subSession("c", "coord", { createdAt: at(2) }),
        // An older server lets the sub-session ask itself.
        subSession("d", "coord", { createdAt: at(3) }),
      ],
      [
        chatStep(
          "a",
          working("Reading files"),
          in_("coord", {
            asks: { step: request(from), text: "May I add a package that reads Excel files?" },
          }),
        ),
        chatStep(
          "b",
          WORKING,
          in_("coord", { asks: { step: request({ request: "command" }), text: null } }),
        ),
        chatStep(
          "c",
          NONE,
          in_("coord", { asks: { step: { kind: "stuck", reason: "Press Stop." }, text: null } }),
        ),
        chatStep("d", request({ questions: 2 })),
      ],
    );
    expect(list.map(words)).toEqual([
      "a | May I add a package that reads Excel files? |  | Needs you",
      "b | Allow a command |  | Needs you",
      "c | Press Stop. |  | Needs you",
      "d | Answer 2 questions |  | Needs you",
    ]);
  });

  it("the unit it is of asks the same, also before the board knows its chat", () => {
    const asks = { asks: { step: request({ request: "command" }), text: null } };
    const units = [
      unit("known", { title: "Import", threadId: "b" }),
      unit("first", { title: "Export", threadId: null }),
      unit("busy", { title: "Search", threadId: null }),
    ];
    const asking = (coordinatorThreadId: string) =>
      askingUnits({ coordinatorThreadId, units }, MAC_A, {
        shells: [
          subSession("a", "coord", { title: "Export" }),
          // Its ticket's chat is another one since it began.
          subSession("b", "older", { title: "Renamed" }),
          subSession("c", "coord", { title: "Search" }),
        ],
        steps: chatStepMap([
          chatStep("a", WORKING, in_("coord", asks)),
          chatStep("b", WORKING, in_("coord", asks)),
          chatStep("c", WORKING, in_("coord")),
        ]),
      });
    expect([...asking("coord").keys()].sort()).toEqual(["unit:first", "unit:known"]);
    expect(asking("coord").get("unit:first")).toEqual(asks.asks.step);
    // Another ticket's unit can have the same title.
    expect([...asking("else").keys()]).toEqual(["unit:known"]);
  });

  describe("another one of the same name", () => {
    const named = (id: string, minute: number, rest: Partial<EnvironmentThreadShell>) =>
      subSession(id, "coord", { title: "Part one", createdAt: at(minute), ...rest });
    const old = (status: string) => named("old", 1, ended(status, "It is built."));
    const busy = { latestRun: { runId: RunId.make("run"), status: "running" } as never };
    /** Asked for anew, the board's entry no longer knows the older chat. */
    const anew = (rest: Partial<HarnessUnitRow> = {}) =>
      unit("anew", {
        title: "Part one",
        column: "working",
        note: "working",
        threadId: null,
        end: null,
        ...rest,
      });
    const states = (list: ReadonlyArray<StatusRow>) =>
      Object.fromEntries(list.map((row) => [row.threadRef.threadId, row.state]));

    it("leaves the older one as its own run ended", () => {
      const both = (status: string) =>
        states(rows([named("new", 9, busy), old(status)], [], { units: [anew()] }));
      expect(both("completed")).toEqual({ new: "working", old: "done" });
      expect(both("cancelled")).toEqual({ new: "working", old: "stopped" });
    });

    it("is no chat's while it waits for its folder", () => {
      const queued = anew({ note: "queued: another unit works in this folder" });
      expect(states(rows([old("completed")], [], { units: [queued] }))).toEqual({ old: "done" });
    });

    it("gives two that run at once an entry each, the newer one the later entry", () => {
      const units = [
        anew({ id: "first", column: "parked", parked: ["Which list?"] }),
        anew({ id: "second" }),
      ];
      const list = rows([named("new", 9, busy), named("other", 5, busy)], [], { units });
      expect(states(list)).toEqual({ new: "working", other: "parked" });
    });

    it("counts the ticket's chats of an earlier coordinator too", () => {
      const before = { ...old("completed"), lineage: subSession("old", "before").lineage };
      const lists = read(
        [chat("coord", "ABC-071"), chat("before", "ABC-071"), before, named("new", 9, busy)],
        [],
        { units: [anew()] },
      );
      expect(states(lists.flatMap((list) => list.rows))).toEqual({ new: "working", old: "done" });
    });

    it("is not said to ask what the older one asks", () => {
      const asks = { step: request({ request: "command" }), text: null };
      const asking = (id: string) =>
        askingUnits({ coordinatorThreadId: "coord", units: [anew()] }, MAC_A, {
          shells: [old("completed"), named("new", 9, busy)],
          steps: chatStepMap([chatStep(id, WORKING, in_("coord", { asks }))]),
        }).size;
      expect([asking("new"), asking("old")]).toEqual([1, 0]);
    });
  });

  it("knows the card that stands in the ticket's chat for it", () => {
    const [list] = read(
      [chat("coord", "ABC-071"), subSession("a", "coord"), subSession("b", "coord")],
      [
        chatStep("coord", STAGE, {
          approvals: [
            {
              threadId: "helper-of-b",
              requestId: "ask",
              session: { threadId: "b", title: "b" },
              since: at(1),
            },
          ],
        }),
        chatStep("a", WORKING, in_("coord")),
        chatStep("b", WORKING, in_("coord")),
      ],
    );
    expect(list!.rows.map(({ name, card }) => [name, card])).toEqual([
      ["a", null],
      ["b", "helper-of-b"],
    ]);
  });

  it("once it ended the board says how, and only a good end is done", () => {
    const ends: ReadonlyArray<readonly [Partial<HarnessUnitRow>, string]> = [
      [
        { report: "New table for the import, tests pass. The rest follows." },
        "New table for the import, tests pass |  | Done",
      ],
      [{ column: "merged", report: "Table is in." }, "Table is in |  | Merged"],
      // Its report puts a failed or stopped one in the board's "done" column.
      [{ end: "failed", report: "No room left" }, "No room left |  | Failed"],
      [{ end: "cancelled", report: "Half done" }, "Half done |  | Stopped"],
      [{ end: "interrupted", column: "parked" }, " |  | Stopped"],
      [{ column: "parked" }, " |  | Stopped"],
      // The app's own words for a child that said nothing.
      [
        { end: "interrupted", report: "Child task ended with status interrupted." },
        " |  | Stopped",
      ],
      [{ report: "Child task completed without an assistant result." }, " |  | Done"],
      [
        { column: "parked", report: "Done but for", parked: ["CSV or XLSX?", "Round up?"] },
        "CSV or XLSX? |  | Parked, 2 questions",
      ],
      [{ column: "parked", parked: ["CSV?"] }, "CSV? |  | Parked, 1 question"],
      // Answered, but it has not gone on yet.
      [{ column: "parked", note: "Parked: CSV?", report: "Rest is in" }, "Rest is in |  | Parked"],
    ];
    for (const [end, expected] of ends) {
      const [row] = rows([subSession("a", "coord")], [chatStep("a", NONE, in_("coord"))], {
        units: [unit("a", end)],
      });
      expect(words(row!)).toBe(`a | ${expected}`);
    }
  });

  it("one that failed without a report says its error", () => {
    const [row] = rows(
      [
        subSession("a", "coord", {
          ...ended("failed"),
          runtime: { status: "failed", lastError: "The disk is full. Free some room." } as never,
        }),
      ],
      [chatStep("a", NONE, in_("coord"))],
      { units: [unit("a", { end: "failed", column: "parked", note: "failed without a report" })] },
    );
    expect(words(row!)).toBe("a | The disk is full |  | Failed");
  });

  it("keeps code and commands in a line as they were written", () => {
    const token = "go-live origin/main 1a2b3c4d5e6f";
    const parked = `Run \`git log ${token}\`?\nCommands on the live system:\n  ssh app ${token}`;
    const [row] = rows([subSession("a", "coord")], [chatStep("a", NONE, in_("coord"))], {
      units: [unit("a", { column: "parked", parked: [parked] })],
    });
    expect(words(row!)).toContain(
      `Run git log ${token}? Commands on the live system: ssh app ${token}`,
    );
  });

  it("a chat that is on no board tells its end itself", () => {
    const state = (status: string, message?: string) =>
      words(
        rows(
          [subSession("a", "coord", ended(status, message))],
          [chatStep("a", NONE, in_("coord", { tasks: { done: 4, of: 4 } }))],
        )[0]!,
      );
    expect(state("completed", "\n## New table\n\nMore")).toBe("a | New table | 4 of 4 | Done");
    expect(state("failed")).toBe("a |  | 4 of 4 | Failed");
    expect(state("cancelled")).toBe("a |  | 4 of 4 | Stopped");
    expect(state("interrupted")).toBe("a |  | 4 of 4 | Stopped");
  });

  it("just ended, it is not called done before the board has heard of it", () => {
    // On its first run the board does not know its chat yet, only its title.
    const [row] = rows(
      [subSession("a", "coord", ended("completed", "Parked: CSV?"))],
      [chatStep("a", NONE, in_("coord", { since: at(29) }))],
      { units: [unit("a", { column: "working", threadId: null, end: null })] },
    );
    expect(rowCopy(row!, NOW, mSource).state).toBe("Working");
    // The owner reads other words than the coordinator gave it.
    const [renamed] = rows(
      [subSession("a", "coord", { ...ended("completed", "Done."), title: "Test fixes" })],
      [chatStep("a", NONE, in_("coord"))],
      {
        units: [unit("a", { title: "Smoke fixes", column: "working", threadId: null, end: null })],
      },
    );
    expect(renamed!.state).toBe("working");
  });

  it("one that works again works, whatever its last run was", () => {
    const [row] = rows(
      [subSession("a", "coord")],
      [chatStep("a", WORKING, in_("coord", { since: at(20) }))],
      { units: [unit("a", { column: "merged" })] },
    );
    expect(rowCopy(row!, NOW, mSource).state).toBe("Working, 10 min");
  });

  it("never says that one on a lost computer works", () => {
    const list = rows(
      [subSession("a", "coord"), subSession("b", "coord", { createdAt: at(1) })],
      [
        chatStep("a", working("Testing prices"), in_("coord", { since: at(12) })),
        chatStep("b", WORKING, in_("coord", { asks: { step: request(), text: "CSV?" } })),
      ],
      { lost: [MAC_A] },
    );
    expect(list.map(words)).toEqual([
      "b | CSV? |  | Needs you",
      "a | Testing prices |  | Was working",
    ]);
  });

  it("the ticket's title reads as its client wrote it", () => {
    const title = "ABC-071 **Smoke test** chamber";
    const [list] = read([chat("coord", "ABC-071", { title }), subSession("a", "coord")], []);
    expect(list!.title).toBe("Smoke test chamber");
  });

  it("an agent's words are one plain line", () => {
    const now = (name: string) =>
      rowCopy(
        rows([subSession("a", "coord")], [chatStep("a", working(name), in_("coord"))])[0]!,
        NOW,
        mSource,
      ).now;
    expect(now("**Read** `a.ts`, [the plan](https://x.example/y)")).toBe("Read a.ts, the plan");
    expect(now("## Smoke test\u0007 the\tpage\r\nnow")).toBe("Test the page now");
    expect(now("safe\u202Etxt.exe\u2066")).toBe("safetxt.exe");
    expect(now("<b>bold</b>")).toBe("<b>bold</b>");
    expect(now("2 * 3 * 4 and snake_case_name")).toBe("2 * 3 * 4 and snake_case_name");
    expect(Array.from(now("a".repeat(500)))).toHaveLength(140);
    const [row] = rows([subSession("a", "coord", { title: "**\u0007" })], []);
    expect(rowCopy(row!, NOW, mSource).name).toBe("Sub-session");
  });
});

describe("the order and the number of rows", () => {
  const seven = ["merged", "done", "working", "parked", "failed", "asks", "stopped", "early"];
  const list = (asking: string) =>
    rows(
      seven.map((id, index) =>
        subSession(id, "coord", { createdAt: at(id === "early" ? 0 : index + 1) }),
      ),
      seven.map((id) =>
        chatStep(
          id,
          ["working", "asks", "early"].includes(id) ? WORKING : NONE,
          in_("coord", {
            since: at(id === "early" ? 25 : 5),
            ...(id === asking ? { asks: { step: request(), text: "Which list?" } } : {}),
          }),
        ),
      ),
      {
        units: [
          unit("merged", { column: "merged" }),
          unit("done"),
          unit("parked", { column: "parked", parked: ["CSV?"] }),
          unit("failed", { end: "failed" }),
          unit("stopped", { end: "cancelled" }),
        ],
      },
    );

  it("what needs the owner is on top, merged ones at the end, else the first that began", () => {
    const states = (asking: string) => list(asking).map(({ name }) => name);
    expect(states("asks")).toEqual([
      "asks",
      "failed",
      "parked",
      "stopped",
      "early",
      "working",
      "done",
      "merged",
    ]);
    // Only the one whose state changed has moved.
    expect(states("nobody")).toEqual([
      "failed",
      "parked",
      "stopped",
      "early",
      "working",
      "asks",
      "done",
      "merged",
    ]);
  });

  it("counts the states in the order of the rows", () => {
    expect(statesCopy(list("asks"), mSource)).toEqual({
      total: "8 sub-sessions",
      needsYou: "1 needs you",
      others: ["1 failed", "1 parked", "1 stopped", "2 working", "1 done", "1 merged"],
    });
    expect(statesSentence(list("asks"), mSource)).toBe(
      "1 needs you, 1 failed, 1 is parked, 1 has stopped, 2 are working, 1 is done, 1 is merged",
    );
    expect(statesSentence([], mSource)).toBe("No session is running.");
    expect(statesCopy(list("asks").slice(0, 1), mSource).total).toBe("1 sub-session");
  });
});

it("shows six rows, the others and the merged ones only when asked", () => {
  const row = (index: number, state: StatusRow["state"]) =>
    ({ key: `${index}`, state }) as StatusRow;
  const eight = Array.from({ length: 8 }, (_, index) => row(index, "working"));
  const all = [...eight, row(8, "merged"), row(9, "merged")];
  const shown = (open: Parameters<typeof shownRows>[1], of = all) => {
    const { rows: keys, ...rest } = shownRows(of, open);
    return [keys.map(({ key }) => key).join(""), rest] as const;
  };
  expect(shown({ all: false, merged: false })).toEqual(["012345", { more: 2, merged: 2 }]);
  expect(shown({ all: true, merged: false })).toEqual(["01234567", { more: 2, merged: 2 }]);
  expect(shown({ all: false, merged: true })).toEqual(["01234589", { more: 2, merged: 2 }]);
  expect(shown({ all: false, merged: false }, eight.slice(0, 6))).toEqual([
    "012345",
    { more: 0, merged: 0 },
  ]);
});

describe("which sub-sessions are the ticket's", () => {
  it("those that ask in its chat, also from an older one, and no other threads", () => {
    const lineage = (rest: object) =>
      ({ ...subSession("x", "old").lineage, ...rest }) as EnvironmentThreadShell["lineage"];
    const lists = read(
      [
        chat("old", "ABC-071"),
        chat("coord", "ABC-071"),
        chat("other", "ABC-072"),
        subSession("moved", "old"),
        subSession("native", "coord", { source: { creationSource: "provider" } as never }),
        subSession("side", "coord", { lineage: lineage({ sideChat: true }) }),
        subSession("flow", "coord", { lineage: lineage({ workflowStep: true }) }),
        subSession("theirs", "other"),
        // An older server does not say where it asks.
        subSession("unsaid", "coord", { createdAt: at(1) }),
        subSession("archived", "coord", { archivedAt: at(20) }),
      ],
      [
        chatStep("old", NONE),
        chatStep("coord", STAGE),
        chatStep("other", STAGE),
        chatStep("moved", WORKING, in_("coord")),
        chatStep("theirs", WORKING, in_("other")),
        chatStep("unsaid", WORKING),
      ],
    );
    const names = Object.fromEntries(
      lists.map((list) => [list.chat.threadId, list.rows.map(({ name }) => name)]),
    );
    expect(names.coord).toEqual(["moved", "unsaid"]);
    expect(names.other).toEqual(["theirs"]);
    expect(names.old ?? []).toEqual([]);
  });

  it("archived ones stay as merged or done until the ticket has started newer ones", () => {
    const units = [
      unit("a", { column: "merged", report: "Table is in." }),
      unit("b"),
      unit("gone", { past: true }),
      // Neither is one of these done, archived or not.
      unit("failed", { end: "failed" }),
      unit("parked", { column: "parked", parked: ["CSV?"] }),
      // Not started yet, or known by its title only.
      unit("queued", { column: "working", threadId: null, end: null }),
      unit("open", { column: "merged", past: true }),
    ];
    const list = rows([subSession("open", "coord")], [chatStep("open", NONE, in_("coord"))], {
      units,
    });
    expect(list.map(({ name, state }) => [name, state])).toEqual([
      ["b", "done"],
      ["a", "merged"],
      ["open", "merged"],
    ]);
    expect(list[0]!.threadRef).toEqual({ environmentId: MAC_A, threadId: ThreadId.make("b") });
    // Without an open one the list is there as well.
    expect(rows([], [], { units }).map(({ name }) => name)).toEqual(["b", "a"]);
  });

  it("one at rest is not loaded, but still told by the server and the board", () => {
    // Neither its failure nor its question goes away because nobody has touched it for a while.
    const units = [
      unit("failed", { end: "failed", report: "No room left", past: true }),
      unit("parked", { column: "parked", parked: ["CSV?"], past: true }),
      unit("done", { report: "It is in.", past: true }),
      unit("elsewhere"),
    ];
    const list = rows(
      [],
      [
        chatStep("failed", NONE, in_("coord", { tasks: { done: 1, of: 4 } })),
        chatStep("parked", NONE, in_("coord")),
        chatStep("done", NONE, in_("coord")),
        chatStep("elsewhere", NONE, in_("other")),
      ],
      { units },
    );
    expect(list.map(words)).toEqual([
      "failed | No room left | 1 of 4 | Failed",
      "parked | CSV? |  | Parked, 1 question",
      "done | It is in |  | Done",
    ]);
  });

  it("one whose chat is archived stays in sight while it works, then goes", () => {
    const left = (step: HarnessNextStep, message = "") =>
      read(
        [subSession("a", "gone", { ...ended("completed", message), issues: issues("ABC-071") })],
        [chatStep("a", step)],
      );
    const [list] = left(working("Reading"));
    expect([list!.code, list!.title, list!.chat.threadId, list!.own]).toEqual([
      "ABC-071",
      "",
      "gone",
      null,
    ]);
    expect(list!.rows.map(({ state }) => state)).toEqual(["working"]);
    expect(left(request()).map((entry) => entry.rows[0]!.state)).toEqual(["needsYou"]);
    expect(left(NONE, "Done.")).toEqual([]);
  });

  it("a live step has a list of its own by its title, and lends the ticket's chat no row", () => {
    const live = `${LIVE_STEP_THREAD}1`;
    const lists = read(
      [
        chat("coord", "ABC-071"),
        subSession("part", "coord", { title: "Part" }),
        chat(live, "ABC-071", { title: "Live step of ABC-071" }),
      ],
      [
        chatStep("coord", STAGE, { stage: 11 }),
        chatStep("part", WORKING, in_("coord")),
        chatStep(live, WORKING),
      ],
      { units: [unit("part")] },
    );
    expect(
      lists.map(({ chat: ref, code, title, rows }) => [
        ref.threadId,
        code,
        title,
        rows.map(({ name }) => name),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["coord", "ABC-071", "Seller import", ["Part"]],
        [live, null, "Live step of ABC-071", []],
      ]),
    );
  });

  it("a chat of another ticket or computer never lends its rows", () => {
    const macB = EnvironmentId.make("env-b");
    const sources: StatusSources = {
      shells: [
        chat("coord", "ABC-071"),
        chat("coord", "ABC-072", { environmentId: macB }),
        subSession("a", "coord", { environmentId: macB }),
      ],
      steps: new Map([
        ...chatStepMap([chatStep("coord", STAGE)]),
        ...chatStepMap([chatStep("coord", STAGE), chatStep("a", WORKING, in_("coord"))], "env-b"),
      ]),
      unitsOf: () => [],
      lost: new Set(),
    };
    const counts = (only?: string) =>
      ticketStatuses({ ...sources, ...(only === undefined ? {} : { only }) }).map(
        ({ code, rows: own }) => [code, own.length],
      );
    expect(counts()).toEqual([
      ["ABC-071", 0],
      ["ABC-072", 1],
    ]);
    const keyIn = (id: string) => threadKey({ environmentId: macB, threadId: ThreadId.make(id) });
    expect(counts(keyIn("coord"))).toEqual([["ABC-072", 1]]);
    // A sub-session has no list of its own.
    expect(counts(keyIn("a"))).toEqual([]);
  });
});

it("a ticket is in a part from its first stage until it is live or blocked", () => {
  const part = (stage?: number) =>
    read(
      [chat("coord", "ABC-071")],
      [chatStep("coord", WORKING, stage === undefined ? {} : { stage })],
    )[0]!.part;
  expect([undefined, 4, 6, 7, 8, 11, 12, 13].map(part)).toEqual([null, 1, 2, 2, 3, 3, null, null]);
});

it("a ticket's line names its part, another computer, and when a lost one was last seen", () => {
  const line = (
    stage: number | null,
    lost = false,
    computer: string | null = null,
    lastSeen: string | null = null,
  ) =>
    ticketLine(
      read(
        [chat("coord", "ABC-071")],
        [chatStep("coord", WORKING, stage === null ? {} : { stage })],
        { lost: lost ? [MAC_A] : [] },
      )[0]!,
      { computer, lastSeen },
      mSource,
    );
  expect(line(3)).toBe("Scoping");
  expect(line(6)).toBe("Coding");
  expect(line(6, false, "Mac B")).toBe("Coding on Mac B");
  expect(line(9)).toBe("Testing");
  expect(line(null)).toBe("");
  expect(line(null, false, "Mac B")).toBe("On Mac B");
  expect(line(6, true, "Mac B", "14:20")).toBe("Coding on Mac B, last seen 14:20");
  expect(line(null, true)).toBe("not connected");
});

describe("the chats of all tickets", () => {
  it("stand with a broken live version on top, then those that need the owner, the longest wait first", () => {
    const lists = read(
      [
        chat("quiet", "ABC-1", { createdAt: at(1) }),
        chat("newer", "ABC-2", { createdAt: at(2) }),
        chat("late", "ABC-3"),
        chat("first", "ABC-4"),
        chat("aside", "ABC-5", { createdAt: at(3) }),
        chat("broken", "ABC-6"),
      ],
      [
        chatStep("broken", { ...STAGE, stage: 11, test: "liveBad" }, { since: at(30) }),
        chatStep("quiet", WORKING),
        chatStep("newer", WORKING),
        chatStep("late", STAGE, { since: at(9) }),
        chatStep("first", request(), { since: at(4) }),
        chatStep("aside", STAGE, { asideUntil: at(50) }),
      ],
    );
    expect(lists.map(({ chat: ref }) => ref.threadId)).toEqual([
      "broken",
      "first",
      "late",
      "aside",
      "newer",
      "quiet",
    ]);
  });

  it("each tells its own step, and nothing while it is idle or put aside", () => {
    const lists = read(
      [
        chat("asks"),
        chat("works"),
        chat("waits"),
        chat("live"),
        chat("off"),
        chat("idle"),
        chat("done"),
        chat("aside"),
        chat("broken"),
      ],
      [
        chatStep("asks", STAGE),
        chatStep("works", working("Reading"), { since: at(20), tasks: { done: 1, of: 2 } }),
        chatStep("waits", { kind: "units", titles: ["a", "b"] }, { since: at(20) }),
        ...[true, false].map((running) =>
          chatStep(
            running ? "live" : "off",
            {
              kind: "none",
              recap: null,
              reportsTo: null,
              waitsFor: { computer: "Mac B", running },
            },
            { since: at(20) },
          ),
        ),
        chatStep("idle", { ...NONE, reportsTo: null }),
        chatStep("done", { kind: "done" }),
        chatStep("aside", STAGE, { asideUntil: at(50) }),
        chatStep("broken", { kind: "done", liveBroken: { why: null } }),
      ],
    );
    expect(
      Object.fromEntries(
        lists.map(({ chat: ref, own }) => [ref.threadId, own === null ? null : words(own)]),
      ),
    ).toEqual({
      asks: "asks | Continue coding |  | Needs you",
      works: "works | Reading | 1 of 2 | Working, 10 min",
      waits: "waits | Waiting for 2 coding sessions |  | Working, 10 min",
      live: "live | Live step on Mac B |  | Working, 10 min",
      off: null,
      idle: null,
      done: "done | Verified live |  | Done",
      aside: null,
      broken: "broken | The live check failed |  | Failed",
    });
  });

  it("a chat on a lost computer does not work either, but still asks", () => {
    const lists = read(
      [chat("asks"), chat("works")],
      [chatStep("asks", STAGE), chatStep("works", WORKING, { since: at(20) })],
      { lost: [MAC_A] },
    );
    expect(lists.map(({ own }) => own!.state)).toEqual(["needsYou", "lost"]);
    expect(words(lists[1]!.own!)).toBe("works |  |  | Was working");
  });

  it("a sub-session's question is its own row's, not the chat's", () => {
    const from = { from: { threadId: "a", title: "a" } };
    const [list] = read([chat("coord", "ABC-071")], [chatStep("coord", request(from))]);
    expect(list!.own).toBeNull();
  });
});

it("a token of a chat that writes changes nothing", () => {
  const steps = [
    chatStep("coord", STAGE, { stage: 6 }),
    chatStep("a", working("Reading"), in_("coord")),
  ];
  const list = (message: string, updatedAt: string) =>
    read(
      [
        chat("coord", "ABC-071", { ...ended("running", message), updatedAt }),
        subSession("a", "coord", { ...ended("running", message), updatedAt }),
      ],
      steps.map((step) => ({ ...step })),
    );
  expect(Equal.equals(list("One", at(1)), list("One two", at(2)))).toBe(true);
});

describe("the list a screen reads", () => {
  /** One computer; `units` is what its board says, `asked` each request for it. */
  const setup = Effect.gen(function* () {
    const asked = yield* Queue.unbounded<string>();
    const board = {
      units: [unit("a", { column: "working", threadId: null, end: null })],
      refuses: false,
    };
    const client = {
      [HARNESS_UNIT_WS_METHODS.ticket]: ({ ticket }: { readonly ticket: string }) =>
        Effect.gen(function* () {
          yield* Queue.offer(asked, ticket);
          if (board.refuses) {
            return yield* new EnvironmentAuthorizationError({
              message: "No.",
              requiredScope: "orchestration:read",
            });
          }
          const answer: HarnessTicketUnits = {
            ticket,
            coordinatorThreadId: "coord",
            units: board.units,
          };
          return answer;
        }),
    } as unknown as RpcSession["client"];
    const supervisor = EnvironmentSupervisor.of({
      target: { environmentId: MAC_A, label: "Mac A" },
      state: yield* SubscriptionRef.make({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected" as const,
      }),
      session: yield* SubscriptionRef.make(Option.some({ client })),
    } as unknown as EnvironmentSupervisor["Service"]);
    const environments = EnvironmentRegistry.of({
      run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
      followStream: (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor),
    } as Pick<
      EnvironmentRegistry["Service"],
      "run" | "followStream"
    > as EnvironmentRegistry["Service"]);
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make({ defaultIdleTTL: 60_000 })),
      (atoms) => Effect.sync(() => atoms.dispose()),
    );
    const mac = { environmentId: MAC_A, name: "Mac A", connected: true, isOwn: true };
    const computersAtom = Atom.make([mac]).pipe(Atom.keepAlive);
    const shellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
    const chatStepsAtom = Atom.make<ChatSteps>(new Map()).pipe(Atom.keepAlive);
    const atoms = createStatusAtoms(
      Atom.runtime(Layer.succeed(EnvironmentRegistry, environments)),
      {
        computersAtom,
        shellsAtom,
        liveShellsAtom: shellsAtom,
        chatStepsAtom,
      },
    );
    return {
      registry,
      asked,
      board,
      atoms,
      chats: (message: string, status = "running") =>
        registry.set(shellsAtom, [
          chat("coord", "ABC-071", { ...ended("running", message), updatedAt: at(14) }),
          chat("elsewhere", "ABC-072"),
          subSession("a", "coord", ended(status, message)),
        ]),
      says: (...steps: ReadonlyArray<HarnessChatStep>) =>
        registry.set(chatStepsAtom, chatStepMap(steps)),
      connected: (connected: boolean) => registry.set(computersAtom, [{ ...mac, connected }]),
    };
  });
  const coord = chatStep("coord", STAGE, { stage: 6 });
  const at_ = (step: HarnessNextStep, minute = 1) =>
    chatStep("a", step, in_("coord", { since: at(minute) }));

  it.effect("changes with a step or a state, never with a token", () =>
    Effect.gen(function* () {
      const live = yield* setup;
      live.chats("One");
      live.says(coord, at_(working("Reading")));
      const ref = { environmentId: MAC_A, threadId: ThreadId.make("coord") };
      const heard = yield* Queue.unbounded<ReadonlyArray<string>>();
      const stop = live.registry.subscribe(
        live.atoms.statusOfChatAtom(ref),
        (list) => {
          Queue.offerUnsafe(
            heard,
            (list?.rows ?? []).map((row) => `${rowCopy(row, 0, mSource).now}: ${row.state}`),
          );
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      expect(yield* Queue.take(heard)).toEqual(["Reading: working"]);
      expect(yield* Queue.take(live.asked)).toBe("ABC-071");

      // The chat and its sub-session write; the server repeats the steps it told before.
      for (let token = 0; token < 200; token += 1) {
        live.chats(`One ${token}`);
        live.says(coord, at_(working("Reading")));
      }
      expect(yield* Queue.clear(heard)).toEqual([]);

      live.says(coord, at_(working("Testing")));
      expect(yield* Queue.take(heard)).toEqual(["Testing: working"]);
      // A new step in the same turn is no reason to ask the board, nor are other tickets.
      expect(yield* Queue.clear(live.asked)).toEqual([]);

      live.board.units = [unit("a", { report: "It is in." })];
      live.chats("It is in.", "completed");
      live.says(coord, at_(NONE, 9));
      expect(yield* Queue.take(live.asked)).toBe("ABC-071");
      const last = yield* Queue.take(heard).pipe(
        Effect.repeat({ until: ([row]) => row === "It is in: done" }),
      );
      expect(last).toEqual(["It is in: done"]);
    }).pipe(Effect.scoped),
  );

  it.effect("forgets the units once the computer refuses to tell them", () =>
    Effect.gen(function* () {
      const live = yield* setup;
      const heard = yield* Queue.unbounded<string>();
      const stop = live.registry.subscribe(
        live.atoms.ticketStatusesAtom,
        (lists) => void Queue.offerUnsafe(heard, JSON.stringify(lists)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const until = (has: boolean) =>
        Queue.take(heard).pipe(
          Effect.repeat({ until: (lists) => lists.includes("From the board") === has }),
        );
      live.board.units = [unit("b", { title: "From the board" })];
      live.chats("One", "completed");
      live.says(coord, at_(NONE, 9));
      yield* until(true);
      live.board.refuses = true;
      // Its next turn asks the board again.
      live.says(coord, at_(NONE, 10));
      yield* until(false);
    }).pipe(Effect.scoped),
  );

  it.effect("stops saying that anything works once its computer is lost", () =>
    Effect.gen(function* () {
      const live = yield* setup;
      live.chats("One");
      live.says(coord, at_(working("Reading")));
      const stop = live.registry.mount(live.atoms.ticketStatusesAtom);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const list = () =>
        live.registry.get(live.atoms.ticketStatusesAtom).find(({ code }) => code === "ABC-071")!;
      expect([list().lost, list().rows[0]!.state]).toEqual([false, "working"]);
      const lastSeen = () => live.registry.get(live.atoms.lastSeenAtom(MAC_A));
      expect(lastSeen()).toBeNull();
      live.connected(false);
      expect([list().lost, list().rows[0]!.state]).toEqual([true, "lost"]);
      expect(lastSeen()).toBe(at(14));
      live.connected(true);
      expect(list().rows[0]!.state).toBe("working");
    }).pipe(Effect.scoped),
  );
});
