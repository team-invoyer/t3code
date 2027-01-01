import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EventId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_SETTINGS_PENDING_ERROR_CODE,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";
import {
  type HarnessChatStep,
  type HarnessNextStep,
  isOwnersStep,
} from "@t3tools/contracts/harnessSessions";
import { ACCOUNTS_DRY_TOPIC } from "@t3tools/contracts/harnessWaiting";
import { TicketError } from "@t3tools/contracts/tickets";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { temporaryHome, testHome } from "../accounts/testHome.testkit.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import * as AskedQuestions from "../questions/askedQuestions.testkit.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { TicketService, type TicketReading } from "../tickets/TicketService.ts";
import { CutRuns } from "../units/CutRuns.ts";
import { pushNoticeTopic } from "../units/HarnessEngine.ts";
import {
  layer as ownerNoticesLayer,
  type OwnerNotice,
  OwnerNotices,
} from "../waiting/OwnerNotices.ts";
import * as HeldAnswers from "../tests/HeldAnswers.ts";
import { checksFailed, notLiveNote } from "../tests/notLive.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { type LiveStep, LiveSteps } from "../tests/LiveSteps.ts";
import { liveThreadId } from "../tests/liveThread.ts";
import { testRecord, testsFolder, writeRecord } from "../tests/testRecord.testkit.ts";
import { makeTestStore, TestStore } from "../tests/TestStore.ts";
import { chatSteps, type Known, layer, NextSteps } from "./NextSteps.ts";

const projectId = ProjectId.make("project:steps");
const TREE = "aaaaaaaaaaaa1111111111111111111111111111";
const minute = (at: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 9, at));
const iso = (at: number) => DateTime.formatIso(minute(at));
const NOW = DateTime.toEpochMillis(minute(59));

const issues = (code: string) => [
  invoyerIssueLink({ code, projectId, createdBy: "user", linkedAt: "2026-12-22T09:00:00.000Z" }),
];

function shell(
  id: string,
  {
    code,
    parent,
    lineage,
    at = 0,
    ...rest
  }: Omit<Partial<OrchestrationV2ThreadShell>, "lineage"> & {
    readonly code?: string;
    readonly parent?: string;
    readonly lineage?: Partial<OrchestrationV2ThreadShell["lineage"]>;
    readonly at?: number;
  } = {},
): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make(id),
    projectId,
    title: id,
    creationSource: "mcp",
    issues: code === undefined ? [] : issues(code),
    pullRequests: [],
    lineage: {
      rootThreadId: ThreadId.make(parent ?? id),
      parentThreadId: parent === undefined ? null : ThreadId.make(parent),
      relationshipToParent: parent === undefined ? null : "subagent",
      ...lineage,
    },
    status: "completed",
    activeRunId: null,
    latestRunId: RunId.make(`${id}-run`),
    latestRunCompletedAt: minute(at),
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    createdAt: minute(at),
    updatedAt: minute(at),
    archivedAt: null,
    deletedAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    ...rest,
  } as unknown as OrchestrationV2ThreadShell;
}

const running = (at = 0) =>
  ({
    status: "running",
    activeRunId: RunId.make("live"),
    activityRunStatus: "running",
    activityRunStartedAt: minute(at),
  }) as const;
const asks = (kind: "user_input" | "command", at = 0) => ({
  pendingRuntimeRequest: { id: `ask-${at}`, kind, createdAt: minute(at) } as never,
});
const wrapUp = (at: number, ask: string | null = "Start the test now?") => ({
  plan: null,
  wrapUp: {
    ask,
    recap: "Coding is done.",
    actions: ["Start test"],
    finished: true,
    at: DateTime.toEpochMillis(minute(at)),
  },
});
const pullRequest = (snapshot: object = {}) => ({
  pullRequests: [
    {
      number: 1,
      host: "github.com",
      repository: "team/app",
      source: "agent",
      snapshot: { state: "open", isDraft: false, mergeability: "mergeable", ...snapshot },
    },
  ] as never,
});

const stepsOf = (shells: ReadonlyArray<OrchestrationV2ThreadShell>, known: Partial<Known> = {}) => [
  ...chatSteps(
    {
      shells: new Map(shells.map((entry) => [entry.id, entry])),
      turns: new Map(),
      asked: new Map(),
      tickets: new Map([["JKLM-1", { stage: 8, stageLabel: "In testing", blockedReason: null }]]),
      unreadable: new Set(),
      settings: new Set(),
      notices: [],
      live: new Map(),
      tested: new Map(),
      held: new Map(),
      holds: () => false,
      ...known,
    },
    NOW,
  ),
];
/** Each chat's kind of step, or `aside`. */
const kinds = (...input: Parameters<typeof stepsOf>) =>
  Object.fromEntries(
    stepsOf(...input).map(([id, chat]) => [
      id,
      chat.asideUntil === null ? chat.step.kind : "aside",
    ]),
  );

const LAYERS = [
  { number: 1, headBranch: "greet-check", baseBranch: "main" },
  { number: 2, headBranch: "greet-two", baseBranch: "greet-check" },
] as const;
type Layer = Partial<(typeof LAYERS)[number]> & { readonly state?: string };

/** The owner's two chats: pull request 2 goes into the branch of 1, and T3 linked both to both. */
const stackedChats = (
  options: {
    readonly first?: Omit<Layer, "baseBranch">;
    readonly second?: { readonly baseBranch?: string };
    /** Without it the host stacks nothing, so each chat has only its own. */
    readonly native?: boolean;
    /** The first chat is archived, and T3 has not linked its pull request to the second yet. */
    readonly alone?: boolean;
    readonly reversed?: boolean;
  } = {},
) => {
  const layers = [
    { ...LAYERS[0], state: "open", ...options.first },
    { ...LAYERS[1], state: "open", ...options.second },
  ];
  const link = ({ number, ...snapshot }: (typeof layers)[number], source: string) => ({
    number,
    host: "github.com",
    repository: "team/app",
    source,
    linkedAt: "2026-12-22T09:00:00Z",
    snapshot: {
      isDraft: false,
      mergeability: "mergeable",
      syncedAt: "2026-12-22T09:00:00Z",
      ...snapshot,
    },
    stack: options.native === false ? null : { kind: "native", number: 3, base: "main", layers },
  });
  const chat = (code: string, own: number) => {
    const links = [
      link(layers[own]!, "created"),
      ...(options.native === false || options.alone === true
        ? []
        : [link(layers[1 - own]!, "stack")]),
    ];
    return shell(code, {
      code,
      pullRequests: (options.reversed === true ? links.toReversed() : links) as never,
    });
  };
  const steps = stepsOf(
    [...(options.alone === true ? [] : [chat("JKLM-598", 0)]), chat("JKLM-598-1", 1)],
    {
      tickets: new Map(
        ["JKLM-598", "JKLM-598-1"].map((code) => [
          code,
          { stage: 9, stageLabel: null, blockedReason: null },
        ]),
      ),
    },
  );
  return steps.map(([, { step }]) =>
    step.kind === "merge"
      ? `merge ${step.pullRequest}`
      : step.kind === "mergeBlocked"
        ? `${step.pullRequest} ${step.reason} ${step.on}`
        : step.kind,
  );
};

describe("chatSteps", () => {
  it.each([{ reversed: false }, { reversed: true }])(
    "each chat has its own pull request of a stack, and the upper one waits (%o)",
    ({ reversed }) => {
      assert.deepStrictEqual(stackedChats({ reversed }), ["merge 1", "2 buildsOn 1"]);
      // Pull request 1 is merged, and GitHub pointed 2 at main.
      const first = { state: "merged" };
      assert.deepStrictEqual(stackedChats({ reversed, first, second: { baseBranch: "main" } }), [
        "stage",
        "merge 2",
      ]);
      // It did not: merging 2 would end in a branch that never reaches main again.
      assert.deepStrictEqual(stackedChats({ reversed, first }), ["stage", "2 mergedBase null"]);
    },
  );

  it("a merge lands every open layer below, so those count whatever their branches say", () => {
    const second = { baseBranch: "main" };
    assert.deepStrictEqual(stackedChats({ second }), ["merge 1", "2 buildsOn 1"]);
    const first = { state: "merged" };
    assert.deepStrictEqual(stackedChats({ first, second, alone: true }), ["merge 2"]);
  });

  it("a pull request waits for the one it goes into without a stack too", () => {
    const native = false;
    assert.deepStrictEqual(stackedChats({ native }), ["merge 1", "2 buildsOn 1"]);
    assert.deepStrictEqual(stackedChats({ native, first: { state: "merged" } }), [
      "stage",
      "2 mergedBase null",
    ]);
    // A closed one holds nothing up, nor does a fork's branch that is called main as well.
    assert.deepStrictEqual(stackedChats({ native, first: { state: "closed" } })[1], "merge 2");
    assert.deepStrictEqual(
      stackedChats({
        native,
        first: { headBranch: "main" as never },
        second: { baseBranch: "main" },
      })[1],
      "merge 2",
    );
  });

  it("a chat with only another's pull requests has none of its own", () => {
    const linked = (source: string, number = 1) => ({
      ...(pullRequest().pullRequests as ReadonlyArray<object>)[0],
      source,
      number,
    });
    const step = (...links: ReadonlyArray<object>) => {
      const [chat] = stepsOf([shell("coord", { code: "JKLM-1", pullRequests: links as never })]);
      const { step: next } = chat![1];
      return next.kind === "merge" ? next.pullRequest : next.kind;
    };
    assert.strictEqual(step(linked("stack")), "stage");
    assert.strictEqual(step(linked("stack-dismissed")), "stage");
    assert.strictEqual(step(linked("agent")), 1);
    // What its agent only linked or watches comes after what the chat made or the owner linked.
    assert.strictEqual(step(linked("created"), linked("agent", 7)), 1);
    assert.strictEqual(step(linked("manual"), linked("agent", 7)), 1);
    assert.strictEqual(step(linked("created"), linked("created", 7)), 7);
    // Of two that build on each other the lower one goes first, then the other.
    const chain = (state: string, baseBranch: string) => [
      {
        ...linked("created"),
        snapshot: { state, headBranch: "a", baseBranch: "main", syncedAt: "1" },
      },
      {
        ...linked("created", 2),
        snapshot: { state: "open", headBranch: "b", baseBranch, syncedAt: "1" },
      },
    ];
    assert.strictEqual(step(...chain("open", "a")), 1);
    assert.strictEqual(step(...chain("merged", "main")), 2);
  });

  it("a second chat on a ticket never hides the first one's question or pull request", () => {
    const first = (extra: object = {}) => shell("first", { code: "JKLM-1", at: 1, ...extra });
    const second = (extra: object = {}) => shell("second", { code: "JKLM-1", at: 5, ...extra });
    const turns = new Map([["first", wrapUp(1)]]);
    assert.deepStrictEqual(kinds([first(), second()], { turns }), {
      first: "ask",
      second: "stage",
    });
    assert.deepStrictEqual(kinds([first(asks("user_input", 1)), second(running())]), {
      first: "request",
      second: "working",
    });
    assert.deepStrictEqual(kinds([first(pullRequest()), second()]), {
      first: "merge",
      second: "stage",
    });
    assert.deepStrictEqual(kinds([first(pullRequest({ checksState: "failing" })), second()]), {
      first: "mergeBlocked",
      second: "stage",
    });
    // Nor does one that is on another ticket or on none, which could not merge it.
    const visitor = (extra: object = {}) => shell("visitor", { at: 6, ...pullRequest(), ...extra });
    assert.deepStrictEqual(kinds([first(pullRequest()), visitor()]), {
      first: "merge",
      visitor: "none",
    });
    assert.deepStrictEqual(kinds([first(pullRequest()), visitor({ code: "JKLM-2" })]), {
      first: "merge",
      visitor: "unread",
    });
    // A chat that only reviews the pull request offers no merge of it.
    const reviewed = {
      pullRequests: (pullRequest().pullRequests as ReadonlyArray<object>).map((link) => ({
        ...link,
        source: "agent",
        reviewTarget: true,
      })),
    };
    assert.deepStrictEqual(kinds([first(pullRequest()), second(reviewed)]), {
      first: "merge",
      second: "stage",
    });
    // What only the ticket's stage says stands once, in the chat that was active last.
    assert.deepStrictEqual(kinds([first(), second()]), { first: "none", second: "stage" });
    for (const active of [
      { latestRunCompletedAt: minute(9) },
      { latestUserAuthoredMessageAt: minute(9) },
      { latestRunRequestedAt: minute(9) },
    ]) {
      assert.deepStrictEqual(kinds([first(active), second()]), { first: "stage", second: "none" });
    }
    // So does a pull request that both chats have.
    assert.deepStrictEqual(kinds([first(pullRequest()), second(pullRequest())]), {
      first: "none",
      second: "merge",
    });
  });

  it("a coordinator that moved to another account waits for the sub-sessions it left", () => {
    const shells = [
      shell("old", { code: "JKLM-1", at: 1 }),
      shell("unit", { code: "JKLM-1", parent: "old", at: 2, ...running() }),
      shell("new", { code: "JKLM-1", at: 5 }),
    ];
    assert.deepStrictEqual(kinds(shells), { old: "units", unit: "working", new: "units" });
  });

  it("a sub-session on hold still keeps its coordinator waiting; one that ended does not", () => {
    const shells = [
      shell("coord", { code: "JKLM-1" }),
      shell("unit", { parent: "coord", status: "failed" }),
    ];
    assert.deepStrictEqual(kinds(shells, { holds: ({ id }) => id === "unit" }), {
      coord: "units",
      unit: "held",
    });
    assert.deepStrictEqual(kinds(shells), { coord: "stage", unit: "none" });
  });

  describe("a chat that ended its turn while its own work goes on", () => {
    const TESTS = { taskId: "bash-1", kind: "command", description: "Run the tests" } as const;
    const work = (...tasks: ReadonlyArray<object>) => ({ pendingBackgroundTasks: tasks as never });
    const ticketAt6 = {
      tickets: new Map([
        ["JKLM-1", { stage: 6, stageLabel: "In development", blockedReason: null }],
      ]),
    };
    type States = Array<"completed" | "in_progress" | "pending">;
    const turn = (...states: States) => ({
      plan: {
        items: states.map((status, index) => ({ content: `Step ${index + 1}`, status })),
        at: DateTime.toEpochMillis(minute(1)),
      },
      wrapUp: null,
    });
    const at = (unit: object, known: Partial<Known> = {}) =>
      kinds(
        [shell("coord", { code: "JKLM-1" }), shell("unit", { parent: "coord", at: 30, ...unit })],
        { ...ticketAt6, ...known },
      );

    it("works, and its coordinator waits for it instead of for the owner", () => {
      const marked = { ...TESTS, awaited: true };
      assert.deepStrictEqual(at(work(marked)), { coord: "units", unit: "working" });
      assert.deepStrictEqual(kinds([shell("coord", { code: "JKLM-1", ...work(marked) })]), {
        coord: "working",
      });
      // Nothing runs any more: the owner goes on with it.
      assert.deepStrictEqual(at({}), { coord: "stage", unit: "none" });
    });

    it("an unmarked command counts for an hour, and only while the task list is open", () => {
      const turns = (...states: States) => ({
        turns: new Map([["unit", turn(...states)]]),
      });
      const open = turns("completed", "in_progress");
      assert.deepStrictEqual(at(work(TESTS), open), { coord: "units", unit: "working" });
      assert.deepStrictEqual(at({ ...work(TESTS), at: -2 }, open), {
        coord: "stage",
        unit: "none",
      });
      assert.deepStrictEqual(at(work(TESTS), turns("completed")), { coord: "stage", unit: "none" });
      assert.deepStrictEqual(at(work(TESTS)), { coord: "stage", unit: "none" });
    });

    it("one that failed, was stopped or needs the owner does not work", () => {
      const marked = { ...TESTS, awaited: true };
      for (const status of ["failed", "interrupted", "cancelled"] as const) {
        assert.strictEqual(at({ ...work(marked), status }).coord, "stage");
      }
      const signIn = { ...marked, needsUserAction: true };
      assert.deepStrictEqual(at(work(signIn)), { coord: "request", unit: "none" });
    });

    it("a sub-session counts by what it does, not by the coordinator's own note of it", () => {
      const note = { taskId: "task-1", kind: "subagent", childThreadId: "unit" };
      const coordinator = shell("coord", { code: "JKLM-1", ...work(note) });
      const unit = shell("unit", { parent: "coord" });
      assert.strictEqual(kinds([coordinator, unit]).coord, "stage");
      assert.strictEqual(kinds([coordinator]).coord, "stage");
      // Claude's own subagent has no step of its own.
      const own = shell("unit", { parent: "coord", creationSource: "provider" });
      assert.strictEqual(kinds([coordinator, own]).coord, "working");
    });

    it("never hides a question, a merge or a blocked ticket", () => {
      const marked = { ...TESTS, awaited: true };
      // A server a sub-session left running says nothing about the question of its coordinator.
      const both = (unit: object, coord: object = wrapUp(1)) =>
        at(unit, {
          turns: new Map([
            ["coord", coord as never],
            ["unit", turn("completed", "in_progress")],
          ]),
        }).coord;
      assert.strictEqual(both(work(TESTS)), "ask");
      assert.strictEqual(both(work(TESTS), wrapUp(1, null)), "units");
      assert.strictEqual(both(running(30)), "units");
      const watch = {
        ...marked,
        taskId: "pull-request-watch:github.com/team/app#1",
        kind: "monitor",
      };
      const chat = (rest: object, known: Partial<Known> = {}) =>
        kinds([shell("coord", { code: "JKLM-1", ...rest })], known).coord;
      const asked = { turns: new Map([["coord", wrapUp(1)]]) };
      assert.strictEqual(chat(work(marked), asked), "ask");
      assert.strictEqual(chat({ ...work(watch), ...pullRequest() }), "merge");
      assert.strictEqual(chat(work(watch)), "working");
      const blocked = { stage: 13, stageLabel: "Blocked", blockedReason: "A key is missing" };
      assert.strictEqual(
        chat(work(marked), { tickets: new Map([["JKLM-1", blocked]]) }),
        "unblock",
      );
    });
  });

  it("an approval one of Claude's own subagents asks for waits in the chat that shows it", () => {
    const shells = [
      shell("coord", { code: "JKLM-1", ...running() }),
      shell("native", { parent: "coord", creationSource: "provider", ...asks("command") }),
      shell("side", { parent: "coord", lineage: { relationshipToParent: "fork", sideChat: true } }),
    ];
    assert.deepStrictEqual(kinds(shells), { coord: "request" });
  });

  it("the approvals of its sub-sessions are the ticket's chat's, the longest wait first", () => {
    const shells = [
      shell("coord", { code: "JKLM-1" }),
      shell("cart", { parent: "coord", ...running(), ...asks("command", 5) }),
      shell("menu", { parent: "coord", ...running() }),
      // One of Claude's own subagents below the sub-session: the answer goes to it.
      shell("menu-helper", {
        parent: "menu",
        creationSource: "provider",
        ...running(),
        ...asks("command", 3),
      }),
    ];
    const steps = Object.fromEntries(stepsOf(shells));
    assert.deepStrictEqual(steps.coord, {
      threadId: "coord",
      since: iso(3),
      asideUntil: null,
      step: {
        kind: "request",
        request: "command",
        questions: 2,
        signoff: null,
        from: { threadId: "menu", title: "menu" },
        others: 1,
      },
      approvals: [
        {
          threadId: "menu-helper",
          requestId: "ask-3",
          session: { threadId: "menu", title: "menu" },
          since: iso(3),
        },
        {
          threadId: "cart",
          requestId: "ask-5",
          session: { threadId: "cart", title: "cart" },
          since: iso(5),
        },
      ],
      stage: 8,
    });
    for (const id of ["cart", "menu"]) {
      assert.strictEqual(steps[id]!.step.kind, "working");
      assert.strictEqual(steps[id]!.asksIn, "coord");
      assert.isFalse("approvals" in steps[id]!);
    }
    // The menu asks through two threads: it is one sub-session, and the cart the only other one.
    const twice = Object.fromEntries(
      stepsOf(
        shells.map((entry) =>
          entry.id === "menu"
            ? shell("menu", { parent: "coord", ...running(), ...asks("command", 4) })
            : entry,
        ),
      ),
    );
    assert.deepInclude(twice.coord!.step, { questions: 3, others: 1 });
    // Answered or stopped, one card goes and the other stays.
    const rest = Object.fromEntries(
      stepsOf(
        shells.map((entry) => (entry.id === "cart" ? shell("cart", { parent: "coord" }) : entry)),
      ),
    );
    assert.deepStrictEqual(
      rest.coord!.approvals?.map(({ threadId }) => threadId),
      ["menu-helper"],
    );
    assert.isFalse("others" in rest.coord!.step);
    const none = Object.fromEntries(stepsOf([shells[0]!, shells[2]!]));
    assert.strictEqual(none.coord!.step.kind, "units");
    assert.isFalse("approvals" in none.coord!);
  });

  it("the ticket's chat asks for itself first, and works on beside its sub-sessions' cards", () => {
    const unit = shell("unit", { parent: "coord", ...running(), ...asks("command", 1) });
    const coord = (rest: object) =>
      Object.fromEntries(stepsOf([shell("coord", { code: "JKLM-1", ...rest }), unit])).coord!;
    const own = coord({ ...running(), ...asks("user_input", 9) });
    assert.deepInclude(own.step, { kind: "request", request: "questions" });
    assert.isFalse("from" in own.step);
    assert.strictEqual(own.since, iso(9));
    assert.lengthOf(own.approvals!, 1);
    assert.deepInclude(coord(running()).step, { kind: "request", request: "command" });
    // Put aside before it was asked for, the chat comes back.
    const later = {
      snoozedAt: minute(0),
      snoozedUntil: DateTime.makeUnsafe("2026-12-23T08:00:00.000Z"),
    };
    assert.isNull(coord(later).asideUntil);
    assert.isNotNull(coord({ ...later, snoozedAt: minute(2) }).asideUntil);
  });

  it("a sub-session's approval follows its ticket to the chat that carries it now", () => {
    const unit = shell("unit", { parent: "old", ...running(), ...asks("command", 6) });
    const old = shell("old", { code: "JKLM-1", at: 1 });
    const moved = Object.fromEntries(stepsOf([old, unit, shell("new", { code: "JKLM-1", at: 5 })]));
    assert.strictEqual(moved.new!.step.kind, "request");
    assert.lengthOf(moved.new!.approvals!, 1);
    assert.strictEqual(moved.old!.step.kind, "units");
    assert.isFalse("approvals" in moved.old!);
    assert.strictEqual(moved.unit!.asksIn, "new");
    // The old one is archived: the ticket is known from the sub-session itself then.
    const own = shell("unit", { code: "JKLM-1", parent: "old", ...running(), ...asks("command") });
    const archived = Object.fromEntries(stepsOf([own, shell("new", { code: "JKLM-1", at: 5 })]));
    assert.strictEqual(archived.unit!.asksIn, "new");
    // Without any chat of its ticket it asks itself, or nobody would.
    const alone = Object.fromEntries(stepsOf([own]));
    assert.strictEqual(alone.unit!.step.kind, "request");
    assert.isFalse("asksIn" in alone.unit!);
  });

  it("whatever else a sub-session needs from the owner is its ticket's chat's too", () => {
    const steps = (rest: object, known: Partial<Known> = {}) => {
      const shells = [
        shell("coord", { code: "JKLM-1" }),
        shell("unit", { parent: "coord", ...rest }),
      ];
      const { coord, unit } = Object.fromEntries(stepsOf(shells, known));
      assert.isFalse("approvals" in coord!, "no card to answer here");
      assert.isFalse(isOwnersStep(unit!.step), unit!.step.kind);
      return coord!;
    };
    const from = { threadId: "unit", title: "unit" };
    const secret = { id: "ask-4", kind: "user_input", userOnly: true, createdAt: minute(4) };
    assert.deepInclude(steps({ ...running(), pendingRuntimeRequest: secret as never }), {
      since: iso(4),
      step: { kind: "request", request: "secret", questions: 1, signoff: null, from },
    });
    assert.deepInclude(steps({}, { settings: new Set(["unit"]) }).step, {
      request: "settings",
      from,
    });
    const task = { taskId: "t", needsUserAction: true, needsUserActionAt: iso(7) };
    assert.deepInclude(steps({ pendingBackgroundTasks: [task] as never }), {
      since: iso(7),
      step: { kind: "request", request: "action", questions: 0, signoff: null, from },
    });
    const stuck = { id: "cut_stuck:unit", title: "", body: "Press Stop.", threadId: "unit" };
    assert.deepInclude(steps({}, { notices: [{ ...stuck, since: iso(8) }] }), {
      since: iso(8),
      step: { kind: "stuck", reason: "Press Stop.", from },
    });
  });

  it("every sub-session that asks says so itself, not only the one that has waited longest", () => {
    const stuck = { id: "cut_stuck:menu", title: "", body: "Press Stop.", threadId: "menu" };
    const steps = Object.fromEntries(
      stepsOf(
        [
          shell("coord", { code: "JKLM-1", ...running() }),
          shell("cart", { parent: "coord", ...running(), ...asks("user_input", 5) }),
          shell("menu", { parent: "coord", status: "failed" }),
          shell("quiet", { parent: "coord", ...running() }),
        ],
        {
          asked: new Map([["ask-5", { questions: 2, signoff: null, text: "Which list?" }]]),
          notices: [{ ...stuck, since: iso(8) }],
        },
      ),
    );
    const from = { threadId: "cart", title: "cart" };
    const question = { kind: "request", request: "questions", questions: 2, signoff: null, from };
    assert.deepStrictEqual(steps.cart!.asks, { step: question as never, text: "Which list?" });
    // The words are for the list alone: the ticket's chat has the card itself.
    assert.deepStrictEqual(steps.coord!.step, { ...question, others: 1 } as never);
    assert.strictEqual(steps.menu!.asks?.step.kind, "stuck");
    assert.isNull(steps.menu!.asks?.text);
    assert.isFalse("asks" in steps.quiet!);
    assert.isFalse("asks" in steps.coord!);
  });

  it("a chat says how many steps of its task list are finished, also once it is done", () => {
    const plan = (
      at: number,
      ...states: ReadonlyArray<"completed" | "in_progress" | "pending">
    ) => ({
      items: states.map((status, index) => ({ content: `Step ${index + 1}`, status })),
      at: DateTime.toEpochMillis(minute(at)),
    });
    const tasks = (turn: object, rest: object = {}) =>
      stepsOf([shell("unit", { parent: "coord", ...rest })], {
        turns: new Map([["unit", { plan: null, wrapUp: null, ...turn }]]),
      })[0]![1].tasks;
    const half = plan(1, "completed", "completed", "completed", "in_progress", "pending");
    assert.deepStrictEqual(tasks({ plan: half }, running()), { done: 3, of: 5 });
    assert.isUndefined(tasks({}, running()));
    // The wrap-up checks off the last step, unless it says that it is blocked.
    const { wrapUp: ended } = wrapUp(4, null);
    const last = plan(1, "completed", "completed", "in_progress");
    assert.deepStrictEqual(tasks({ plan: last, wrapUp: ended }), { done: 3, of: 3 });
    assert.deepStrictEqual(tasks({ plan: last, wrapUp: { ...ended, finished: false } }), {
      done: 2,
      of: 3,
    });
    // What the agent did not begin is not done.
    assert.deepStrictEqual(tasks({ plan: half, wrapUp: ended }), { done: 3, of: 5 });
    // The turn that wrapped up, or one its own work woke, still is at the last step.
    assert.deepStrictEqual(tasks({ plan: last, wrapUp: ended }, running(4)), { done: 2, of: 3 });
    // Asked again, it works without a list until it makes a new one.
    const asked = { ...running(5), latestUserAuthoredMessageAt: minute(5) };
    assert.isUndefined(tasks({ plan: last, wrapUp: ended }, asked));
    assert.deepStrictEqual(tasks({ plan: plan(6, "in_progress"), wrapUp: ended }, running(5)), {
      done: 0,
      of: 1,
    });
  });

  it("a chat that is done has no open task list, unless it works or its live version is broken", () => {
    const items = (["completed", "in_progress", "pending"] as const).map((status) => ({
      content: status,
      status,
    }));
    const turn = { plan: { items, at: DateTime.toEpochMillis(minute(1)) }, wrapUp: null };
    const standing = { stage: 12, stageLabel: "Verified live", blockedReason: null };
    const stopped = { computer: "Mac B", command: "npm run deploy" };
    const tasks = (known: object, rest: object = {}, unit: object = {}) => {
      const shells = [
        shell("coord", { code: "JKLM-1", ...rest }),
        shell("unit", { parent: "coord", ...unit }),
      ];
      return stepsOf(shells, {
        turns: new Map([["coord", turn]]),
        tickets: new Map([["JKLM-1", standing]]),
        ...known,
      })[0]![1].tasks;
    };
    const open = { done: 1, of: 3 };
    assert.isUndefined(tasks({}));
    const all = items.map((item) => ({ ...item, status: "completed" }));
    const finished = new Map([["coord", { ...turn, plan: { ...turn.plan, items: all } }]]);
    assert.deepStrictEqual(tasks({ turns: finished }), { done: 3, of: 3 });
    assert.deepStrictEqual(tasks({}, running()), open);
    assert.deepStrictEqual(tasks({}, {}, running()), open);
    assert.deepStrictEqual(
      tasks({ tickets: new Map([["JKLM-1", { ...standing, stage: 11 }]]) }),
      open,
    );
    const tested = { word: "goesLive", liveBad: null, notLive: null, commandsWait: false, stopped };
    assert.deepStrictEqual(tasks({ tested: new Map([["JKLM-1", tested]]) }), open);
  });

  it("a wrap-up leaves the steps open that its sub-session still works towards", () => {
    const items = Array.from({ length: 8 }, (_, index) => ({
      content: `Step ${index + 1}`,
      status: (["completed", "completed", "in_progress"] as const)[index] ?? ("pending" as const),
    }));
    const turn = (done: number) => ({
      plan: {
        items: items.map((item, index) =>
          index < done ? { ...item, status: "completed" as const } : item,
        ),
        at: DateTime.toEpochMillis(minute(1)),
      },
      wrapUp: wrapUp(4, null).wrapUp,
    });
    const coord = (known: ReturnType<typeof turn>, unit: object) =>
      stepsOf([shell("coord", { code: "JKLM-1" }), shell("unit", { parent: "coord", ...unit })], {
        turns: new Map([["coord", known]]),
      })[0]![1];
    assert.deepStrictEqual(coord(turn(2), running()).tasks, { done: 2, of: 8 });
    assert.deepStrictEqual(coord(turn(2), running()).step, {
      kind: "units",
      titles: ["unit"],
      plan: { step: 3, of: 8, name: "Step 3", next: "Step 4" },
    });
    assert.deepStrictEqual(coord(turn(2), {}).tasks, { done: 2, of: 8 });
    // At its last step too, nothing is done before the sub-session is.
    const atLast = turn(7);
    atLast.plan.items[7]!.status = "in_progress";
    assert.deepStrictEqual(coord(atLast, running()).tasks, { done: 7, of: 8 });
    assert.deepStrictEqual(coord(atLast, {}).tasks, { done: 8, of: 8 });
  });

  it("only the chat that carries a ticket says its stage", () => {
    const shells = [
      shell("old", { code: "JKLM-1", at: 1 }),
      shell("new", { code: "JKLM-1", at: 5 }),
      shell("unit", { code: "JKLM-1", parent: "new" }),
      shell("other", { code: "JKLM-2" }),
    ];
    assert.deepStrictEqual(
      stepsOf(shells).map(([id, chat]) => [id, chat.stage]),
      [
        ["old", undefined],
        ["new", 8],
        ["unit", undefined],
        ["other", undefined],
      ],
    );
  });

  it("a ticket that was live before shows the stage of its new pull request", () => {
    const standing = { stage: 12, stageLabel: "Verified live", blockedReason: null };
    const shells = [
      shell("new", { code: "JKLM-1", ...pullRequest() }),
      shell("done", { code: "JKLM-2" }),
    ];
    const known = {
      tickets: new Map([
        ["JKLM-1", standing],
        ["JKLM-2", standing],
      ]),
    };
    assert.deepStrictEqual(
      stepsOf(shells, known).map(([, { stage, step }]) => [stage, step.kind]),
      [
        [8, "stage"],
        [12, "done"],
      ],
    );
  });

  it("a live step's chat never carries its ticket, asks for itself and reports to the ticket", () => {
    const live = liveThreadId("1", false);
    const step = (over: object = {}) => shell(live, { code: "JKLM-1", at: 5, ...over });
    const fork = shell("fork", {
      code: "JKLM-1",
      at: 6,
      lineage: { rootThreadId: ThreadId.make(live), relationshipToParent: "fork" },
    });
    const own = shell("own", { code: "JKLM-1", at: 1, ...pullRequest() });
    for (const others of [[step()], [step(), fork]]) {
      const steps = new Map(stepsOf([own, ...others]));
      assert.strictEqual(steps.get("own")?.stage, 8);
      assert.strictEqual(steps.get("own")?.step.kind, "merge");
      assert.deepStrictEqual(steps.get(live)?.step, {
        kind: "none",
        recap: null,
        reportsTo: "JKLM-1",
      });
    }
    // Also where the ticket's own chat is on another computer: nothing here is about its stage.
    assert.deepStrictEqual(kinds([step(running())]), { [live]: "working" });
    const asking = new Map(stepsOf([own, step(asks("command", 7))]));
    assert.strictEqual(asking.get("own")?.step.kind, "merge");
    assert.strictEqual(asking.get(live)?.step.kind, "request");
    assert.isUndefined(asking.get(live)?.asksIn);
  });

  it("a question whose answer waits for checks is nobody's step until they are through", () => {
    const coord = shell("coord", { code: "JKLM-1", ...running(), ...asks("user_input", 3) });
    assert.deepStrictEqual(kinds([coord]), { coord: "request" });
    const steps = new Map(stepsOf([coord], { held: new Map([["ask-3", 7]]) }));
    assert.deepInclude(steps.get("coord")?.step, { kind: "none", waitsForChecks: 7 });
  });

  it("merging answers an older question, and a chat without its ticket has no step from it", () => {
    const turns = new Map([["coord", wrapUp(3)]]);
    const merged = pullRequest({ state: "merged", mergedAt: "2026-12-22T09:04:00Z" });
    assert.deepStrictEqual(kinds([shell("coord", { code: "JKLM-1", ...merged })], { turns }), {
      coord: "stage",
    });
    assert.deepStrictEqual(kinds([shell("coord", pullRequest())]), { coord: "none" });
  });

  it("Later puts a chat aside until anything new happens in it", () => {
    const later = {
      code: "JKLM-1",
      snoozedAt: minute(10),
      snoozedUntil: DateTime.makeUnsafe("2026-12-23T08:00:00.000Z"),
    };
    assert.deepStrictEqual(kinds([shell("coord", later)]), { coord: "aside" });
    const back = { coord: "stage" };
    assert.deepStrictEqual(
      kinds([shell("coord", { ...later, latestRunCompletedAt: minute(11) })]),
      back,
    );
    assert.deepStrictEqual(
      kinds([shell("coord", { ...later, latestUserAuthoredMessageAt: minute(11) })]),
      back,
    );
    assert.deepStrictEqual(kinds([shell("coord", { ...later, snoozedUntil: minute(58) })]), back);
    assert.deepStrictEqual(kinds([shell("coord", { ...later, ...asks("command", 11) })]), {
      coord: "request",
    });
    assert.deepStrictEqual(kinds([shell("coord", { ...later, ...asks("user_input", 11) })]), {
      coord: "request",
    });
    assert.deepStrictEqual(kinds([shell("coord", { ...later, ...asks("user_input", 9) })]), {
      coord: "aside",
    });
    // A question that Claude's own subagent asks, or that waits outside the app.
    const native = (at: number) =>
      shell("native", { parent: "coord", creationSource: "provider", ...asks("user_input", at) });
    assert.deepStrictEqual(kinds([shell("coord", later), native(11)]), { coord: "request" });
    assert.deepStrictEqual(kinds([shell("coord", later), native(9)]), { coord: "aside" });
    const signIn = (at: number) => ({
      pendingBackgroundTasks: [
        {
          taskId: "sign-in",
          kind: "command",
          needsUserAction: true,
          needsUserActionAt: DateTime.formatIso(minute(at)),
        },
      ] as never,
    });
    assert.deepStrictEqual(kinds([shell("coord", { ...later, ...signIn(11) })]), {
      coord: "request",
    });
    assert.deepStrictEqual(kinds([shell("coord", { ...later, ...signIn(9) })]), { coord: "aside" });
  });
});

const tool = (name: string, event: object) => ({
  type: "dynamic_tool" as const,
  toolName: name,
  input: {},
  output: { content: [{ type: "text", text: JSON.stringify({ ok: true, event }) }] },
});
const askWrapUp = (ask: string) =>
  tool(CCD_TOOL_NAMES.wrapUp, {
    type: "turn.wrapUp",
    recap: "Coding is done. The review found nothing.",
    ask,
    actions: [{ label: "Start test" }],
  });

const item = (threadId: string, ordinal: number, payload: object, at = minute(ordinal)) =>
  ({
    id: EventId.make(`event:${threadId}:${ordinal}`),
    type: "turn-item.updated",
    threadId: ThreadId.make(threadId),
    occurredAt: at,
    payload: {
      id: TurnItemId.make(`${threadId}-item-${ordinal}`),
      threadId: ThreadId.make(threadId),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...payload,
    },
  }) as unknown as OrchestrationV2DomainEvent;

const layerStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const home = temporaryHome.pipe(Layer.provideMerge(NodeServices.layer));

type Source = "chats" | "asked" | "notices" | "settings";

/** The service over the real tables, with the chats, Invoyer and the holds in the test's hands. */
const start = Effect.fn("startNextSteps")(function* (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  {
    reachable = true,
    broken = [],
    noticesLayer,
    store,
    asking = [
      { header: "Testing", question: "Confirm smoke-pass 3f9a1c0e" },
      { header: "Next", question: "Ship it?" },
    ],
  }: {
    readonly asking?: ReadonlyArray<{ readonly header: string; readonly question: string }>;
    readonly reachable?: boolean;
    readonly broken?: ReadonlyArray<Source>;
    readonly noticesLayer?: Layer.Layer<OwnerNotices>;
    readonly store?: TestStore["Service"];
  } = {},
) {
  const open = new Map(shells.map((entry) => [entry.id as string, entry]));
  let events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const failing = new Set(broken);
  const readable = <A>(source: Source, value: () => A) =>
    Effect.suspend(() =>
      failing.has(source) ? Effect.die(new Error(`${source} unreadable`)) : Effect.sync(value),
    );
  const readings = yield* PubSub.unbounded<TicketReading>();
  const topics = yield* PubSub.unbounded<string>();
  const held = new Set<string>();
  const notices: Array<OwnerNotice> = [];
  const stages = new Map<string, number>();
  const book = {
    live: [] as ReadonlyArray<Partial<LiveStep>>,
    tests: [] as ReadonlyArray<object>,
    computer: "mac-b",
    /** Every computer for live work gives signs of life. */
    alive: true as boolean | undefined,
    /** How often the records of the tests were read again. */
    refreshed: 0,
    /** What the gate says of the commands of the chat's own. */
    commandsLeft: null as {
      readonly requestId: string;
      readonly left: number;
      readonly mayRun: boolean;
    } | null,
  };
  const stepped = yield* PubSub.unbounded<void>();
  const ranOne = yield* PubSub.unbounded<void>();
  const invoyer = { reachable, asked: [] as Array<string> };
  const context = yield* Layer.build(
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Orchestrator.OrchestratorV2, {
            getShellSnapshot: ({ threadIds }: { threadIds?: ReadonlyArray<string> } = {}) =>
              readable("chats", () => ({
                snapshotSequence: 7,
                threads: [...open.values()].filter(
                  (entry) => threadIds === undefined || threadIds.includes(entry.id),
                ),
              })),
            getThreadRecords: () =>
              readable("asked", () => ({
                turnItems: [{ type: "user_input_request", questions: asking }],
              })),
            streamDomainEventsFrom: () => Stream.suspend(() => Stream.fromPubSub(events)),
          } as never),
          Layer.succeed(TicketService, {
            readings: Stream.fromPubSub(readings),
            get: (code: string) =>
              Effect.suspend(() => {
                invoyer.asked.push(code);
                return invoyer.reachable
                  ? Effect.succeed({
                      code,
                      stage: stages.get(code) ?? 8,
                      stageLabel: null,
                      blockedReason: null,
                    })
                  : Effect.fail(
                      new TicketError({ operation: "get", reason: "unreachable", detail: "" }),
                    );
              }),
          } as never),
          noticesLayer ??
            Layer.succeed(OwnerNotices, {
              topics: Stream.fromPubSub(topics),
              list: () => readable("notices", () => [...notices]),
            } as never),
          Layer.succeed(HarnessGate, {
            settingsCards: () => readable("settings", () => [{ threadIds: ["unsettled"] }]),
            commandsLeft: () => Effect.sync(() => book.commandsLeft),
            commandsChanges: Stream.fromPubSub(ranOne),
          } as never),
          Layer.succeed(CutRuns, { waits: ({ threadId }) => held.has(threadId) }),
          HeldAnswers.layer.pipe(Layer.provide(baseLayer("harness-next-steps-"))),
          Layer.succeed(LiveSteps, {
            all: Effect.sync(() => book.live),
            computer: Effect.sync(() => ({ environmentId: book.computer, name: "Mac B" })),
            alive: Effect.sync(() => () => book.alive),
            changes: Stream.fromPubSub(stepped),
          } as never),
          Layer.succeed(
            TestStore,
            store ??
              ({
                newest: Effect.sync(() => book.tests),
                changes: Stream.never,
                refresh: Effect.sync(() => {
                  book.refreshed += 1;
                  return [
                    { ticket: "ABC-1", record: { tree: "c".repeat(40), minutes: 9 } },
                    { ticket: "ABC-160", record: { tree: TREE, minutes: 2 } },
                    { ticket: "ABC-7", record: null },
                  ];
                }),
              } as never),
          ),
        ),
      ),
    ),
  );
  const steps = yield* NextSteps.pipe(Effect.provideContext(context));
  const seen = new Map<string, HarnessChatStep>();
  const heard = yield* Queue.unbounded<ReadonlyArray<string>>();
  yield* Effect.forkScoped(
    Stream.runForEach(steps.changes, ({ steps: changed, gone }) => {
      for (const chat of changed) seen.set(chat.threadId, chat);
      for (const id of gone) seen.delete(id);
      return Queue.offer(heard, [...changed.map((chat) => chat.threadId), ...gone]);
    }),
  );
  // Every open chat at once, before any ticket is read.
  if (!failing.has("chats")) yield* Queue.take(heard);
  return {
    open,
    failing,
    /** The event watch ends, as it does when its subscription is dropped. */
    watchEnds: Effect.gen(function* () {
      const before = events;
      events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
      yield* PubSub.shutdown(before);
    }),
    held,
    stages,
    invoyer,
    /** The book of live steps changed, beside each ticket's newest test. */
    book,
    liveSteps: (
      live: ReadonlyArray<Partial<LiveStep>>,
      tests: ReadonlyArray<object>,
      computer = "mac-b",
    ) =>
      Effect.sync(() => Object.assign(book, { live, tests, computer })).pipe(
        Effect.andThen(PubSub.publish(stepped, undefined)),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    commandsLeft: (commandsLeft: typeof book.commandsLeft) =>
      Effect.sync(() => Object.assign(book, { commandsLeft })).pipe(
        Effect.andThen(PubSub.publish(ranOne, undefined)),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    heard,
    step: (id: string): HarnessNextStep | undefined => seen.get(id)?.step,
    asksIn: steps.asksIn,
    questionOf: steps.questionOf,
    ticketChat: steps.ticketChat,
    goesOn: steps.goesOn,
    asks: (id: string) => seen.get(id)?.asks,
    stage: (id: string) => seen.get(id)?.stage,
    aside: (id: string) => seen.get(id)?.asideUntil,
    since: (id: string) => seen.get(id)?.since,
    changed: (id: string, next: OrchestrationV2ThreadShell | null) =>
      Effect.sync(() => (next === null ? open.delete(id) : open.set(id, next))).pipe(
        Effect.andThen(
          PubSub.publish(events, {
            type: "run.updated",
            threadId: ThreadId.make(id),
            payload: { status: "completed" },
          } as never),
        ),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    event: (event: OrchestrationV2DomainEvent) =>
      PubSub.publish(events, event).pipe(Effect.andThen(TestClock.adjust("1 second"))),
    reading: (code: string, stage: number) =>
      PubSub.publish(readings, { code, stage, stageLabel: null, blockedReason: null }).pipe(
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    told: (threadId: string, title: string, body: string, minuteAt: number) =>
      Effect.sync(() =>
        notices.push({
          id: pushNoticeTopic(threadId),
          title,
          body,
          threadId,
          since: DateTime.formatIso(minute(minuteAt)),
        }),
      ).pipe(
        Effect.andThen(PubSub.publish(topics, pushNoticeTopic(threadId))),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    /** The supervisor's notice that a wait does not end, and its taking it back. */
    stuck: (threadId: string, minuteAt: number) =>
      Effect.sync(() =>
        notices.push({
          id: `cut_stuck:${threadId}`,
          title: `A session is stuck waiting: ${threadId}`,
          body: "Press Stop in it, then write in it.",
          threadId,
          since: DateTime.formatIso(minute(minuteAt)),
        }),
      ).pipe(
        Effect.andThen(PubSub.publish(topics, `cut_stuck:${threadId}`)),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    unstuck: (threadId: string) =>
      Effect.sync(() => {
        notices.splice(
          notices.findIndex(({ id }) => id === `cut_stuck:${threadId}`),
          1,
        );
      }).pipe(
        Effect.andThen(PubSub.publish(topics, `cut_stuck:${threadId}`)),
        Effect.andThen(TestClock.adjust("1 second")),
      ),
    withdrawn: (id: string) =>
      PubSub.publish(topics, `${ACCOUNTS_DRY_TOPIC}${id}`).pipe(
        Effect.andThen(TestClock.adjust("1 second")),
      ),
  };
});

const seedThread = Effect.fnUntraced(function* (id: string) {
  const threadId = ThreadId.make(id);
  yield* (yield* ProjectionStore.ProjectionStoreV2).apply({
    id: EventId.make(`event:thread:${id}`),
    type: "thread.created",
    threadId,
    occurredAt: minute(0),
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: id,
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-6",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: minute(0),
      updatedAt: minute(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
});

describe("NextSteps", () => {
  it.effect("finds the last wrap-up from before the start, then follows the chat", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* seedThread("coord");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(item("coord", 1, askWrapUp("An old question?")));
      yield* store.apply(item("coord", 2, askWrapUp("Start the test now?")));
      yield* store.apply(item("coord", 3, tool("mcp__other__read", { type: "x" })));

      const chat = { code: "JKLM-1", at: 2 };
      const live = yield* start([shell("coord", chat), shell("free")]);
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(live.step("coord"), {
        kind: "ask",
        ask: "Start the test now?",
        recap: "Coding is done. The review found nothing.",
        actions: ["Start test"],
        canMerge: false,
      });
      assert.strictEqual(live.step("free")?.kind, "none");

      // The owner answers: a turn runs, with a plan, and ends without a new wrap-up.
      const answered = { ...chat, latestUserAuthoredMessageAt: minute(10) };
      yield* live.changed("coord", shell("coord", { ...answered, ...running(10) }));
      assert.deepStrictEqual(live.step("coord"), { kind: "working", plan: null });
      yield* live.event(
        item(
          "coord",
          4,
          tool(CCD_TOOL_NAMES.updatePlan, {
            type: "turn.plan",
            items: [
              { content: "Read", status: "completed" },
              { content: "Fix", status: "in_progress" },
            ],
          }),
          minute(11),
        ),
      );
      assert.deepStrictEqual(live.step("coord"), {
        kind: "working",
        plan: { step: 2, of: 2, name: "Fix" },
      });
      // A turn that ends asks Invoyer again: the agent may have moved the ticket.
      live.stages.set("JKLM-1", 9);
      yield* live.changed("coord", shell("coord", answered));
      assert.deepStrictEqual(live.step("coord"), {
        kind: "stage",
        stage: 9,
        stageLabel: null,
        failed: false,
        note: null,
      });
      assert.deepStrictEqual(live.invoyer.asked, ["JKLM-1", "JKLM-1"]);

      // The stage and the pull request change on their own as well.
      yield* live.reading("JKLM-1", 12);
      assert.strictEqual(live.step("coord")?.kind, "done");
      yield* live.reading("JKLM-1", 8);
      yield* live.changed("coord", shell("coord", { ...answered, ...pullRequest() }));
      assert.strictEqual(live.step("coord")?.kind, "merge");

      // Only what changed is sent, and an archived chat leaves.
      yield* Queue.clear(live.heard);
      yield* live.changed("coord", null);
      assert.deepStrictEqual(yield* Queue.clear(live.heard), [["coord"]]);
      yield* live.changed("free", shell("free"));
      assert.deepStrictEqual(yield* Queue.clear(live.heard), []);
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a chat back from the archive reads its ticket and its last wrap-up again", () =>
    Effect.gen(function* () {
      yield* seedThread("coord");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const coord = shell("coord", { code: "JKLM-1" });
      const live = yield* start([coord]);
      // Not read yet is no failure to read it.
      assert.deepStrictEqual(live.step("coord"), {
        kind: "unread",
        ticket: "JKLM-1",
        failed: false,
      });
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(live.step("coord"), {
        kind: "stage",
        stage: 8,
        stageLabel: null,
        failed: false,
        note: null,
      });
      yield* live.changed("coord", null);
      live.stages.set("JKLM-1", 10);
      yield* live.changed("coord", coord);
      assert.deepStrictEqual(live.step("coord"), {
        kind: "stage",
        stage: 10,
        stageLabel: null,
        failed: false,
        note: null,
      });
      yield* live.changed("coord", null);
      yield* store.apply(item("coord", 1, askWrapUp("Ship it?")));
      yield* live.changed("coord", coord);
      assert.strictEqual(live.step("coord")?.kind, "ask");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("counts the questions and names a sign-off", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord", { ...running(), ...asks("user_input") })]);
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(live.step("coord"), {
        kind: "request",
        request: "questions",
        questions: 2,
        signoff: "smoke-pass",
      });
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a sub-session's question is told by its first line, a sign-off by its own words", () =>
    Effect.gen(function* () {
      const chats = [
        shell("coord", { code: "JKLM-1" }),
        shell("unit", { parent: "coord", ...running(), ...asks("user_input") }),
      ];
      const text = Effect.fnUntraced(function* (question: string) {
        const live = yield* start(chats, { asking: [{ header: "List", question }] });
        yield* TestClock.adjust("1 second");
        assert.strictEqual(yield* live.questionOf("coord"), live.asks("unit")?.text ?? null);
        return live.asks("unit")?.text;
      });
      assert.strictEqual(yield* text("\n Which list?\nThe long one has all."), "Which list?");
      assert.lengthOf((yield* text("a".repeat(500)))!, 140);
      assert.isNull(yield* text("Confirm smoke-pass 3f9a1c0e"));
      assert.isNull(yield* text(" "));
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a chat given up on after an outage stops saying that it waits", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord", { code: "JKLM-1", status: "failed" })]);
      live.held.add("coord");
      yield* live.changed("coord", live.open.get("coord")!);
      assert.strictEqual(live.step("coord")?.kind, "held");
      live.held.delete("coord");
      yield* live.withdrawn("coord");
      assert.strictEqual(live.step("coord")?.kind, "stage");
      // The supervisor says why; the chat's own step carries it, and drops it with the next turn.
      yield* live.told("coord", "It stopped", "No account may run it now.", 30);
      assert.deepInclude(live.step("coord"), { note: "It stopped · No account may run it now." });
      yield* live.changed(
        "coord",
        shell("coord", { code: "JKLM-1", status: "failed", latestRunRequestedAt: minute(31) }),
      );
      assert.deepInclude(live.step("coord"), { failed: true, note: null });
      // What an agent said in a turn that ended well is no reason why the chat stopped.
      yield* live.changed("coord", shell("coord", { code: "JKLM-1" }));
      assert.deepInclude(live.step("coord"), { kind: "stage", failed: false, note: null });
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("between the end of its command and the turn that wakes nobody is asked", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const waits = shell("unit", {
        parent: "coord",
        at: 58,
        pendingBackgroundTasks: [{ taskId: "bash-1", kind: "command", awaited: true }] as never,
      });
      const live = yield* start([shell("coord", { code: "JKLM-1" }), waits]);
      yield* TestClock.adjust("1 second");
      assert.strictEqual(live.step("coord")?.kind, "units");

      // The list of its background work changes without an event of the chat itself.
      const ends = (next: OrchestrationV2ThreadShell) =>
        Effect.sync(() => live.open.set("unit", next)).pipe(
          Effect.andThen(
            live.event({
              type: "provider-thread.updated",
              threadId: ThreadId.make("unit"),
              payload: { status: "idle" },
            } as never),
          ),
        );
      yield* ends(shell("unit", { parent: "coord", at: 58 }));
      assert.strictEqual(live.step("coord")?.kind, "units");
      yield* live.changed("unit", shell("unit", { parent: "coord", ...running(59) }));
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.step("coord")?.kind, "units");

      // Claude died with the command: no turn comes, and the owner gets their button.
      yield* live.changed("unit", waits);
      yield* ends(shell("unit", { parent: "coord", at: 58 }));
      assert.strictEqual(live.step("coord")?.kind, "units");
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual(live.step("coord")?.kind, "stage");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a wait that does not end is the owner's until it does", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const chat = { code: "JKLM-1", status: "failed" } as const;
      const live = yield* start([shell("coord", chat)]);
      live.held.add("coord");
      yield* live.changed("coord", shell("coord", chat));
      assert.strictEqual(live.step("coord")?.kind, "held");

      const reason = "Press Stop in it, then write in it.";
      const stuck: HarnessNextStep = { kind: "stuck", reason };
      yield* live.stuck("coord", 30);
      assert.deepStrictEqual(live.step("coord"), stuck);
      assert.strictEqual(live.since("coord"), "2026-12-22T09:30:00.000Z");
      // Writing without pressing Stop only queues the message.
      const wrote = { latestUserAuthoredMessageAt: minute(31), latestRunRequestedAt: minute(31) };
      yield* live.changed("coord", shell("coord", { ...chat, ...wrote, ...running(5) }));
      assert.deepStrictEqual(live.step("coord"), stuck);
      yield* live.unstuck("coord");
      yield* live.changed("coord", shell("coord", chat));
      assert.strictEqual(live.step("coord")?.kind, "held");

      // A turn that started is the end of the wait, before the supervisor looks again.
      yield* live.stuck("coord", 32);
      yield* live.changed(
        "coord",
        shell("coord", { code: "JKLM-1", ...running(33), latestRunStartedAt: minute(33) }),
      );
      assert.strictEqual(live.step("coord")?.kind, "working");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a wait found stuck since Later brings the chat back", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const live = yield* start([
        shell("coord", {
          code: "JKLM-1",
          snoozedAt: minute(30),
          snoozedUntil: DateTime.makeUnsafe("2026-12-23T08:00:00.000Z"),
        }),
      ]);
      yield* live.stuck("coord", 29);
      assert.isString(live.aside("coord"));
      yield* live.unstuck("coord");
      yield* live.stuck("coord", 31);
      assert.isNull(live.aside("coord"));
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("Later ends by itself in the morning, without another event", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const live = yield* start([
        shell("coord", {
          code: "JKLM-1",
          snoozedAt: minute(50),
          snoozedUntil: DateTime.makeUnsafe("2026-12-23T08:00:00.000Z"),
        }),
      ]);
      yield* TestClock.adjust("1 second");
      assert.strictEqual(live.aside("coord"), "2026-12-23T08:00:00.000Z");
      yield* TestClock.adjust("23 hours");
      assert.isNull(live.aside("coord"));
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("asks an Invoyer that did not answer again, and does not lose the chat meanwhile", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord", { code: "JKLM-1" })], { reachable: false });
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(live.step("coord"), {
        kind: "unread",
        ticket: "JKLM-1",
        failed: true,
      });
      yield* TestClock.adjust("30 seconds");
      assert.lengthOf(live.invoyer.asked, 1);
      live.invoyer.reachable = true;
      yield* TestClock.adjust("40 seconds");
      assert.strictEqual(live.step("coord")?.kind, "stage");
      assert.lengthOf(live.invoyer.asked, 2);
      yield* TestClock.adjust("1 hour");
      assert.lengthOf(live.invoyer.asked, 2);
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("an unreadable notices file does not hide a merge after a restart", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(`${stateDir}/harness-owner-notices.json`, "{ cut off");
      const context = yield* Effect.context<ServerConfig | FileSystem.FileSystem | Path.Path>();
      const live = yield* start([shell("coord", { code: "JKLM-598", ...pullRequest() })], {
        noticesLayer: ownerNoticesLayer.pipe(
          Layer.provide(Layer.succeedContext(context)),
          Layer.orDie,
        ),
      });
      // The file is really read, so the answer after Invoyer's comes when that is done.
      yield* TestClock.adjust("1 second");
      yield* Queue.take(live.heard);
      assert.strictEqual(live.step("coord")?.kind, "merge");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          layerStore,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-next-steps-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    ),
  );

  it.effect("a source that fails costs only what it knows, and is read again", () =>
    Effect.gen(function* () {
      for (const id of ["coord", "bad", "other"]) yield* seedThread(id);
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(item("coord", 1, askWrapUp("Start the test now?")));
      yield* store.apply(
        item("coord", 2, { ...tool(CCD_TOOL_NAMES.updatePlan, {}), output: "No plan was given." }),
      );
      yield* store.apply(item("bad", 1, askWrapUp("Ship it?")));
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET payload_json = '{"toolName":"mcp__ccd_turn__wrap_up"'
        WHERE thread_id = 'bad'
      `;
      const live = yield* start(
        [
          shell("coord"),
          shell("bad", { code: "JKLM-1" }),
          shell("other", { ...running(), ...asks("user_input") }),
          shell("unsettled", {
            status: "failed",
            lastErrorCode: HARNESS_SETTINGS_PENDING_ERROR_CODE,
          }),
        ],
        { broken: ["asked", "notices", "settings"] },
      );
      yield* TestClock.adjust("1 second");
      assert.strictEqual(live.step("coord")?.kind, "ask");
      assert.strictEqual(live.step("bad")?.kind, "stage");
      assert.deepInclude(live.step("other"), { kind: "request", questions: 1, signoff: null });
      assert.strictEqual(live.step("unsettled")?.kind, "none");

      live.failing.clear();
      yield* TestClock.adjust("1 minute");
      assert.deepInclude(live.step("other"), { questions: 2, signoff: "smoke-pass" });
      assert.deepInclude(live.step("unsettled"), { kind: "request", request: "settings" });
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("reads the ticket again once its test is asked about", () =>
    Effect.gen(function* () {
      for (const [question, reads] of [
        [`Does it work? test-ok ${TREE.slice(0, 12)}`, 2],
        ["Which colour?", 1],
      ] as const) {
        const working = { code: "JKLM-1", ...running() };
        const live = yield* start([shell("coord", working)], {
          asking: [{ header: "JKLM-1", question }],
        });
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(live.invoyer.asked, ["JKLM-1"]);
        yield* live.changed("coord", shell("coord", { ...working, ...asks("user_input") }));
        yield* TestClock.adjust("1 second");
        assert.lengthOf(live.invoyer.asked, reads, question);
      }
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("says how long the owner's check of a test takes, when the test says so", () =>
    Effect.gen(function* () {
      const minutesFor = Effect.fnUntraced(function* (question: string) {
        const live = yield* start([shell("coord", { ...running(), ...asks("user_input") })], {
          asking: [{ header: "ABC-160", question }],
        });
        yield* TestClock.adjust("1 second");
        const step = live.step("coord");
        return step?.kind === "request" ? [step.signoff, step.minutes ?? null] : null;
      });
      const about = (tree: string) => `Does it work? test-ok ${tree.slice(0, 12)}`;
      assert.deepStrictEqual(yield* minutesFor(about(TREE)), ["test-ok", 2]);
      assert.deepStrictEqual(yield* minutesFor(about("f".repeat(12))), ["test-ok", null]);
      assert.deepStrictEqual(yield* minutesFor(`go-live origin/main ${"f".repeat(12)}`), [
        "go-live",
        null,
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect(
    "a chat waits for the computer at its live step, and is the owner's again after it",
    () =>
      Effect.gen(function* () {
        const live = yield* start([shell("coord", { code: "JKLM-1" })]);
        yield* live.reading("JKLM-1", 11);
        const TEST = { ticket: "JKLM-1", run: "0a1b2c3d", record: { live: { state: "owed" } } };
        const waiting = {
          ticket: "JKLM-1",
          run: TEST.run,
          computer: { environmentId: "mac-b", name: "Mac B" },
          part: "all",
          state: "waiting",
        } as Partial<LiveStep>;
        const waits = (running: boolean, on = true) =>
          ({ kind: "none", waitsFor: { computer: "Mac B", running, on } }) as const;
        assert.strictEqual(live.step("coord")?.kind, "stage");
        yield* live.liveSteps([waiting], [TEST]);
        assert.deepInclude(live.step("coord"), waits(false));
        for (const state of ["claimed", "started"] as const) {
          yield* live.liveSteps([{ ...waiting, state }], [TEST]);
          assert.deepInclude(live.step("coord"), waits(true), state);
        }
        live.book.alive = false;
        yield* live.liveSteps([{ ...waiting, state: "started" }], [TEST]);
        assert.deepInclude(live.step("coord"), waits(true, false), "it gives no sign of life");
        live.book.alive = undefined;
        yield* live.liveSteps([{ ...waiting, state: "started" }], [TEST]);
        assert.deepInclude(live.step("coord"), {
          waitsFor: { computer: "Mac B", running: true },
        });
        live.book.alive = true;
        // Merged, and its commands have not all run: that is not live, whatever Invoyer says.
        const merged = { ...waiting, commands: true, merged: "b".repeat(40) } as const;
        yield* live.liveSteps([merged], [TEST]);
        yield* live.reading("JKLM-1", 11);
        assert.deepInclude(live.step("coord"), {
          kind: "none",
          waitsFor: { computer: "Mac B", running: false, on: true, commands: true },
        });
        assert.strictEqual(live.stage("coord"), 10);
        const stoppedAt = { command: "php artisan migrate", ran: [] };
        const at = "2026-12-23T07:30:00.000Z";
        yield* live.liveSteps([{ ...merged, state: "stopped", stoppedAt, since: at }], [TEST]);
        assert.deepInclude(live.step("coord"), {
          kind: "stage",
          stage: 10,
          liveStopped: { computer: "Mac B", command: "php artisan migrate", at },
        });
        for (const state of ["stopped", "unknown", "done"] as const) {
          yield* live.liveSteps([{ ...waiting, state }], [TEST]);
          assert.strictEqual(live.step("coord")?.kind, "stage", state);
        }
        // What is left there counts once the chat has said that something is.
        yield* live.liveSteps(
          [{ ...waiting, part: "owed" }],
          [{ ...TEST, record: { live: null } }],
        );
        assert.strictEqual(live.step("coord")?.kind, "stage");
        yield* live.liveSteps([{ ...waiting, part: "owed" }], [TEST]);
        assert.deepInclude(live.step("coord"), waits(false));
        // Tested anew, the old step is none of its business.
        yield* live.liveSteps([waiting], [{ ...TEST, run: "11111111" }]);
        assert.strictEqual(live.step("coord")?.kind, "stage");
        yield* live.liveSteps([waiting], []);
        assert.deepInclude(live.step("coord"), waits(false));
        // Another one does live work now: nobody comes for what waits for this one.
        yield* live.liveSteps([waiting], [TEST], "mac-c");
        assert.strictEqual(live.step("coord")?.kind, "stage");
        yield* live.liveSteps([{ ...waiting, state: "started" }], [TEST], "mac-c");
        assert.deepInclude(live.step("coord"), waits(true), "what it began goes on");
        yield* live.liveSteps([], [TEST]);
        assert.strictEqual(live.step("coord")?.kind, "stage");
      }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("shows what an agent wrote into a test although no file event ever comes", () =>
    Effect.gen(function* () {
      yield* testHome;
      const at = { ticket: "JKLM-1" };
      const store = yield* makeTestStore(yield* testsFolder, Stream.never);
      const write = (state: string) => writeRecord(testRecord({ ...at, state }), at);
      yield* write("ready");
      const told = yield* store.changes.pipe(
        Stream.map((tests) => tests.map(({ state }) => state)),
        Stream.toQueue({ capacity: 9 }),
      );
      assert.deepStrictEqual(yield* Queue.take(told), ["ready"]);
      const question = `Put it live now? go-live origin/main ${"b".repeat(12)}`;
      const asking = [{ header: "Go live", question }];
      const coord = (rest: object) => shell("coord", { code: at.ticket, ...rest });
      const live = yield* start([coord(running())], { store, asking });
      for (const [when, state, rest] of [
        ["its second question opens", "accepted", { ...running(), ...asks("user_input", 1) }],
        ["it is answered", "live", running()],
        ["the turn ends", "liveOwed", {}],
      ] as const) {
        yield* write(state);
        yield* live.changed("coord", coord(rest));
        assert.deepStrictEqual(yield* Queue.take(told), [state], when);
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerStore, home))),
  );

  it.effect("reads the tests again for nothing else", () =>
    Effect.gen(function* () {
      const chats = [shell("coord", { code: "JKLM-1", ...running() }), shell("plain", running())];
      const live = yield* start(chats, { asking: [{ header: "Colour", question: "Which one?" }] });
      const coord = (rest: object) => shell("coord", { code: "JKLM-1", ...running(), ...rest });
      const once = live.book.refreshed;
      yield* live.changed("coord", coord(asks("user_input", 1)));
      assert.strictEqual(yield* live.questionOf("coord"), "Which one?");
      yield* live.changed("coord", coord({}));
      yield* live.changed("coord", coord(asks("command", 2)));
      assert.isNull(yield* live.questionOf("coord"));
      yield* live.changed("coord", coord({}));
      yield* live.changed("plain", shell("plain"));
      assert.strictEqual(live.book.refreshed, once);
      yield* live.changed("coord", shell("coord", { code: "JKLM-1" }));
      assert.strictEqual(live.book.refreshed, once + 1, "a turn of the ticket's chat ended");
      yield* live.changed("coord", shell("coord", { code: "JKLM-1" }));
      assert.strictEqual(live.book.refreshed, once + 1);
      yield* live.watchEnds;
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.book.refreshed, once + 2, "what happened meanwhile, nobody told");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("follows what the owner last said about the ticket's test", () =>
    Effect.gen(function* () {
      const COMMIT = "b".repeat(40);
      yield* AskedQuestions.seedThread("coord", { ticket: "JKLM-1" });
      const coord = shell("coord", { code: "JKLM-1", ...pullRequest() });
      const live = yield* start([coord]);
      const test = { ticket: "JKLM-1", run: "0a1b2c3d", state: "ready" };
      const startedAt = iso(0);
      const record = { tree: TREE, commit: COMMIT, risky: false, live: null, startedAt };
      yield* live.reading("JKLM-1", 8);
      assert.strictEqual(live.step("coord")?.kind, "merge", "a ticket without such a test");
      yield* live.liveSteps([], [{ ...test, record }]);
      assert.deepInclude(live.step("coord"), { kind: "stage", stage: 8 });
      const say = Effect.fnUntraced(function* (at: number, text: string, answer: string) {
        const asked = { ...AskedQuestions.question("ok", text), options: [] };
        yield* AskedQuestions.seedQuestion("coord", at, [asked], {
          status: "resolved",
          answers: { ok: answer },
        });
        yield* live.changed("coord", coord);
        return live.step("coord");
      });
      const TEST_OK = `Does it work? test-ok ${TREE.slice(0, 12)}`;
      const GO_LIVE = `Put it live now? go-live origin/main ${COMMIT.slice(0, 12)}`;
      assert.deepInclude(yield* say(1, TEST_OK, "Not right: the menu"), { test: "notRight" });
      assert.deepInclude(yield* say(2, TEST_OK, "Works, not live yet"), { parked: true });
      assert.deepInclude(yield* say(3, GO_LIVE, "Not yet"), { parked: true });
      // Their OK put nothing live, and the chat stopped before it did its part.
      const why = "Its checks failed.";
      const ended = notLiveNote(checksFailed);
      assert.deepInclude(yield* say(4, TEST_OK, ended), { kind: "stage", why });
      assert.isFalse(yield* live.goesOn("JKLM-1"));
      yield* live.changed(
        "coord",
        shell("coord", { code: "JKLM-1", ...pullRequest(), ...running() }),
      );
      assert.deepInclude(live.step("coord"), {
        kind: "working",
        why: `${why} The chat asks again.`,
      });
      assert.isTrue(yield* live.goesOn("JKLM-1"));
      yield* live.changed("coord", coord);
      assert.isTrue(yield* live.goesOn("JKLM-404"), "nothing says that it stopped");
      yield* live.liveSteps(
        [],
        [{ ...test, record: { ...record, startedAt: AskedQuestions.iso(8) } }],
      );
      assert.notProperty(live.step("coord"), "why", "tested anew since");
      const good = { state: "good", from: null, note: null, owed: [], at: iso(8) };
      yield* live.liveSteps([], [{ ...test, state: "live", record: { ...record, live: good } }]);
      assert.notProperty(live.step("coord"), "why", "it went live after all");
      yield* live.reading("JKLM-1", 11);
      yield* live.changed("coord", shell("coord", { code: "JKLM-1" }));
      assert.deepInclude(live.step("coord"), { kind: "stage", stage: 11, look: { what: null } });
      yield* live.reading("JKLM-1", 12);
      assert.strictEqual(live.step("coord")?.kind, "done");
      yield* live.reading("JKLM-1", 8);
      yield* live.changed("coord", coord);
      yield* live.liveSteps([], [{ ...test, record }]);
      const live3 = yield* say(5, GO_LIVE, "Put it live");
      assert.notProperty(live3, "why");
      assert.strictEqual(live3?.kind, "stage");
      // The owner's own button takes that back; then its computer says how the live version is.
      const requestId = "request:coord:5";
      const step = { ...test, requestId, computer: { environmentId: "mac-b", name: "Mac B" } };
      const back = { ...step, state: "takenBack", commands: true, merged: null } as never;
      yield* live.liveSteps([back], [{ ...test, record }]);
      assert.deepInclude(live.step("coord"), { parked: true });
      // One truth when it is merged by then: what was taken back are its commands.
      const merged = { ...step, state: "takenBack", commands: true, merged: COMMIT } as never;
      yield* live.liveSteps([merged], [{ ...test, record }]);
      assert.deepInclude(live.step("coord"), { kind: "none", commandsWait: true });
      assert.notProperty(live.step("coord"), "parked");
      // The app gave them up, not the owner: their last word is still the yes.
      const byApp = { ...step, state: "takenBack", byApp: true, commands: true, merged: COMMIT };
      yield* live.liveSteps([byApp as never], [{ ...test, record }]);
      assert.deepInclude(live.step("coord"), { kind: "none", commandsWait: true });
      // The owner had them run after all, in words of their own.
      const checked = { state: "bad", from: "Mac A", note: "An error.", owed: [], at: iso(8) };
      yield* live.liveSteps([merged], [{ ...test, record: { ...record, live: checked } }]);
      assert.deepInclude(live.step("coord"), { kind: "stage", test: "liveBad", why: "An error." });
      const result = { state: "bad", note: "The page answers with an error.", owed: [] };
      const done = { ...step, state: "done", since: iso(9), result } as never;
      yield* live.liveSteps([done], [{ ...test, record }]);
      assert.deepInclude(live.step("coord"), {
        kind: "stage",
        test: "liveBad",
        why: "The page answers with an error.",
      });
      // Without another computer the chat runs them itself.
      yield* live.liveSteps([], [{ ...test, record: { ...record, pullRequest: { number: 1 } } }]);
      const commands = "\nCommands on the live system:\n  npm run deploy\n";
      yield* say(10, GO_LIVE.replace("? ", `?${commands}`), "Put it live");
      const left = { requestId: "request:coord:10", left: 1, mayRun: false };
      yield* live.commandsLeft(left);
      assert.notProperty(live.step("coord"), "commandsWait", "nobody knows that it is merged");
      const itsMerged = pullRequest({ state: "merged" });
      yield* live.changed("coord", shell("coord", { code: "JKLM-1", ...itsMerged }));
      yield* live.commandsLeft(left);
      assert.deepInclude(live.step("coord"), { kind: "none", commandsWait: true });
      yield* live.commandsLeft({ ...left, mayRun: true });
      assert.notProperty(live.step("coord"), "commandsWait", "its chat runs them now");
      yield* live.commandsLeft({ requestId: "request:coord:5", left: 0, mayRun: false });
      assert.isTrue(
        (live.step("coord") as { commandsWait?: true }).commandsWait,
        "of an earlier OK",
      );
      yield* live.commandsLeft({ ...left, left: 0 });
      assert.notProperty(live.step("coord"), "commandsWait");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a sub-session that asks, and its answer, change the ticket's chat at once", () =>
    Effect.gen(function* () {
      const unit = (rest: object) => shell("unit", { parent: "coord", ...running(), ...rest });
      const live = yield* start([shell("coord", { code: "JKLM-1" }), unit({})]);
      const { asksIn } = live;
      assert.deepStrictEqual([yield* asksIn("unit"), yield* asksIn("coord")], ["coord", "coord"]);
      assert.strictEqual(yield* asksIn("unknown"), "unknown");
      assert.strictEqual(live.step("coord")?.kind, "units");
      yield* live.changed("unit", unit(asks("command", 3)));
      assert.deepInclude(live.step("coord"), { kind: "request", request: "command" });
      assert.strictEqual(live.step("unit")?.kind, "working");
      yield* live.changed("unit", unit({}));
      assert.strictEqual(live.step("coord")?.kind, "units");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("knows the chat a ticket has now, also after a move to another account", () =>
    Effect.gen(function* () {
      const live = yield* start([
        shell("old", { code: "JKLM-1", at: 1 }),
        shell("unit", { parent: "old", ...running() }),
        shell("other", { code: "JKLM-2" }),
      ]);
      assert.strictEqual(yield* live.ticketChat("JKLM-1"), "old");
      yield* live.changed("new", shell("new", { code: "JKLM-1", at: 5 }));
      assert.strictEqual(yield* live.ticketChat("JKLM-1"), "new");
      // Archived, the ticket is back with the one that is open.
      yield* live.changed("new", null);
      assert.strictEqual(yield* live.ticketChat("JKLM-1"), "old");
      assert.isNull(yield* live.ticketChat("JKLM-9"));
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("chats that can't be read are read again, and none of their changes is lost", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord")], { broken: ["chats"] });
      yield* TestClock.adjust("1 second");
      // Other news meanwhile is no answer: an empty one would mean that nothing waits.
      yield* live.reading("JKLM-1", 8);
      assert.deepStrictEqual(yield* Queue.clear(live.heard), []);
      live.failing.clear();
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.step("coord")?.kind, "none");

      live.failing.add("chats");
      yield* live.changed("coord", shell("coord", running()));
      assert.strictEqual(live.step("coord")?.kind, "none");
      live.failing.clear();
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.step("coord")?.kind, "working");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("what a chat last said stands while it can't be read again", () =>
    Effect.gen(function* () {
      yield* seedThread("coord");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(item("coord", 1, askWrapUp("Ship it?")));
      const live = yield* start([shell("coord", { code: "JKLM-1" })]);
      yield* TestClock.adjust("1 second");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE orchestration_v2_projection_turn_items RENAME TO turn_items_away`;
      yield* live.watchEnds;
      yield* TestClock.adjust("15 seconds");
      assert.strictEqual(live.step("coord")?.kind, "ask");
      yield* sql`ALTER TABLE turn_items_away RENAME TO orchestration_v2_projection_turn_items`;
      yield* store.apply(item("coord", 2, askWrapUp("Really ship it?")));
      yield* TestClock.adjust("15 seconds");
      assert.deepInclude(live.step("coord"), { ask: "Really ship it?" });
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a watch that ended starts again, with everything worked out anew", () =>
    Effect.gen(function* () {
      yield* seedThread("coord");
      const live = yield* start([shell("coord", { code: "JKLM-1" }), shell("gone")]);
      yield* TestClock.adjust("1 second");
      assert.strictEqual(live.step("coord")?.kind, "stage");
      yield* live.watchEnds;
      // Missed: a chat that closed, a question, a moved ticket.
      live.open.delete("gone");
      live.stages.set("JKLM-1", 12);
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(item("coord", 1, askWrapUp("Ship it?")));
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.step("coord")?.kind, "ask");
      assert.isUndefined(live.step("gone"));
      const answered = shell("coord", { code: "JKLM-1", latestUserAuthoredMessageAt: minute(9) });
      yield* live.changed("coord", answered);
      assert.strictEqual(live.step("coord")?.kind, "done");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );
});
