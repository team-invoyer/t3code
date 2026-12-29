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
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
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
import { HarnessGate } from "../gate/HarnessGate.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { TicketService, type TicketReading } from "../tickets/TicketService.ts";
import { CutRuns } from "../units/CutRuns.ts";
import { pushNoticeTopic } from "../units/HarnessEngine.ts";
import {
  layer as ownerNoticesLayer,
  type OwnerNotice,
  OwnerNotices,
} from "../waiting/OwnerNotices.ts";
import { chatSteps, type Known, layer, NextSteps } from "./NextSteps.ts";

const projectId = ProjectId.make("project:steps");
const minute = (at: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 9, at));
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
      tickets: new Map([["INVR-1", { stage: 8, stageLabel: "In testing", blockedReason: null }]]),
      unreadable: new Set(),
      settings: new Set(),
      notices: [],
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
    [...(options.alone === true ? [] : [chat("INVR-598", 0)]), chat("INVR-598-1", 1)],
    {
      tickets: new Map(
        ["INVR-598", "INVR-598-1"].map((code) => [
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
      const [chat] = stepsOf([shell("coord", { code: "INVR-1", pullRequests: links as never })]);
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
    const first = (extra: object = {}) => shell("first", { code: "INVR-1", at: 1, ...extra });
    const second = (extra: object = {}) => shell("second", { code: "INVR-1", at: 5, ...extra });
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
    assert.deepStrictEqual(kinds([first(pullRequest()), visitor({ code: "INVR-2" })]), {
      first: "merge",
      visitor: "unread",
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
      shell("old", { code: "INVR-1", at: 1 }),
      shell("unit", { code: "INVR-1", parent: "old", at: 2, ...running() }),
      shell("new", { code: "INVR-1", at: 5 }),
    ];
    assert.deepStrictEqual(kinds(shells), { old: "units", unit: "working", new: "units" });
  });

  it("a sub-session on hold still keeps its coordinator waiting; one that ended does not", () => {
    const shells = [
      shell("coord", { code: "INVR-1" }),
      shell("unit", { parent: "coord", status: "failed" }),
    ];
    assert.deepStrictEqual(kinds(shells, { holds: ({ id }) => id === "unit" }), {
      coord: "units",
      unit: "held",
    });
    assert.deepStrictEqual(kinds(shells), { coord: "stage", unit: "none" });
  });

  it("an approval one of Claude's own subagents asks for waits in the chat that shows it", () => {
    const shells = [
      shell("coord", { code: "INVR-1", ...running() }),
      shell("native", { parent: "coord", creationSource: "provider", ...asks("command") }),
      shell("side", { parent: "coord", lineage: { relationshipToParent: "fork", sideChat: true } }),
    ];
    assert.deepStrictEqual(kinds(shells), { coord: "request" });
  });

  it("merging answers an older question, and a chat without its ticket has no step from it", () => {
    const turns = new Map([["coord", wrapUp(3)]]);
    const merged = pullRequest({ state: "merged", mergedAt: "2026-12-22T09:04:00Z" });
    assert.deepStrictEqual(kinds([shell("coord", { code: "INVR-1", ...merged })], { turns }), {
      coord: "stage",
    });
    assert.deepStrictEqual(kinds([shell("coord", pullRequest())]), { coord: "none" });
  });

  it("Later puts a chat aside until anything new happens in it", () => {
    const later = {
      code: "INVR-1",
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

type Source = "chats" | "asked" | "notices" | "settings";

/** The service over the real tables, with the chats, Invoyer and the holds in the test's hands. */
const start = Effect.fn("startNextSteps")(function* (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  {
    reachable = true,
    broken = [],
    noticesLayer,
  }: {
    readonly reachable?: boolean;
    readonly broken?: ReadonlyArray<Source>;
    readonly noticesLayer?: Layer.Layer<OwnerNotices>;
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
                turnItems: [
                  {
                    type: "user_input_request",
                    questions: [
                      { header: "Testing", question: "Confirm smoke-pass 3f9a1c0e" },
                      { header: "Next", question: "Ship it?" },
                    ],
                  },
                ],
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
          } as never),
          Layer.succeed(CutRuns, { waits: ({ threadId }) => held.has(threadId) }),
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
    heard,
    step: (id: string): HarnessNextStep | undefined => seen.get(id)?.step,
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

      const chat = { code: "INVR-1", at: 2 };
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
      live.stages.set("INVR-1", 9);
      yield* live.changed("coord", shell("coord", answered));
      assert.deepStrictEqual(live.step("coord"), {
        kind: "stage",
        stage: 9,
        stageLabel: null,
        failed: false,
        note: null,
      });
      assert.deepStrictEqual(live.invoyer.asked, ["INVR-1", "INVR-1"]);

      // The stage and the pull request change on their own as well.
      yield* live.reading("INVR-1", 12);
      assert.strictEqual(live.step("coord")?.kind, "done");
      yield* live.reading("INVR-1", 8);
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
      const coord = shell("coord", { code: "INVR-1" });
      const live = yield* start([coord]);
      // Not read yet is no failure to read it.
      assert.deepStrictEqual(live.step("coord"), {
        kind: "unread",
        ticket: "INVR-1",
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
      live.stages.set("INVR-1", 10);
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

  it.effect("a chat given up on after an outage stops saying that it waits", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord", { code: "INVR-1", status: "failed" })]);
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
        shell("coord", { code: "INVR-1", status: "failed", latestRunRequestedAt: minute(31) }),
      );
      assert.deepInclude(live.step("coord"), { failed: true, note: null });
      // What an agent said in a turn that ended well is no reason why the chat stopped.
      yield* live.changed("coord", shell("coord", { code: "INVR-1" }));
      assert.deepInclude(live.step("coord"), { kind: "stage", failed: false, note: null });
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a wait that does not end is the owner's until it does", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const chat = { code: "INVR-1", status: "failed" } as const;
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
        shell("coord", { code: "INVR-1", ...running(33), latestRunStartedAt: minute(33) }),
      );
      assert.strictEqual(live.step("coord")?.kind, "working");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );

  it.effect("a wait found stuck since Later brings the chat back", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const live = yield* start([
        shell("coord", {
          code: "INVR-1",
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
          code: "INVR-1",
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
      const live = yield* start([shell("coord", { code: "INVR-1" })], { reachable: false });
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(live.step("coord"), {
        kind: "unread",
        ticket: "INVR-1",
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
      const live = yield* start([shell("coord", { code: "INVR-598", ...pullRequest() })], {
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
          shell("bad", { code: "INVR-1" }),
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

  it.effect("chats that can't be read are read again, and none of their changes is lost", () =>
    Effect.gen(function* () {
      const live = yield* start([shell("coord")], { broken: ["chats"] });
      yield* TestClock.adjust("1 second");
      // Other news meanwhile is no answer: an empty one would mean that nothing waits.
      yield* live.reading("INVR-1", 8);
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
      const live = yield* start([shell("coord", { code: "INVR-1" })]);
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
      const live = yield* start([shell("coord", { code: "INVR-1" }), shell("gone")]);
      yield* TestClock.adjust("1 second");
      assert.strictEqual(live.step("coord")?.kind, "stage");
      yield* live.watchEnds;
      // Missed: a chat that closed, a question, a moved ticket.
      live.open.delete("gone");
      live.stages.set("INVR-1", 12);
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(item("coord", 1, askWrapUp("Ship it?")));
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.step("coord")?.kind, "ask");
      assert.isUndefined(live.step("gone"));
      const answered = shell("coord", { code: "INVR-1", latestUserAuthoredMessageAt: minute(9) });
      yield* live.changed("coord", answered);
      assert.strictEqual(live.step("coord")?.kind, "done");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );
});
