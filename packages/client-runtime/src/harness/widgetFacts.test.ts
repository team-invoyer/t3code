import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import {
  type HarnessChatStep,
  type HarnessNextStep,
  LIVE_STEP_THREAD,
} from "@t3tools/contracts/harnessSessions";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { chatShell, chatStep, chatStepMap } from "./fixtures.ts";
import { testRow } from "./testCard.ts";
import type { TestAt } from "./tests.ts";
import {
  followedTests,
  type WidgetComputer,
  type WidgetInput,
  widgetFacts,
} from "./widgetFacts.ts";

const MAC_A = EnvironmentId.make("env-a");
const MAC_B = EnvironmentId.make("env-b");
const TOLD_AT = Date.parse("2026-12-29T14:02:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const minutesAgo = (minutes: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(TOLD_AT - minutes * MINUTE));
/** Stands for every title, question and name that no locked phone may show. */
const SECRET = "Acme";

const macA = { environmentId: MAC_A, name: "Mac A", answer: "told" } as const;
const macB = { environmentId: MAC_B, name: "Mac B", answer: "told" } as const;

const ask: HarnessNextStep = {
  kind: "ask",
  ask: "Which filter?",
  recap: "",
  actions: [],
  canMerge: false,
};
const signOff: HarnessNextStep = {
  kind: "request",
  request: "questions",
  questions: 1,
  signoff: "smoke-pass",
};
const working: HarnessNextStep = { kind: "working", plan: null };

type Chat = readonly [EnvironmentThreadShell, HarnessChatStep];

/** A chat of a ticket at a step; its id is the ticket code. */
const chat = (
  code: string,
  step: HarnessNextStep,
  { on = MAC_A, title = `Title of ${code}`, since = "2026-12-29T13:00:00.000Z" } = {},
): Chat => [
  chatShell(code, {
    environmentId: on,
    title: `${code} ${title}`,
    issues: [{ tracker: "invoyer", key: code, title }] as unknown as NonNullable<
      EnvironmentThreadShell["issues"]
    >,
  }),
  chatStep(code, step, { since }),
];

type Check = NonNullable<HarnessTestRow["record"]>["checks"][number]["state"];

/** A ticket's newest test; its chat's id is the ticket code. */
const testAt = (
  ticket: string,
  state: HarnessTestRow["state"],
  checks: ReadonlyArray<Check>,
  rest: Partial<HarnessTestRow> & {
    readonly on?: EnvironmentId;
    readonly tries?: number;
    readonly minutes?: number;
    readonly startedAt?: string;
    readonly asks?: "test-ok" | "go-live";
  } = {},
): TestAt => {
  const { on = MAC_A, tries = 0, minutes = null, startedAt = minutesAgo(9), asks, ...row } = rest;
  return {
    environmentId: on,
    test: {
      ticket,
      run: "0123abcd",
      state,
      updatedAt: minutesAgo(1),
      revision: "1",
      question:
        asks === undefined
          ? null
          : {
              kind: asks,
              threadId: ThreadId.make(ticket),
              requestId: RuntimeRequestId.make("request-1"),
              askedAt: minutesAgo(1),
              text: SECRET,
              options: [SECRET],
            },
      record: {
        title: SECRET,
        computer: SECRET,
        startedAt,
        readyAt: null,
        screen: true,
        risky: false,
        faultsFixed: 0,
        minutes,
        live: null,
        checks: checks.map((check) => ({ state: check, tries })),
      },
      ...row,
    },
  };
};

const facts = (chats: ReadonlyArray<Chat>, input: Partial<WidgetInput> = {}) =>
  widgetFacts(
    {
      shells: chats.map(([shell]) => shell),
      steps: new Map(
        chats.flatMap(([shell, step]) => [...chatStepMap([step], shell.environmentId)]),
      ),
      computers: [macA],
      tests: [],
      accounts: [],
      toldAt: TOLD_AT,
      at: TOLD_AT,
      ...input,
    },
    (iso, nowMs) =>
      nowMs - Date.parse(iso) < DAY ? iso.slice(11, 16) : iso.slice(5, 16).replace("T", " "),
    mSource,
  );

const drawn = [
  chat("ABC-330", signOff),
  chat("ABC-071", working, { since: "2026-12-29T13:01:00.000Z" }),
  chat("ABC-680", working, { since: "2026-12-29T13:02:00.000Z" }),
  chat("ABC-074", working, { since: "2026-12-29T13:03:00.000Z", on: MAC_B }),
  chat("ABC-075", working, { since: "2026-12-29T13:04:00.000Z" }),
];
const tests = [
  testAt("ABC-330", "ready", ["passed", "passed"], { minutes: 2, asks: "test-ok" }),
  testAt("ABC-071", "fixing", ["passed", "passed", "fixing", "waiting"], { tries: 1 }),
  testAt("ABC-680", "testing", ["passed", "passed", "passed", "testing", "waiting", "waiting"]),
];

describe("the rows", () => {
  it("put what waits on the owner first, then fixing, testing and coding", () => {
    const { home, locked } = facts([...drawn].reverse(), { computers: [macA, macB], tests });
    expect(home.rows).toMatchObject([
      {
        code: "ABC-330",
        words: "Your check",
        full: "Your check, 2 min",
        waits: true,
        bar: ["passed", "passed"],
        progress: "2 of 2",
        tone: "passed",
      },
      {
        code: "ABC-071",
        words: "Fixing, try 1",
        full: "Fixing, try 1",
        waits: false,
        bar: ["passed", "passed", "fixing", "open"],
        progress: "2 of 4",
        tone: "fixing",
      },
      {
        code: "ABC-680",
        words: "Testing",
        bar: ["passed", "passed", "passed", "now", "open", "open"],
        progress: "4 of 6",
        tone: "now",
      },
      {
        code: "ABC-074",
        words: "Coding",
        bar: null,
        progress: null,
        title: "Title of ABC-074",
        computer: "Mac B",
        chat: { environmentId: MAC_B, threadId: "ABC-074" },
      },
    ]);
    expect(locked.rows).toEqual([
      { code: "ABC-330", words: "Your check", waits: true },
      { code: "ABC-071", words: "Fixing, try 1", waits: false },
      { code: "ABC-680", words: "Testing 4 of 6", waits: false },
    ]);
  });

  it("say it in few words where there is little room", () => {
    const atStage = (stage: number) => ({
      kind: "stage" as const,
      stage,
      stageLabel: null,
      failed: false,
      note: null,
    });
    const steps: ReadonlyArray<readonly [HarnessNextStep, words: string, brief: string]> = [
      [atStage(1), "Continue the brainstorm", "Brainstorm"],
      [atStage(7), "Start the test", "Start the test"],
      [atStage(11), "Test the live version", "Live check"],
      [{ ...atStage(11), test: "liveBad" }, "The live check failed", "Live check failed"],
      [{ ...atStage(8), test: "notRight" }, "Go on with what is not right", "Not right"],
      [{ ...signOff, request: "guest", signoff: null }, "A guest message waits", "Guest message"],
    ];
    for (const [step, words, brief] of steps) {
      const { home, locked } = facts([chat("ABC-1", step)]);
      const broken = step.kind === "stage" && step.test === "liveBad";
      expect(home.rows[0]).toMatchObject({ words, full: words, brief, broken });
      expect(locked.rows[0]?.words).toBe(brief);
    }
  });

  it("say that the live version is broken, whatever its chat asks", () => {
    const liveBroken = { why: "No price." };
    const steps: ReadonlyArray<HarnessNextStep> = [
      { ...ask, liveBroken },
      { ...signOff, signoff: "test-ok", minutes: 2, liveBroken },
      { kind: "unblock", reason: null, liveBroken },
    ];
    for (const step of steps) {
      const { home, locked } = facts([chat("ABC-1", step)]);
      const words = "The live check failed";
      const brief = "Live check failed";
      expect(home.rows[0]).toMatchObject({ words, full: words, brief, broken: true });
      expect(locked.rows[0]?.words).toBe(brief);
    }
  });

  it("have the chat's title when its ticket's link only repeats the code", () => {
    const [shell, step] = chat("ABC-501", ask, { title: "ABC-501" });
    const titleOf = (title: string) => facts([[{ ...shell, title }, step]]).home.rows[0]?.title;
    expect(titleOf("ABC-501 The page has an old picture")).toBe("The page has an old picture");
    expect(titleOf("ABC-501")).toBe("");
  });

  it("say how much is left out, and what it does when all of it does the same", () => {
    expect(facts(drawn, { tests, computers: [macA, macB] }).home.foot).toBe("2 more coding");
    // What works or waits on another's computer is not the owner's.
    const theirs = chat("ABC-9", ask, { on: MAC_B });
    expect(facts([theirs]).home.count).toBe("0");
    expect(facts([theirs], { computers: [macA, macB] }).home.count).toBe("1");
    expect(facts(drawn, { tests }).home.foot).toBe("1 more coding");
    const waits = ["ABC-1", "ABC-2", "ABC-3", "ABC-4"].map((code) => chat(code, ask));
    expect(facts([...waits, chat("ABC-5", working)]).home.foot).toBe("2 more");
    expect(facts(waits.slice(1)).home.foot).toBeNull();
  });

  it("take the owner's check from the question, not from what the record says", () => {
    const words = (test: TestAt, step = ask) =>
      facts([chat("ABC-1", step)], { tests: [test] }).home.rows[0];
    const ready = (rest: Parameters<typeof testAt>[3]) =>
      testAt("ABC-1", "ready", ["passed"], rest);
    expect(words(ready({ minutes: 3, asks: "test-ok" }))).toMatchObject({
      words: "Your check",
      full: "Your check, 3 min",
      progress: "1 of 1",
    });
    expect(words(ready({ minutes: 3, asks: "go-live" }))).toMatchObject({
      words: "Put it live",
      full: "Put it live",
    });
    // Answered: the record says so a little later.
    expect(words(ready({ minutes: 3 }))).toMatchObject({ words: "Your answer", bar: null });
    // The question can be known before its test is.
    expect(
      facts([chat("ABC-1", { ...signOff, signoff: "test-ok", minutes: 2 })]).home.rows[0],
    ).toMatchObject({ words: "Your check", full: "Your check, 2 min", bar: null });
  });

  it.each([
    [["passed", "passed", "testing", "waiting"]],
    // The script tests again what it has fixed, or has just gone on.
    [["testing", "passed", "passed", "waiting"]],
    [["passed", "passed", "waiting", "waiting"]],
    [["waiting"]],
  ] satisfies ReadonlyArray<[ReadonlyArray<Check>]>)(
    "count a running test as its page does: %j",
    (checks) => {
      const test = testAt("ABC-1", "testing", checks);
      const { home, locked } = facts([chat("ABC-1", working)], { tests: [test] });
      const page = testRow(test.test, mSource).state.text;
      expect(locked.rows[0]?.words).toBe(page);
      expect(`Testing ${home.rows[0]?.progress}`).toBe(page);
    },
  );

  it("lead to the test they speak of, and to the chat for anything else", () => {
    const leadsTo = (step: HarnessNextStep, test?: TestAt) =>
      facts([chat("ABC-1", step)], { tests: test === undefined ? [] : [test] }).home.rows[0]?.test;
    const asked = testAt("ABC-1", "ready", ["passed"], { asks: "test-ok" });
    expect(leadsTo(ask, asked)).toBe("ABC-1");
    expect(leadsTo(working, testAt("ABC-1", "testing", ["testing"]))).toBe("ABC-1");
    expect(leadsTo(working, testAt("ABC-1", "fixing", ["fixing"]))).toBe("ABC-1");
    // The agent asks something else while it tests, and that is answered in the chat.
    expect(leadsTo(ask, testAt("ABC-1", "testing", ["testing"]))).toBeNull();
    // The test is asked about in another chat of the ticket.
    const elsewhere = testAt("ABC-1", "ready", ["passed"], { asks: "test-ok" });
    const question = { ...elsewhere.test.question!, threadId: ThreadId.make("another") };
    expect(leadsTo(ask, { ...elsewhere, test: { ...elsewhere.test, question } })).toBeNull();
    expect(leadsTo(working, testAt("ABC-1", "accepted", ["passed"]))).toBeNull();
    expect(leadsTo(working)).toBeNull();
    // The page could only say that a newer app shows it.
    for (const at of [asked, testAt("ABC-1", "testing", [])]) {
      expect(leadsTo(ask, { ...at, test: { ...at.test, record: null } })).toBeNull();
    }
  });

  it("follow a test of the same ticket only on its own computer", () => {
    const test = testAt("ABC-1", "testing", ["testing"], { on: MAC_B });
    expect(facts([chat("ABC-1", working)], { tests: [test] }).home.rows[0]).toMatchObject({
      words: "Coding",
      bar: null,
    });
  });

  it("show only the code of a test that a newer version recorded", () => {
    const newer = { ...testAt("ABC-1", "testing", []).test, record: null };
    const { home, locked } = facts([chat("ABC-1", working)], {
      tests: [{ environmentId: MAC_A, test: newer }],
    });
    expect(home.rows[0]).toMatchObject({ code: "ABC-1", words: "", full: "", bar: null });
    expect(locked.rows).toEqual([{ code: "ABC-1", words: "", waits: false }]);
  });

  it("draw a long test in 24 blocks, and hide no check that is not passed", () => {
    const checks: Check[] = Array.from({ length: 100 }, () => "passed");
    checks[50] = "fixing";
    checks[99] = "waiting";
    const { bar, progress } = facts([chat("ABC-1", working)], {
      tests: [testAt("ABC-1", "fixing", checks, { tries: 2 })],
    }).home.rows[0]!;
    expect(progress).toBe("98 of 100");
    expect(bar).toHaveLength(24);
    expect(bar?.indexOf("fixing")).toBe(12);
    expect(bar?.at(-1)).toBe("open");
  });

  it("list the longest wait first", () => {
    const { home } = facts([
      chat("ABC-2", ask, { since: "2026-12-29T12:00:00.000Z" }),
      chat("ABC-1", ask, { since: "2026-12-29T09:00:00.000Z" }),
    ]);
    expect(home.rows.map((row) => row.code)).toEqual(["ABC-1", "ABC-2"]);
  });

  it("show a ticket once, by what waits in it, else by its coordinator", () => {
    const parent = (code: string, id: string, step: HarnessNextStep): Chat => {
      const [shell, at] = chat(id, step);
      return [
        {
          ...shell,
          source: { ...shell.source, creationSource: "mcp" },
          lineage: {
            rootThreadId: code as typeof shell.id,
            parentThreadId: code as typeof shell.id,
            relationshipToParent: "subagent",
          },
        } as EnvironmentThreadShell,
        at,
      ];
    };
    const units: HarnessNextStep = { kind: "units", titles: ["Cart"] };
    const { home } = facts([
      chat("ABC-10", units),
      parent("ABC-10", "ABC-10-1", working),
      chat("ABC-20", units),
      parent("ABC-20", "ABC-20-1", ask),
    ]);
    expect(home.rows.map(({ code, words, chat: at }) => [code, words, at.threadId])).toEqual([
      ["ABC-20-1", "Your answer", "ABC-20-1"],
      ["ABC-10", "Coding", "ABC-10"],
    ]);
  });

  it("say what a live step's chat asks in its own name, and never call its work coding", () => {
    const live = (step: HarnessNextStep): Chat => {
      const [shell] = chat("ABC-10", step);
      const id = `${LIVE_STEP_THREAD}1` as typeof shell.id;
      const lineage = { ...shell.lineage, rootThreadId: id };
      return [{ ...shell, id, title: "Live step of ABC-10", lineage }, chatStep(id, step)];
    };
    const own = chat("ABC-10", { kind: "done" });
    expect(facts([own, live(working)]).home.rows).toEqual([]);
    const { home } = facts([own, live(ask)]);
    expect(home.rows.map(({ code, title }) => [code, title])).toEqual([
      ["Chat", "Live step of ABC-10"],
    ]);
  });

  it("have a word for a chat without a ticket, and take the code a title starts with", () => {
    const untitled = (title: string): Chat => [
      chatShell(title, { title }),
      chatStep(title, working),
    ];
    const { home, locked } = facts([untitled("Plan for Acme"), untitled("ABC-9 Cart")]);
    expect(home.rows.map(({ code, title }) => [code, title])).toEqual([
      ["Chat", "Plan for Acme"],
      ["ABC-9", "Cart"],
    ]);
    expect(locked.rows.map((row) => row.code)).toEqual(["Chat", "ABC-9"]);
  });

  it("name the computer only when there are several, and none that went away as at work", () => {
    expect(facts([chat("ABC-1", working)]).home.rows[0]?.computer).toBeNull();
    const { home } = facts(
      [chat("ABC-1", working, { on: MAC_B }), chat("ABC-2", ask, { on: MAC_B })],
      { computers: [macA, { ...macB, answer: "off" }] },
    );
    expect(home.rows.map(({ code, computer }) => [code, computer])).toEqual([["ABC-2", "Mac B"]]);
  });

  it("say a ticket's title as its client wrote it", () => {
    const { home } = facts([chat("ABC-1", working, { title: "Smoke test chamber" })]);
    expect(home.rows[0]?.title).toBe("Smoke test chamber");
  });
});

describe("the count", () => {
  it("is what the Waiting tab counts", () => {
    const { home, locked } = facts([chat("ABC-1", ask), chat("ABC-2", ask)]);
    expect(home).toMatchObject({ count: "2", label: "wait on you", heading: "2 wait on you" });
    expect(locked).toMatchObject({ count: "2", label: "waiting" });
    expect(facts([chat("ABC-1", ask)]).home).toMatchObject({
      label: "waits on you",
      heading: "1 waits on you",
    });
  });

  it("says that nothing waits only when every computer said so", () => {
    const empty = (...computers: WidgetInput["computers"]) => facts([], { computers });
    const nothing = empty(macA, macB);
    expect(nothing.home).toMatchObject({
      count: "0",
      heading: "Nothing waits on you",
      note: null,
    });
    expect(nothing.locked).toMatchObject({ count: "0", notes: ["Nothing waits"] });

    for (const [answer, says] of [
      ["off", "Mac B is off, may be more"],
      ["silent", "Mac B did not answer, may be more"],
      ["partial", "Not every ticket could be read"],
    ] as const) {
      const { home, locked } = empty(macA, { ...macB, answer });
      expect(home).toMatchObject({ count: "?", label: says, heading: says, foot: says });
      expect(locked.count).toBe("?");
      expect(JSON.stringify([home, locked])).not.toMatch(/nothing/iu);
    }
  });

  it("leaves room for more while a computer is missing, and names it", () => {
    const { home, locked } = facts([chat("ABC-1", ask), chat("ABC-2", working)], {
      computers: [macA, { ...macB, answer: "off" }],
    });
    expect(home).toMatchObject({
      count: "1+",
      heading: "1 waits on you",
      note: "Mac B is off, may be more",
      // Beside "1+" on a small widget the name is enough.
      short: "Mac B is off",
      foot: "Mac B is off, may be more",
    });
    expect(locked).toMatchObject({ count: "1+", notes: ["A computer is missing"] });
    const short = (a: WidgetComputer["answer"], b: WidgetComputer["answer"]) =>
      facts([chat("ABC-1", ask)], {
        computers: [
          { ...macA, answer: a },
          { ...macB, answer: b },
        ],
      }).home.short;
    expect(short("off", "off")).toBe("Mac A, Mac B are off");
    expect(short("silent", "partial")).toBe(
      "Mac A did not answer · Not every ticket could be read",
    );
    expect(
      facts([], {
        computers: [
          { ...macA, answer: "off" },
          { ...macB, answer: "off" },
        ],
      }).home.label,
    ).toBe("Mac A, Mac B are off, may be more");
  });
});

describe("old news", () => {
  it("says from when it is after 15 minutes, on every widget", () => {
    const at = (later: number) =>
      facts(drawn, {
        tests,
        computers: [macA, macB],
        at: TOLD_AT + later,
        accounts: [{ computer: macA, accounts: [] }],
      });
    const fresh = at(15 * MINUTE - 1);
    expect([fresh.home.stale, fresh.home.note, fresh.locked.label]).toEqual([
      false,
      null,
      "waiting",
    ]);
    const old = at(15 * MINUTE);
    expect(old.home).toMatchObject({
      stale: true,
      note: "as of 14:02",
      short: "as of 14:02",
      foot: "2 more coding · as of 14:02",
    });
    expect(old.locked).toMatchObject({ stale: true, label: "14:02", notes: ["as of 14:02"] });
    expect(old.locked.rows).toHaveLength(2);
    expect(old.usage).toMatchObject({ stale: true, note: "as of 14:02" });
    expect(at(DAY).home.note).toBe("as of 12-29 14:02");
  });
});

describe("a locked phone", () => {
  it.each([
    [{ ...signOff }, "Your check"],
    [{ ...signOff, signoff: "prod-smoke-pass" }, "Your check"],
    [{ ...signOff, signoff: "push-confirm" }, "Confirm the push"],
    [{ ...signOff, signoff: "test-ok", minutes: 2 }, "Your check"],
    [{ ...signOff, signoff: "go-live" }, "Put it live"],
    [{ ...signOff, signoff: null }, "Your answer"],
    [{ ...signOff, signoff: null, request: "command" }, "Allow a command"],
    [ask, "Your answer"],
    [{ kind: "merge", pullRequest: 12, stage: 9, files: 1, lines: 1 }, "Merge"],
    [{ kind: "mergeBlocked", pullRequest: 12, reason: "buildsOn", on: 11 }, "Can’t merge yet"],
    [{ kind: "stage", stage: 7, stageLabel: null, failed: false, note: null }, "Start the test"],
    [
      {
        kind: "stage",
        stage: 11,
        stageLabel: null,
        failed: false,
        note: null,
        look: { what: SECRET },
      },
      "Your look",
    ],
  ] satisfies ReadonlyArray<readonly [HarnessNextStep, string]>)(
    "says what the step %j needs: %s",
    (step, words) => {
      expect(facts([chat("ABC-1", step)]).locked.rows).toEqual([
        { code: "ABC-1", words, waits: true },
      ]);
    },
  );

  it("gets ticket codes and fixed words, never a title, question, client or computer", () => {
    const secret = SECRET;
    const steps: ReadonlyArray<HarnessNextStep> = [
      ...(["questions", "command", "secret", "settings", "action", "guest"] as const).map(
        (request) => ({ kind: "request", request, questions: 2, signoff: null }) as const,
      ),
      signOff,
      { ...signOff, signoff: "prod-smoke-pass" },
      { ...signOff, signoff: "push-confirm" },
      { ...signOff, signoff: "test-ok", minutes: 2 },
      { ...signOff, signoff: "go-live" },
      { kind: "stuck", reason: secret },
      { kind: "ask", ask: secret, recap: secret, actions: [secret], canMerge: true },
      { kind: "merge", pullRequest: 12, stage: 9, files: 1, lines: 1 },
      ...(["conflicts", "checks", "buildsOn", "mergedBase"] as const).map(
        (reason) =>
          ({
            kind: "mergeBlocked",
            pullRequest: 12,
            reason,
            on: reason === "buildsOn" ? 11 : null,
          }) as const,
      ),
      { kind: "unblock", reason: secret },
      ...[1, 5, 7, 8, 9, 11].map(
        (stage) =>
          ({ kind: "stage", stage, stageLabel: secret, failed: true, note: secret }) as const,
      ),
      { kind: "working", plan: { step: 1, of: 2, name: secret } },
      { kind: "units", titles: [secret] },
      { kind: "held", reason: "limit" },
      { kind: "unread", ticket: secret, failed: true },
      { kind: "none", recap: secret, reportsTo: secret },
    ];
    const computers = [
      { ...macA, name: secret },
      { ...macB, name: secret, answer: "off" as const },
    ];
    for (const step of steps) {
      const untitled = chatShell("ABC-1", { title: secret });
      for (const [shell, at] of [
        chat("ABC-1", step, { title: secret }),
        [untitled, chatStep("ABC-1", step)] as const,
      ]) {
        for (const later of [0, DAY]) {
          const { locked, home } = facts([[shell, at]], {
            computers,
            at: TOLD_AT + later,
            tests: [testAt("ABC-1", "testing", ["passed"], { minutes: 2 })],
            accounts: [{ computer: computers[0]!, accounts: [account(secret, 0.5)] }],
          });
          expect(JSON.stringify(locked)).not.toContain(secret);
          // The words are the same on the home screen, where only the title is marked private.
          expect(home.rows.map((row) => [row.code, row.words, row.full]).join()).not.toContain(
            secret,
          );
          expect(locked.rows.every((row) => row.words !== "" && !/\d{2}/u.test(row.words))).toBe(
            true,
          );
        }
      }
    }
  });
});

const account = (
  label: string,
  fiveHour: number | null,
  rest: Partial<HarnessAccountView> & { readonly sevenDay?: number } = {},
): HarnessAccountView => {
  const { sevenDay = 0, ...view } = rest;
  const window = (utilization: number) => ({ utilization, resetsAt: TOLD_AT / 1000 + 3600 });
  return {
    id: label,
    label,
    kind: "signedIn",
    reservedFor: null,
    identity: { email: `${label}@example.test`, organizationId: null },
    meter: {
      fiveHour: fiveHour === null ? null : window(fiveHour),
      sevenDay: fiveHour === null ? null : window(sevenDay),
      status: "usable",
      updatedAt: 1,
    },
    ...view,
  };
};

describe("the tests a locked phone follows", () => {
  const follow = (testList: ReadonlyArray<TestAt>, later = 0, chats: ReadonlyArray<Chat> = drawn) =>
    followedTests(
      { shells: chats.map(([shell]) => shell), tests: testList, at: TOLD_AT + later },
      (iso) => iso.slice(11, 16),
      mSource,
    );

  it("are the two newest, with what is done, how far and for how long", () => {
    const testing = testAt("ABC-680", "testing", ["passed", "passed", "passed", "testing"]);
    const fixing = testAt("ABC-071", "fixing", ["passed", "fixing"], {
      startedAt: minutesAgo(5),
      tries: 1,
    });
    const oldest = testAt("ABC-074", "testing", ["testing"], { startedAt: minutesAgo(20) });
    expect(follow([oldest, testing, fixing])).toMatchObject([
      {
        facts: {
          code: "ABC-071",
          words: "Fixing, try 1",
          beside: "1 of 2 · 5 min",
          tone: "fixing",
        },
      },
      {
        chat: { environmentId: MAC_A, threadId: "ABC-680" },
        facts: {
          code: "ABC-680",
          words: "Testing",
          beside: "4 of 4 · 9 min",
          bar: ["passed", "passed", "passed", "now"],
        },
      },
    ]);
  });

  it("ask for the owner's check, and are over once it is answered", () => {
    const ready = (asks?: "test-ok" | "go-live") =>
      testAt("ABC-330", "ready", ["passed", "passed"], { minutes: 2, ...(asks && { asks }) });
    expect(follow([ready("test-ok")])[0]).toMatchObject({
      chat: { threadId: "ABC-330" },
      facts: { words: "Your check, 2 min", beside: "2 of 2", tone: "passed" },
    });
    expect(follow([ready("go-live")])[0]?.facts.words).toBe("Put it live");
    expect(follow([ready()])).toEqual([]);
    for (const state of [
      "accepted",
      "notRight",
      "live",
      "liveOwed",
      "liveBad",
      "stopped",
    ] as const) {
      expect(follow([testAt("ABC-330", state, ["passed"])])).toEqual([]);
    }
  });

  it("are followed until 15 minutes after the last news, and say then from when it is", () => {
    const test = testAt("ABC-680", "testing", ["testing"], { updatedAt: minutesAgo(0) });
    expect(follow([test])[0]).toMatchObject({
      oldAt: TOLD_AT + 15 * MINUTE,
      facts: { asOf: "as of 14:02" },
    });
    expect(follow([test], 15 * MINUTE - 1)).toHaveLength(1);
    expect(follow([test], 15 * MINUTE)).toEqual([]);
    // The question is news too.
    const asked = testAt("ABC-330", "ready", ["passed"], {
      asks: "test-ok",
      updatedAt: minutesAgo(20),
    });
    expect(follow([asked])[0]?.oldAt).toBe(TOLD_AT + 14 * MINUTE);
  });

  it("are another one for another run or computer, and none for a newer version's record", () => {
    const keys = [
      testAt("ABC-680", "testing", ["testing"]),
      testAt("ABC-680", "testing", ["testing"], { run: "89abcdef" }),
      testAt("ABC-680", "testing", ["testing"], { on: MAC_B }),
    ].map((test) => follow([test])[0]?.key);
    expect(new Set(keys).size).toBe(3);
    const newer = { ...testAt("ABC-680", "testing", []).test, record: null };
    expect(follow([{ environmentId: MAC_A, test: newer }])).toEqual([]);
  });

  it("open the ticket's own chat, or none that is not there", () => {
    const [shell, step] = chat("ABC-680", working);
    const archived: Chat = [{ ...shell, archivedAt: minutesAgo(1) }, step];
    const test = testAt("ABC-680", "testing", ["testing"]);
    expect(follow([test], 0, [archived])[0]?.chat).toBeNull();
    expect(follow([{ ...test, environmentId: MAC_B }])[0]).toMatchObject({
      environmentId: MAC_B,
      chat: null,
    });
  });

  it("never carry a title, question, client or computer", () => {
    const list = [
      testAt("ABC-330", "ready", ["passed"], { asks: "test-ok", minutes: 2 }),
      testAt("ABC-680", "fixing", ["fixing"]),
    ];
    const followed = follow(list, 0, [chat("ABC-330", ask, { title: SECRET })]);
    expect(followed).toHaveLength(2);
    expect(JSON.stringify(followed)).not.toContain(SECRET);
  });
});

describe("Claude usage", () => {
  const usage = (...lists: ReadonlyArray<ReadonlyArray<HarnessAccountView>>) =>
    facts([], {
      computers: [macA, macB],
      accounts: lists.map((accounts, index) => ({ computer: [macA, macB][index]!, accounts })),
    }).usage.accounts;

  it("shows of each account the limit that stops it first", () => {
    expect(usage([account("Main", 0.62), account("Spare", 0.1, { sevenDay: 0.18 })])).toEqual([
      { label: "Main", percent: 62, value: "62%" },
      { label: "Spare", percent: 18, value: "18%" },
    ]);
  });

  it("keeps the two fullest of more, in their own order", () => {
    expect(
      usage([account("Main", 0.1), account("Spare", 0.4), account("Third", 0.9)]).map(
        ({ label }) => label,
      ),
    ).toEqual(["Spare", "Third"]);
  });

  it("shows an account of two computers once, and tells two of the same name apart", () => {
    const main = account("Main", 0.2);
    const later = account("Main", 0.3, {
      meter: { ...account("Main", 0.3).meter, updatedAt: 2 },
    });
    expect(usage([later], [main])).toEqual([{ label: "Main", percent: 30, value: "30%" }]);
    expect(usage([main], [later])).toEqual([{ label: "Main", percent: 30, value: "30%" }]);
    const other = account("Main", 0.5, {
      identity: { email: "other@example.test", organizationId: null },
    });
    expect(usage([main], [other]).map(({ label }) => label)).toEqual([
      "Main, Mac A",
      "Main, Mac B",
    ]);
  });

  it("says so when an account is signed out or was not measured", () => {
    expect(
      usage([
        account("Main", 0.2, { meter: { ...account("", 0.2).meter, status: "needsSignIn" } }),
        account("Spare", null),
      ]),
    ).toEqual([
      { label: "Main", percent: null, value: "Signed out" },
      { label: "Spare", percent: null, value: "–" },
    ]);
    // Nobody confirmed it: it runs nothing.
    expect(usage([account("New", 0.2, { id: "login-1", identity: null })])).toEqual([]);
  });

  it("names the computers whose accounts it can't know, and says when there is none", () => {
    const { usage: shown } = facts([], {
      computers: [macA, { ...macB, answer: "off" }],
      accounts: [{ computer: macA, accounts: [account("Main", 0.2)] }],
    });
    expect(shown).toMatchObject({ title: "Claude usage", note: "Mac B is off" });
    // It told its chats, but not its accounts.
    const untold = facts([], {
      computers: [macA, macB],
      accounts: [
        { computer: macA, accounts: [account("Main", 0.2)] },
        { computer: macB, accounts: null },
      ],
    });
    expect(untold.usage).toMatchObject({ title: "Claude usage", note: "Mac B did not answer" });
    expect(untold.home.note).toBeNull();
    // An unread ticket says nothing about an account.
    expect(facts([], { computers: [{ ...macA, answer: "partial" }] }).usage).toMatchObject({
      title: "No Claude account to show",
      note: null,
    });
  });
});
