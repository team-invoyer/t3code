import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { ACCOUNTS_DRY_TOPIC } from "@t3tools/contracts/harnessWaiting";
import { TicketError } from "@t3tools/contracts/tickets";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { TicketService, type TicketReading } from "../tickets/TicketService.ts";
import { CutRuns } from "../units/CutRuns.ts";
import { pushNoticeTopic } from "../units/HarnessEngine.ts";
import { type OwnerNotice, OwnerNotices } from "../waiting/OwnerNotices.ts";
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

/** Each chat's kind of step, with `!` when it waits on the owner's side. */
const kinds = (shells: ReadonlyArray<OrchestrationV2ThreadShell>, known: Partial<Known> = {}) =>
  Object.fromEntries(
    [
      ...chatSteps(
        {
          shells: new Map(shells.map((entry) => [entry.id, entry])),
          turns: new Map(),
          asked: new Map(),
          tickets: new Map([
            ["INVR-1", { stage: 8, stageLabel: "In testing", blockedReason: null }],
          ]),
          unreadable: new Set(),
          settings: new Set(),
          notices: [],
          holds: () => false,
          ...known,
        },
        NOW,
      ),
    ].map(([id, chat]) => [id, chat.asideUntil === null ? chat.step.kind : "aside"]),
  );

describe("chatSteps", () => {
  it("a coordinator that moved to another account takes the ticket, its question and its units along", () => {
    const shells = [
      shell("old", { code: "INVR-1", at: 1 }),
      shell("unit", { code: "INVR-1", parent: "old", at: 2, ...running() }),
      shell("new", { code: "INVR-1", at: 5 }),
    ];
    const turns = new Map([["old", wrapUp(4)]]);
    assert.deepStrictEqual(kinds(shells, { turns }), {
      old: "none",
      unit: "working",
      new: "units",
    });
    // The old one still asks while nothing took over.
    assert.deepStrictEqual(kinds([shells[0]!], { turns }), { old: "ask" });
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

/** The service over the real tables, with the chats, Invoyer and the holds in the test's hands. */
const start = Effect.fn("startNextSteps")(function* (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  reachable = true,
) {
  const open = new Map(shells.map((entry) => [entry.id as string, entry]));
  const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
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
              Effect.sync(() => ({
                snapshotSequence: 7,
                threads: [...open.values()].filter(
                  (entry) => threadIds === undefined || threadIds.includes(entry.id),
                ),
              })),
            getThreadRecords: () =>
              Effect.succeed({
                turnItems: [
                  {
                    type: "user_input_request",
                    questions: [
                      { header: "Testing", question: "Confirm smoke-pass 3f9a1c0e" },
                      { header: "Next", question: "Ship it?" },
                    ],
                  },
                ],
              }),
            streamDomainEventsFrom: () => Stream.fromPubSub(events),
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
          Layer.succeed(OwnerNotices, {
            topics: Stream.fromPubSub(topics),
            list: () => Effect.sync(() => [...notices]),
          } as never),
          Layer.succeed(HarnessGate, { settingsCards: () => Effect.succeed([]) } as never),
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
  yield* Queue.take(heard);
  return {
    open,
    held,
    stages,
    invoyer,
    heard,
    step: (id: string): HarnessNextStep | undefined => seen.get(id)?.step,
    aside: (id: string) => seen.get(id)?.asideUntil,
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
        note: null,
      });
      yield* live.changed("coord", null);
      live.stages.set("INVR-1", 10);
      yield* live.changed("coord", coord);
      assert.deepStrictEqual(live.step("coord"), {
        kind: "stage",
        stage: 10,
        stageLabel: null,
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
      assert.deepInclude(live.step("coord"), { note: null });
      // What an agent said in a turn that ended well is no reason why the chat stopped.
      yield* live.changed("coord", shell("coord", { code: "INVR-1" }));
      assert.deepInclude(live.step("coord"), { kind: "stage", note: null });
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
      const live = yield* start([shell("coord", { code: "INVR-1" })], false);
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
});
