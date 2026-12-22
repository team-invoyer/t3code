import {
  HARNESS_SETTINGS_PENDING_ERROR_CODE,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";
import {
  HarnessChatStep,
  type HarnessNextSteps,
  type HarnessSignoff,
  isSubSession,
} from "@t3tools/contracts/harnessSessions";
import type { TicketErrorReason } from "@t3tools/contracts/tickets";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import { ccdTurnEventOf } from "@t3tools/shared/ccdTurnEvent";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { isSnoozed } from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { TicketService, type TicketReading } from "../tickets/TicketService.ts";
import { CutRuns } from "../units/CutRuns.ts";
import { pushNoticeTopic } from "../units/HarnessEngine.ts";
import { noticeAnswered, type OwnerNotice, OwnerNotices } from "../waiting/OwnerNotices.ts";
import { type ChatFacts, nextStepOf, type TicketStanding } from "./nextStep.ts";
import { signoffIn } from "./signoff.ts";

// Every open chat's next step, kept in memory and worked out again only when a chat, its ticket,
// its pull request or its sub-sessions change. Nothing is polled; the only timers are the end of
// a "Later" and another try at an Invoyer that did not answer.

type Shell = OrchestrationV2ThreadShell;
type Turn = Pick<ChatFacts, "plan" | "wrapUp">;
interface Asked {
  readonly questions: number;
  readonly signoff: HarnessSignoff | null;
}
const NOTHING_ASKED: Asked = { questions: 1, signoff: null };

/** What the steps are worked out from. */
export interface Known {
  /** Every open thread, Claude's own subagents included: one of those can ask something too. */
  readonly shells: ReadonlyMap<string, Shell>;
  readonly turns: ReadonlyMap<string, Turn>;
  readonly asked: ReadonlyMap<string, Asked>;
  readonly tickets: ReadonlyMap<string, TicketStanding>;
  /** Tickets Invoyer did not give when they were last asked for. */
  readonly unreadable: ReadonlySet<string>;
  /** Chats that can't start before the owner approves their folder's settings. */
  readonly settings: ReadonlySet<string>;
  /** What the owner was told and has not dismissed. */
  readonly notices: ReadonlyArray<OwnerNotice>;
  readonly holds: (shell: Shell) => boolean;
}

const ms = (at: DateTime.Utc | null | undefined) => (at == null ? 0 : DateTime.toEpochMillis(at));
const isChat = (shell: Shell) => isListedThreadLineage(shell.lineage) || isSubSession(shell);

/** Requests that never come to the owner: re-auth is the app's, a dynamic tool call the client's. */
const NOT_THE_OWNERS = new Set(["auth_refresh", "dynamic_tool_call"]);
const pendingOf = (shell: Shell | undefined) => {
  const pending = shell?.pendingRuntimeRequest;
  return pending == null || NOT_THE_OWNERS.has(pending.kind) ? null : pending;
};

/** `shell`, then the open threads above it. */
function* chain(shell: Shell, shells: Known["shells"]) {
  const seen = new Set<Shell>();
  let at: Shell | undefined = shell;
  while (at !== undefined && !seen.has(at)) {
    yield at;
    seen.add(at);
    const parent: string | null = at.lineage.parentThreadId;
    at = parent === null ? undefined : shells.get(parent);
  }
}
const nearest = (shell: Shell, shells: Known["shells"], is: (candidate: Shell) => boolean) => {
  for (const at of chain(shell, shells)) if (is(at)) return at;
  return undefined;
};
const rootOf = (shell: Shell, shells: Known["shells"]) =>
  nearest(shell, shells, ({ lineage }) => isListedThreadLineage(lineage));

/**
 * The one chat that carries each open ticket: its newest coordinator, else its newest fork. A
 * coordinator that moved to another account leaves the older one open, which must not ask twice.
 */
function ticketChats(shells: Known["shells"]): ReadonlyMap<string, Shell> {
  const found = new Map<string, Shell>();
  const newer = (a: Shell, b: Shell) => {
    const roots =
      Number(a.lineage.parentThreadId === null) - Number(b.lineage.parentThreadId === null);
    return roots === 0 ? ms(a.createdAt) > ms(b.createdAt) : roots > 0;
  };
  for (const shell of shells.values()) {
    const code = isListedThreadLineage(shell.lineage) ? ticketCodeOf(shell) : null;
    if (code === null) continue;
    const seen = found.get(code);
    if (seen === undefined || newer(shell, seen)) found.set(code, shell);
  }
  return found;
}

export function chatSteps(known: Known, now: number): ReadonlyMap<string, HarnessChatStep> {
  const { shells } = known;
  const chats = [...shells.values()].filter(isChat);
  const carriers = ticketChats(shells);
  const running = (shell: Shell) =>
    shell.activeRunId !== null || (shell.activityRunStatus ?? null) !== null;

  /** The thread that asks for a chat: itself, else one of Claude's own subagents under it. */
  const asking = new Map<string, Shell>();
  for (const shell of shells.values()) {
    if (pendingOf(shell) === null) continue;
    const chat = nearest(shell, shells, isChat);
    if (chat !== undefined && (chat === shell || !asking.has(chat.id))) asking.set(chat.id, shell);
  }

  const units = new Map<string, Array<string>>();
  for (const shell of chats) {
    if (!isSubSession(shell) || !(running(shell) || known.holds(shell))) continue;
    const root = rootOf(shell, shells);
    const code = ticketCodeOf(root ?? shell);
    const home = (code === null ? undefined : carriers.get(code)) ?? root;
    if (home !== undefined) units.set(home.id, [...(units.get(home.id) ?? []), shell.title]);
  }

  const requestOf = (shell: Shell): ChatFacts["request"] => {
    const pending = pendingOf(asking.get(shell.id));
    if (pending !== null) {
      const { questions, signoff } = known.asked.get(pending.id) ?? NOTHING_ASKED;
      const request =
        pending.kind !== "user_input"
          ? "command"
          : pending.userOnly === true
            ? "secret"
            : "questions";
      return { request, questions, signoff };
    }
    const request = known.settings.has(shell.id)
      ? "settings"
      : (shell.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)
        ? "action"
        : (shell.pendingGuestMessageCount ?? 0) > 0
          ? "guest"
          : null;
    return request === null ? null : { request, questions: 0, signoff: null };
  };

  /**
   * The supervisor's word that a chat no longer goes on by itself. Listed once, by its step, the
   * chat would otherwise lose why. After a turn that ended well a notice is only an alert.
   */
  const noteOf = (shell: Shell) => {
    const notice = known.notices.find(({ id }) => id === pushNoticeTopic(shell.id));
    return shell.status !== "failed" || notice === undefined || noticeAnswered(notice, shell)
      ? null
      : `${notice.title} · ${notice.body}`;
  };

  return new Map(
    chats.map((shell) => {
      const turn = known.turns.get(shell.id) ?? { plan: null, wrapUp: null };
      const unit = isSubSession(shell);
      const root = unit ? rootOf(shell, shells) : undefined;
      const code = unit ? null : ticketCodeOf(shell);
      const carrier = code === null ? undefined : carriers.get(code);
      const link = visibleThreadPullRequests(shell.pullRequests ?? []).at(-1);
      const mergedAt = link?.snapshot?.mergedAt;
      const wroteAt = ms(shell.latestUserAuthoredMessageAt);
      const ownerActedAt = Math.max(
        wroteAt,
        // Merging answers whatever the chat asked before it.
        mergedAt == null ? 0 : Date.parse(mergedAt),
        // The chat the ticket moved to took its question along.
        carrier !== undefined && carrier !== shell && shell.lineage.parentThreadId === null
          ? ms(carrier.createdAt)
          : 0,
      );
      const isRunning = running(shell);
      const request = requestOf(shell);
      const step = nextStepOf({
        ...turn,
        request,
        held: !known.holds(shell)
          ? null
          : shell.lastErrorClass === "usage_limit"
            ? "limit"
            : "unreachable",
        running: isRunning,
        units: units.get(shell.id) ?? [],
        ownerActedAt,
        ticket:
          code !== null && carrier === shell
            ? { code, failed: known.unreadable.has(code), ...known.tickets.get(code) }
            : null,
        pullRequest: link?.snapshot == null ? null : { number: link.number, ...link.snapshot },
        note: noteOf(shell),
        unit: unit
          ? { reportsTo: root === undefined ? null : (ticketCodeOf(root) ?? root.title) }
          : null,
      });
      const endedAt = ms(shell.latestRunCompletedAt) || ms(shell.createdAt);
      const since =
        step.kind === "request"
          ? ms(pendingOf(asking.get(shell.id))?.createdAt) || endedAt
          : step.kind === "ask"
            ? turn.wrapUp!.at
            : isRunning
              ? ms(shell.activityRunStartedAt ?? shell.latestRunRequestedAt) || endedAt
              : endedAt;
      // T3 keeps a snooze through finished turns; here anything new in the chat ends it.
      const newest = Math.max(ms(shell.latestRunCompletedAt), wroteAt, turn.wrapUp?.at ?? 0);
      const aside = isSnoozed(shell, now) && newest <= ms(shell.snoozedAt);
      return [
        shell.id as string,
        {
          threadId: shell.id,
          since: DateTime.formatIso(DateTime.makeUnsafe(since)),
          asideUntil: aside ? DateTime.formatIso(shell.snoozedUntil!) : null,
          step,
        },
      ] as const;
    }),
  );
}

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

/** The turn after one more finished `update_plan` or `wrap_up`. */
function withTool(
  turn: Turn,
  item: Pick<ToolItem, "type" | "toolName" | "output">,
  at: number,
): Turn {
  const event = ccdTurnEventOf(item);
  if (event?.type === "turn.plan") return { ...turn, plan: { items: event.items, at } };
  if (event?.type !== "turn.wrapUp") return turn;
  return {
    ...turn,
    wrapUp: {
      ask: event.ask ?? null,
      recap: event.recap,
      actions: event.actions.slice(0, 2).map((action) => action.label),
      finished: event.blocked !== true,
      at,
    },
  };
}

const TURN_TOOLS: ReadonlyArray<string> = [CCD_TOOL_NAMES.updatePlan, CCD_TOOL_NAMES.wrapUp];
const TurnRow = Schema.Struct({
  thread_id: Schema.String,
  at: Schema.String,
  tool: Schema.String,
  output: Schema.NullOr(Schema.fromJsonString(Schema.Unknown)),
});
const decodeTurnRows = Schema.decodeUnknownEffect(Schema.Array(TurnRow));

/** Each chat's last plan and last wrap-up, from before this server started too. */
const readTurns = Effect.fn("NextSteps.readTurns")(function* (threadIds: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* decodeTurnRows(
    yield* sql`
      SELECT
        item.thread_id AS thread_id,
        item.updated_at AS at,
        json_extract(item.payload_json, '$.toolName') AS tool,
        json_extract(item.payload_json, '$.output') AS output,
        -- SQLite takes the other columns from the row that holds the maximum.
        MAX(item.ordinal) AS ordinal
      FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
      WHERE ${sql.in("item.thread_id", threadIds)}
        AND item.type = 'dynamic_tool' AND item.status = 'completed'
        -- Tool results can be large: a text search passes most by without parsing them.
        AND instr(item.payload_json, 'mcp__ccd_turn__') > 0
        AND json_extract(item.payload_json, '$.toolName') IN (${CCD_TOOL_NAMES.updatePlan}, ${CCD_TOOL_NAMES.wrapUp})
        AND run.status IS NOT 'rolled_back'
      GROUP BY item.thread_id, json_extract(item.payload_json, '$.toolName')
    `,
  );
  const turns = new Map<string, Turn>(threadIds.map((id) => [id, { plan: null, wrapUp: null }]));
  for (const row of rows) {
    const item = { type: "dynamic_tool", toolName: row.tool, output: row.output } as const;
    turns.set(row.thread_id, withTool(turns.get(row.thread_id)!, item, Date.parse(row.at)));
  }
  return turns;
});

/** What a domain event says about a step, if anything. */
interface Change {
  readonly threadId?: string;
  readonly item?: ToolItem;
  /** Its history changed: read its plan and wrap-up again. */
  readonly reread?: true;
  readonly reading?: TicketReading;
}

const CHAT_EVENT = /^(?:thread|run|runtime-request)\./u;

function changeOf(event: OrchestrationV2DomainEvent): Change | null {
  const { threadId } = event;
  if (event.type === "turn-item.updated") {
    const item = event.payload;
    if (item.type === "dynamic_tool") {
      return item.status === "completed" && TURN_TOOLS.includes(item.toolName ?? "")
        ? { threadId, item }
        : null;
    }
    return turnItemCanChangeUserWait(item) ? { threadId } : null;
  }
  if (event.type === "run.updated" && event.payload.status === "rolled_back") {
    return { threadId, reread: true };
  }
  return CHAT_EVENT.test(event.type) && event.type !== "thread.visit-recorded"
    ? { threadId }
    : null;
}

/** A burst of events is one change: the end of a turn alone writes several. */
const COALESCE = Duration.millis(50);
const RETRY_FIRST_MS = 60_000;
const RETRY_LAST_MS = 5 * 60_000;
/** Invoyer may answer later; any other refusal stands until something in the chat changes. */
const LATER: ReadonlySet<TicketErrorReason> = new Set([
  "unreachable",
  "unauthenticated",
  "rate-limited",
]);

const sameStep = Schema.toEquivalence(HarnessChatStep);

/** What a subscriber that knows `before` needs to know `after`. */
function stepChanges(
  before: ReadonlyMap<string, HarnessChatStep> | null,
  after: ReadonlyMap<string, HarnessChatStep>,
): HarnessNextSteps {
  return {
    reset: before === null,
    steps: [...after.values()].filter((chat) => before?.get(chat.threadId) !== chat),
    gone: before === null ? [] : [...before.keys()].filter((id) => !after.has(id)),
  };
}

export class NextSteps extends Context.Service<
  NextSteps,
  {
    /** Every open chat's step first, then each change. */
    readonly changes: Stream.Stream<HarnessNextSteps>;
    /** Something the steps read changed outside the chats, such as an approved folder. */
    readonly refresh: Effect.Effect<void>;
  }
>()("t3/harness/steps/NextSteps") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const tickets = yield* TicketService;
  const notices = yield* OwnerNotices;
  const gate = yield* HarnessGate;
  const cutRuns = yield* CutRuns;
  const sql = yield* SqlClient.SqlClient;

  const queue = yield* Queue.unbounded<Change>();
  const steps = yield* SubscriptionRef.make<ReadonlyMap<string, HarnessChatStep> | null>(null);

  const known = {
    shells: new Map<string, Shell>(),
    turns: new Map<string, Turn>(),
    asked: new Map<string, Asked>(),
    tickets: new Map<string, TicketStanding>(),
    unreadable: new Set<string>(),
    settings: new Set<string>(),
    notices: [] as ReadonlyArray<OwnerNotice>,
    holds: (shell: Shell) =>
      shell.status === "failed" &&
      shell.latestRunId !== null &&
      cutRuns.waits({ threadId: shell.id, runId: shell.latestRunId }),
  };
  /** Tickets to read: never read yet, or a turn that may have moved them ended. */
  const stale = new Set<string>();
  let noticesRead = false;
  let reading = false;
  let retry = { at: 0, after: RETRY_FIRST_MS };

  const readTickets = Effect.fn("NextSteps.readTickets")(function* (codes: ReadonlyArray<string>) {
    const outcome = yield* Effect.forEach(
      codes,
      (code) =>
        tickets.get(code).pipe(
          Effect.tap(({ stage, stageLabel, blockedReason }) =>
            Queue.offer(queue, { reading: { code, stage, stageLabel, blockedReason } }),
          ),
          Effect.catchIf(
            (error) => !LATER.has(error.reason),
            () => Effect.sync(() => void known.unreadable.add(code)),
          ),
        ),
      // The first ticket Invoyer does not give now ends the round instead of asking for the rest.
      { concurrency: 4, discard: true },
    ).pipe(Effect.option);
    if (Option.isSome(outcome)) {
      retry = { at: 0, after: RETRY_FIRST_MS };
    } else {
      for (const code of codes) {
        stale.add(code);
        known.unreadable.add(code);
      }
      const now = yield* Clock.currentTimeMillis;
      retry = { at: now + retry.after, after: Math.min(retry.after * 2, RETRY_LAST_MS) };
    }
    reading = false;
    yield* Queue.offer(queue, {});
  });

  const askTickets = Effect.fnUntraced(function* (now: number) {
    const open = ticketChats(known.shells);
    // A ticket without a chat can move unseen; it is read again when a chat opens on it.
    for (const codes of [known.tickets, known.unreadable, stale]) {
      for (const code of codes.keys()) if (!open.has(code)) codes.delete(code);
    }
    if (reading || retry.at > now) return;
    const codes = [...open.keys()].filter(
      (code) => stale.has(code) || !(known.tickets.has(code) || known.unreadable.has(code)),
    );
    if (codes.length === 0) return;
    reading = true;
    // A turn that ends while these are read marks its ticket again.
    for (const code of codes) stale.delete(code);
    yield* Effect.forkScoped(readTickets(codes));
  });

  /** How many questions a chat asks, and whether one of them is a sign-off. */
  const readAsked = Effect.fn("NextSteps.readAsked")(function* (
    shell: Shell,
    id: RuntimeRequestId,
  ) {
    const { turnItems } = yield* engine.getThreadRecords(shell.id, ["turnItems"], {
      turnItemTypes: ["user_input_request", "approval_request"],
      turnItemRequestIds: [id],
    });
    const item = turnItems.at(-1);
    if (item?.type === "user_input_request") {
      const text = item.questions.flatMap(({ header, question }) => [header, question]).join("\n");
      return { questions: item.questions.length, signoff: signoffIn(text) };
    }
    if (item?.type === "approval_request") {
      const text = [item.prompt, item.reason].filter(Boolean).join("\n");
      return { questions: 1, signoff: signoffIn(text) };
    }
    return NOTHING_ASKED;
  });

  const learn = Effect.fnUntraced(function* (changes: ReadonlyArray<Change>) {
    const threadIds = [...new Set(changes.flatMap(({ threadId }) => threadId ?? []))];
    if (threadIds.length > 0) {
      const { threads } = yield* engine.getShellSnapshot({
        location: "active",
        threadIds: threadIds.map((id) => ThreadId.make(id)),
      });
      const open = new Map(threads.map((shell) => [shell.id as string, shell]));
      for (const id of threadIds) {
        const before = known.shells.get(id);
        const shell = open.get(id);
        if (shell === undefined) {
          known.shells.delete(id);
          known.turns.delete(id);
          continue;
        }
        known.shells.set(id, shell);
        if (before !== undefined && before.activeRunId !== null && shell.activeRunId === null) {
          const code = ticketCodeOf(shell);
          if (code !== null) stale.add(code);
        }
      }
    }
    for (const { threadId, item, reread, reading: ticket } of changes) {
      if (ticket !== undefined) {
        const { code, ...standing } = ticket;
        known.tickets.set(code, standing);
        known.unreadable.delete(code);
      }
      if (threadId === undefined) continue;
      if (reread) known.turns.delete(threadId);
      const turn = known.turns.get(threadId);
      // Not read yet: the read below sees this item too.
      if (item !== undefined && turn !== undefined) {
        known.turns.set(threadId, withTool(turn, item, ms(item.updatedAt)));
      }
    }
  });

  const complete = Effect.fnUntraced(function* () {
    const shells = [...known.shells.values()];
    const unknown = shells.filter((shell) => isChat(shell) && !known.turns.has(shell.id));
    if (unknown.length > 0) {
      const turns = yield* readTurns(unknown.map((shell) => shell.id)).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      for (const [id, turn] of turns) known.turns.set(id, turn);
    }
    const open = new Set<string>();
    for (const shell of shells) {
      const pending = pendingOf(shell);
      if (pending === null) continue;
      open.add(pending.id);
      if (!known.asked.has(pending.id)) {
        known.asked.set(pending.id, yield* readAsked(shell, pending.id));
      }
    }
    for (const id of known.asked.keys()) if (!open.has(id)) known.asked.delete(id);
    if (!noticesRead) {
      known.notices = yield* notices.list();
      noticesRead = true;
    }
    const unsettled = shells.some(
      (shell) => shell.lastErrorCode === HARNESS_SETTINGS_PENDING_ERROR_CODE,
    );
    known.settings = new Set(
      unsettled ? (yield* gate.settingsCards()).flatMap((card) => card.threadIds) : [],
    );
  });

  // Only this fiber writes the steps. A chat that stands as before keeps its entry, so what a
  // subscriber has yet to hear is found by comparing entries.
  const publish = Effect.fnUntraced(function* (now: number) {
    const before = yield* SubscriptionRef.get(steps);
    let changed = false;
    const after = new Map<string, HarnessChatStep>();
    for (const [id, chat] of chatSteps(known, now)) {
      const old = before?.get(id);
      const same = old !== undefined && sameStep(old, chat);
      after.set(id, same ? old : chat);
      changed ||= !same;
    }
    if (changed || before?.size !== after.size) yield* SubscriptionRef.set(steps, after);
  });

  const apply = Effect.fn("NextSteps.apply")(function* (changes: ReadonlyArray<Change>) {
    yield* learn(changes);
    yield* complete();
    const now = yield* Clock.currentTimeMillis;
    yield* publish(now);
    yield* askTickets(now);
  });

  /** How long until a "Later" ends or Invoyer is asked again. */
  const nextWake = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;
    const wakes = [...known.shells.values()].map((shell) => ms(shell.snoozedUntil));
    if (!reading) wakes.push(retry.at);
    const due = wakes.filter((at) => at > now);
    return due.length === 0 ? null : Math.min(...due) - now;
  });

  const run = Effect.gen(function* () {
    const snapshot = yield* engine.getShellSnapshot({ location: "active" });
    for (const shell of snapshot.threads) known.shells.set(shell.id, shell);
    yield* Effect.forkScoped(
      Stream.runForEach(engine.streamDomainEventsFrom(snapshot.snapshotSequence), (event) => {
        const change = changeOf(event);
        return change === null ? Effect.void : Queue.offer(queue, change);
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Resolver next steps: watch stopped", cause)),
      ),
    );
    yield* Effect.forkScoped(
      Stream.runForEach(tickets.readings, (ticket) => Queue.offer(queue, { reading: ticket })),
    );
    // A run on hold also ends its wait without a thread event; taking its notice back says so.
    yield* Effect.forkScoped(
      Stream.runForEach(notices.topics, () =>
        Effect.suspend(() => {
          noticesRead = false;
          return Queue.offer(queue, {});
        }),
      ),
    );
    yield* apply([]);
    while (true) {
      const wake = yield* nextWake();
      const first = yield* wake === null
        ? Effect.asSome(Queue.take(queue))
        : Queue.take(queue).pipe(Effect.timeoutOption(Math.min(wake, 2 ** 31 - 1)));
      if (Option.isSome(first)) yield* Effect.sleep(COALESCE);
      yield* apply([...Option.toArray(first), ...(yield* Queue.clear(queue))]).pipe(
        Effect.catchCause((cause) => Effect.logError("Resolver next steps: not updated", cause)),
      );
    }
  });

  yield* forkParked(
    run.pipe(
      Effect.scoped,
      Effect.catchCause((cause) => Effect.logError("Resolver next steps stopped", cause)),
    ),
  );

  return NextSteps.of({
    changes: SubscriptionRef.changes(steps).pipe(
      Stream.filter((all) => all !== null),
      Stream.mapAccum(
        (): ReadonlyMap<string, HarnessChatStep> | null => null,
        (before, after) => [after, [stepChanges(before, after)]] as const,
      ),
    ),
    refresh: Queue.offer(queue, {}).pipe(Effect.asVoid),
  });
});

export const layer = Layer.effect(NextSteps, make);
