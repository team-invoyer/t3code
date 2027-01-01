import { type RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_SETTINGS_PENDING_ERROR_CODE,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";
import {
  HarnessChatStep,
  type HarnessNextSteps,
  type HarnessSignoff,
  type HarnessSubSessionApproval,
  isSubSession,
} from "@t3tools/contracts/harnessSessions";
import { ownPullRequest, type TicketErrorReason } from "@t3tools/contracts/tickets";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import { ccdTurnEventOf } from "@t3tools/shared/ccdTurnEvent";
import { showsTasks } from "@t3tools/shared/sessionLook";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  isPullRequestWatchTask,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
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
import { baseHold, knownPullRequests } from "../tickets/pullRequestBase.ts";
import { sessionCodeOf, ticketCodeOf } from "../tickets/sessionRule.ts";
import {
  isMergedIn,
  newestChange,
  shownStage,
  type TestedChange,
  testedChange,
} from "../tickets/shownStage.ts";
import { TicketService, type TicketReading } from "../tickets/TicketService.ts";
import { HeldAnswers } from "../tests/HeldAnswers.ts";
import {
  commandsWait,
  isLiveChecked,
  liveCheckOf,
  liveStepShown,
  LiveSteps,
} from "../tests/LiveSteps.ts";
import { isLiveThread } from "../tests/liveThread.ts";
import { commandsHere } from "../tests/ownCommands.ts";
import { answeredTestQuestions, endedNotLive, ownersWord } from "../tests/testQuestions.ts";
import { TestStore } from "../tests/TestStore.ts";
import { firstLine } from "../units/board.ts";
import { CutRuns } from "../units/CutRuns.ts";
import { pushNoticeTopic } from "../units/HarnessEngine.ts";
import {
  CUT_STUCK_TOPIC,
  noticeAnswered,
  type OwnerNotice,
  OwnerNotices,
} from "../waiting/OwnerNotices.ts";
import {
  type ChatFacts,
  nextStepOf,
  openStep,
  planNow,
  stillAtIt,
  type TicketStanding,
} from "./nextStep.ts";
import { signoffIn, testTokenIn } from "./signoff.ts";

// Every open chat's next step, kept in memory and worked out again only when a chat, its ticket,
// its pull request or its sub-sessions change. Nothing is polled; the only timers are the end of
// a "Later" and another try at an Invoyer that did not answer.

type Shell = OrchestrationV2ThreadShell;
type Turn = Pick<ChatFacts, "plan" | "wrapUp">;
interface Asked {
  readonly questions: number;
  readonly signoff: HarnessSignoff | null;
  readonly minutes?: number;
  /** Its first line. A sign-off has none: its words are for the script that reads them. */
  readonly text?: string;
}
const NOTHING_ASKED: Asked = { questions: 1, signoff: null };
/** One of the two questions about a test of the new kind. */
const isAboutTest = ({ signoff }: Asked) => signoff === "test-ok" || signoff === "go-live";
const toldBy = (
  signoff: HarnessSignoff | null,
  words: string | undefined,
): Pick<Asked, "signoff" | "text"> => {
  const text = signoff === null ? firstLine(words) : null;
  return { signoff, ...(text === null ? {} : { text }) };
};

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
  /** By ticket: the other computer that does its live step, while that waits or runs. */
  readonly live: ReadonlyMap<string, NonNullable<ChatFacts["live"]>>;
  /** By ticket: how its newest test stands. */
  readonly tested: ReadonlyMap<
    string,
    NonNullable<ChatFacts["test"]> & { readonly change?: TestedChange }
  >;
  /** By request: the pull request whose checks the owner's answer to it waits for. */
  readonly held: ReadonlyMap<string, number>;
  readonly holds: (shell: Shell) => boolean;
}

const ms = (at: DateTime.Utc | null | undefined) => (at == null ? 0 : DateTime.toEpochMillis(at));
const isoOf = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));

/** Something a sub-session needs from the owner, asked in its ticket's chat. */
interface Need {
  readonly at: number;
  readonly step: NonNullable<ChatFacts["carried"]>;
  readonly text: string | null;
  /** Null for what has no card in that chat. */
  readonly approval: HarnessSubSessionApproval | null;
}

/** Whether a thread has a next step of its own. */
export const isChat = (shell: Pick<Shell, "lineage" | "creationSource">) =>
  isListedThreadLineage(shell.lineage) || isSubSession(shell);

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

const activeAt = (shell: Shell) =>
  Math.max(
    ...[
      shell.createdAt,
      shell.latestUserAuthoredMessageAt,
      shell.latestRunRequestedAt,
      shell.latestRunCompletedAt,
    ].map(ms),
  );

/** For each key, the one of its chats that was active last. */
function lastActive(shells: Iterable<Shell>, keyOf: (shell: Shell) => string | null) {
  const found = new Map<string, Shell>();
  for (const shell of shells) {
    const key = isListedThreadLineage(shell.lineage) ? keyOf(shell) : null;
    if (key === null) continue;
    const seen = found.get(key);
    if (seen === undefined || activeAt(shell) > activeAt(seen)) found.set(key, shell);
  }
  return found;
}

/**
 * The one chat that carries what each open ticket's stage says. Whatever a chat asks itself and
 * the pull request it has stay with it, whichever chat carries the ticket.
 */
const ticketChats = (shells: Known["shells"]): ReadonlyMap<string, Shell> =>
  lastActive(shells.values(), ticketCodeOf);

const pullRequestOf = (shell: Shell) => ownPullRequest(shell.pullRequests ?? []);
/** Only chats on the same ticket can take a pull request's step from each other. */
const pullRequestKey = (shell: Shell) => {
  const link = pullRequestOf(shell);
  const code = ticketCodeOf(shell);
  return link === undefined || code === null
    ? null
    : `${code} ${link.host}/${link.repository}#${link.number}`.toLowerCase();
};

/** How far the chat's task list is. One that a wrap-up closed says nothing about a later turn. */
function tasksOf(turn: Turn, isRunning: boolean, goesOn: boolean) {
  const plan = planNow(turn, goesOn);
  if (plan === null || plan.items.length === 0 || (plan.closed && isRunning)) return null;
  const { items } = plan;
  return { done: items.filter(({ status }) => status === "completed").length, of: items.length };
}

/**
 * A command the agent did not mark as a wait may be a dev server that never ends. While the chat's
 * task list is open it counts as a wait, but no longer than this after the turn.
 */
const UNMARKED_WAIT_MS = 60 * 60_000;
const unmarkedUntil = (shell: Shell) =>
  (shell.pendingBackgroundTasks ?? []).some(
    (task) => task.kind === "command" && task.awaited !== true,
  )
    ? ms(shell.latestRunCompletedAt) + UNMARKED_WAIT_MS
    : 0;

/** What goes on in a chat whose turn ended well, and wakes it without the owner. */
function backgroundOf(
  shell: Shell,
  turn: Turn | undefined,
  shells: Known["shells"],
  now: number,
): ChatFacts["background"] {
  const tasks = shell.pendingBackgroundTasks ?? [];
  if (shell.status !== "completed" || backgroundWorkNeedsUserAction(tasks)) return null;
  const own = tasks.filter((task) => {
    if (task.kind !== "subagent" || task.childThreadId == null) return true;
    // A sub-session counts by what it does itself, and one that is archived does nothing.
    const child = shells.get(task.childThreadId);
    return child !== undefined && !isSubSession(child);
  });
  const isOpen = unmarkedUntil(shell) > now && turn !== undefined && openStep(turn, false) !== null;
  const wakes = own.filter(
    (task) =>
      backgroundWorkHoldsCompletion([task]) ||
      monitorHoldsWakeCompletion({ ...shell, pendingBackgroundTasks: [task] }) ||
      (isOpen && task.kind === "command"),
  );
  if (wakes.length === 0) return null;
  const work = wakes.find((task) => !isPullRequestWatchTask(task));
  return { name: (work ?? wakes[0]!).description ?? null, checks: work === undefined };
}

export function chatSteps(known: Known, now: number): ReadonlyMap<string, HarnessChatStep> {
  const { shells } = known;
  const chats = [...shells.values()].filter(isChat);
  const carriers = ticketChats(shells);
  const pullRequests = lastActive(shells.values(), pullRequestKey);
  const others = knownPullRequests(
    [...shells.values()].flatMap((shell) => shell.pullRequests ?? []),
  );
  const running = (shell: Shell) =>
    shell.activeRunId !== null || (shell.activityRunStatus ?? null) !== null;

  const background = new Map(
    chats.flatMap((shell) => {
      const work = running(shell)
        ? null
        : backgroundOf(shell, known.turns.get(shell.id), shells, now);
      return work === null ? [] : [[shell.id as string, work] as const];
    }),
  );

  /** The threads that ask in a chat: itself first, then Claude's own subagents under it. */
  const asking = new Map<string, ReadonlyArray<Shell>>();
  for (const shell of shells.values()) {
    const pending = pendingOf(shell);
    if (pending === null || known.held.has(pending.id)) continue;
    const chat = nearest(shell, shells, isChat);
    if (chat === undefined) continue;
    const others = asking.get(chat.id) ?? [];
    asking.set(chat.id, chat === shell ? [shell, ...others] : [...others, shell]);
  }

  const units = new Map<string, Array<string>>();
  /** Those with a sub-session that is in a turn, or goes on with it by itself. */
  const withTurn = new Set<string>();
  for (const shell of chats) {
    const isAtWork = running(shell) || background.has(shell.id) || known.holds(shell);
    if (!isSubSession(shell) || !isAtWork) continue;
    const root = rootOf(shell, shells);
    const code = ticketCodeOf(root ?? shell);
    // A coordinator that moved to another account left them under the old chat.
    for (const home of new Set([root, code === null ? undefined : carriers.get(code)])) {
      if (home === undefined) continue;
      units.set(home.id, [...(units.get(home.id) ?? []), shell.title]);
      if (!background.has(shell.id)) withTurn.add(home.id);
    }
  }

  /** Where the owner answers for a sub-session: the chat its ticket has now, else the one above it. */
  const ticketChatOf = (session: Shell) => {
    const root = rootOf(session, shells);
    const code = ticketCodeOf(root ?? session);
    return (code === null ? undefined : carriers.get(code)) ?? root;
  };

  const askedBy = (pending: NonNullable<ReturnType<typeof pendingOf>>) => {
    const { text = null, ...asked } = known.asked.get(pending.id) ?? NOTHING_ASKED;
    const request =
      pending.kind !== "user_input"
        ? ("command" as const)
        : pending.userOnly === true
          ? ("secret" as const)
          : ("questions" as const);
    return { text, request: { request, ...asked } };
  };
  const requestOf = (shell: Shell): ChatFacts["request"] => {
    const pending = pendingOf(asking.get(shell.id)?.[0]);
    if (pending !== null) return askedBy(pending).request;
    const request = known.settings.has(shell.id)
      ? "settings"
      : (shell.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)
        ? "action"
        : (shell.pendingGuestMessageCount ?? 0) > 0
          ? "guest"
          : null;
    return request === null ? null : { request, questions: 0, signoff: null };
  };

  const noticeFor = (shell: Shell, topic: string) =>
    known.notices.find((notice) => notice.id === topic && !noticeAnswered(notice, shell));
  /**
   * The supervisor's word that a chat no longer goes on by itself. Listed once, by its step, the
   * chat would otherwise lose why. After a turn that ended well a notice is only an alert.
   */
  const noteOf = (shell: Shell) => {
    const notice = noticeFor(shell, pushNoticeTopic(shell.id));
    return shell.status !== "failed" || notice === undefined
      ? null
      : `${notice.title} · ${notice.body}`;
  };

  /** What each ticket's chat asks the owner for its sub-sessions, the longest wait first. */
  const carried = new Map<string, ReadonlyArray<Need>>();
  /** What each sub-session itself has waited for longest. */
  const asks = new Map<string, Need>();
  const byWait = (left: Need, right: Need) => left.at - right.at;
  for (const shell of chats) {
    const chat = isSubSession(shell) ? ticketChatOf(shell) : undefined;
    if (chat === undefined) continue;
    const session = { threadId: shell.id, title: shell.title };
    const needs = (asking.get(shell.id) ?? []).map((asker): Need => {
      const pending = pendingOf(asker)!;
      const at = ms(pending.createdAt);
      const { text, request } = askedBy(pending);
      return {
        at,
        step: { kind: "request", ...request, from: session },
        text,
        approval:
          request.request === "command"
            ? { threadId: asker.id, requestId: pending.id, session, since: isoOf(at) }
            : null,
      };
    });
    const request = needs.length === 0 ? requestOf(shell) : null;
    if (request !== null) {
      const askedAt = (shell.pendingBackgroundTasks ?? []).flatMap((task) =>
        task.needsUserAction === true && task.needsUserActionAt !== undefined
          ? [Date.parse(task.needsUserActionAt)]
          : [],
      );
      const at = Math.max(...askedAt, 0) || ms(shell.latestRunCompletedAt) || ms(shell.createdAt);
      needs.push({
        at,
        step: { kind: "request", ...request, from: session },
        text: null,
        approval: null,
      });
    }
    const stuck = noticeFor(shell, `${CUT_STUCK_TOPIC}${shell.id}`);
    if (stuck !== undefined) {
      const at = Date.parse(stuck.since);
      needs.push({
        at,
        step: { kind: "stuck", reason: stuck.body, from: session },
        text: null,
        approval: null,
      });
    }
    const [longest] = needs.toSorted(byWait);
    if (longest !== undefined) asks.set(shell.id, longest);
    carried.set(chat.id, [...(carried.get(chat.id) ?? []), ...needs].toSorted(byWait));
  }

  const listed = [...shells.values()].filter(({ lineage }) => isListedThreadLineage(lineage));
  const standings = new Map(
    [...carriers.keys()].flatMap((code) => {
      const standing = known.tickets.get(code);
      if (standing === undefined) return [];
      const shown = shownStage(
        standing,
        newestChange(code, listed, known.tested.get(code)?.change ?? null),
      );
      return [[code, shown === standing ? standing : { ...shown, invoyerStage: standing.stage }]];
    }),
  );

  return new Map(
    chats.map((shell) => {
      const turn = known.turns.get(shell.id) ?? { plan: null, wrapUp: null };
      const unit = isSubSession(shell);
      const root = unit ? rootOf(shell, shells) : undefined;
      const code = unit ? null : ticketCodeOf(shell);
      const link = pullRequestOf(shell);
      const mergedAt = link?.snapshot?.mergedAt;
      const wroteAt = ms(shell.latestUserAuthoredMessageAt);
      const ownerActedAt = Math.max(
        wroteAt,
        // Merging answers whatever the chat asked before it.
        mergedAt == null ? 0 : Date.parse(mergedAt),
      );
      const isRunning = running(shell);
      const needs = carried.get(shell.id) ?? [];
      const approvals = needs.flatMap(({ approval }) => approval ?? []);
      const [longest] = needs;
      const alsoAsking = new Set(needs.map(({ step }) => step.from?.threadId)).size - 1;
      const asksIn = unit ? ticketChatOf(shell) : undefined;
      const request = asksIn === undefined ? requestOf(shell) : null;
      const stuck =
        asksIn === undefined ? noticeFor(shell, `${CUT_STUCK_TOPIC}${shell.id}`) : undefined;
      const step = nextStepOf({
        ...turn,
        request,
        stuck: stuck?.body ?? null,
        carried:
          longest?.step.kind === "request"
            ? {
                ...longest.step,
                ...(longest.approval === null ? {} : { questions: approvals.length }),
                ...(alsoAsking > 0 ? { others: alsoAsking } : {}),
              }
            : (longest?.step ?? null),
        held: !known.holds(shell)
          ? null
          : shell.lastErrorClass === "usage_limit"
            ? "limit"
            : "unreachable",
        running: isRunning,
        background: background.get(shell.id) ?? null,
        units: units.get(shell.id) ?? [],
        unitsRest: !withTurn.has(shell.id),
        ownerActedAt,
        ticket:
          code === null
            ? null
            : {
                code,
                carried: carriers.get(code) === shell,
                failed: known.unreadable.has(code),
                ...standings.get(code),
              },
        pullRequest:
          link?.snapshot == null || pullRequests.get(pullRequestKey(shell) ?? "") !== shell
            ? null
            : {
                ...link.snapshot,
                number: link.number,
                hold: baseHold(
                  { number: link.number, baseBranch: link.snapshot.baseBranch },
                  link.stack?.layers ?? [],
                  [...(link.stack?.layers ?? []), ...others(link)],
                ),
              },
        live: (code === null ? undefined : known.live.get(code)) ?? null,
        test: (code === null ? undefined : known.tested.get(code)) ?? null,
        heldChecks: known.held.get(pendingOf(shell)?.id ?? "") ?? null,
        failed: shell.status === "failed",
        note: noteOf(shell),
        unit: unit
          ? { reportsTo: root === undefined ? null : (ticketCodeOf(root) ?? root.title) }
          : isLiveThread(shell)
            ? { reportsTo: sessionCodeOf(shell) }
            : null,
      });
      const endedAt = ms(shell.latestRunCompletedAt) || ms(shell.createdAt);
      const since =
        (step.kind === "request" || step.kind === "stuck") && step.from !== undefined
          ? longest!.at
          : step.kind === "request"
            ? ms(pendingOf(asking.get(shell.id)?.[0])?.createdAt) || endedAt
            : step.kind === "stuck"
              ? Date.parse(stuck!.since)
              : step.kind === "ask"
                ? turn.wrapUp!.at
                : isRunning
                  ? ms(shell.activityRunStartedAt ?? shell.latestRunRequestedAt) || endedAt
                  : endedAt;
      // T3 keeps a snooze through finished turns; here anything new in the chat ends it, also a
      // question from one of Claude's own subagents or one that waits outside the app.
      const newest = Math.max(
        ms(shell.latestRunCompletedAt),
        wroteAt,
        turn.wrapUp?.at ?? 0,
        ms(pendingOf(asking.get(shell.id)?.[0])?.createdAt),
        stuck === undefined ? 0 : Date.parse(stuck.since),
        ...needs.map(({ at }) => at),
        ...(shell.pendingBackgroundTasks ?? []).flatMap(({ needsUserActionAt }) =>
          needsUserActionAt === undefined ? [] : [Date.parse(needsUserActionAt)],
        ),
      );
      const aside = isSnoozed(shell, now) && newest <= ms(shell.snoozedAt);
      const own = asks.get(shell.id);
      const goesOn =
        background.has(shell.id) ||
        units.has(shell.id) ||
        (isRunning && stillAtIt({ ...turn, ownerActedAt }));
      const tasks = tasksOf(turn, isRunning, goesOn);
      const stage =
        code !== null && carriers.get(code) === shell ? standings.get(code)?.stage : undefined;
      return [
        shell.id as string,
        {
          threadId: shell.id,
          since: isoOf(since),
          asideUntil: aside ? DateTime.formatIso(shell.snoozedUntil!) : null,
          step,
          ...(approvals.length === 0 ? {} : { approvals }),
          ...(asksIn === undefined ? {} : { asksIn: asksIn.id }),
          ...(own === undefined ? {} : { asks: { step: own.step, text: own.text } }),
          ...(tasks === null || !showsTasks(step, tasks) ? {} : { tasks }),
          ...(stage === undefined ? {} : { stage }),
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

/** Each chat's last plan and last wrap-up, from before this server started too. */
const readTurns = Effect.fn("NextSteps.readTurns")(function* (threadIds: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly at: string;
    readonly tool: string;
    readonly output: unknown;
  }>`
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
      -- Tool results can be large: a text search passes most by without parsing them. One row
      -- with broken JSON must not fail the read for every chat.
      AND CASE WHEN instr(item.payload_json, 'mcp__ccd_turn__') > 0 AND json_valid(item.payload_json)
        THEN json_extract(item.payload_json, '$.toolName') IN (${CCD_TOOL_NAMES.updatePlan}, ${CCD_TOOL_NAMES.wrapUp})
        ELSE 0 END
      AND run.status IS NOT 'rolled_back'
    GROUP BY item.thread_id, json_extract(item.payload_json, '$.toolName')
  `;
  const turns = new Map<string, Turn>(threadIds.map((id) => [id, { plan: null, wrapUp: null }]));
  for (const row of rows) {
    const item = { type: "dynamic_tool", toolName: row.tool, output: row.output } as const;
    turns.set(row.thread_id, withTool(turns.get(row.thread_id)!, item, Date.parse(row.at)));
  }
  return turns;
});

/** What a domain event says about a step, if anything. */
interface Change {
  /** Every open thread, as the event watch starts: what came before may have been missed. */
  readonly all?: ReadonlyArray<Shell>;
  readonly threadId?: string;
  readonly item?: ToolItem;
  /** Its history changed: read its plan and wrap-up again. */
  readonly reread?: true;
  readonly reading?: TicketReading;
}

const CHAT_EVENT = /^(?:thread|run|runtime-request)\./u;

function changeOf(
  event: OrchestrationV2DomainEvent,
  shells: ReadonlyMap<string, Shell>,
): Change | null {
  const { threadId } = event;
  // The list of a chat's background work changes between its turns, without an event of the chat.
  if (event.type === "provider-thread.updated") {
    return event.payload.status === "active" ? null : { threadId };
  }
  if (event.type === "turn-item.updated") {
    const item = event.payload;
    if (item.type === "dynamic_tool") {
      return item.status === "completed" && TURN_TOOLS.includes(item.toolName ?? "")
        ? { threadId, item }
        : null;
    }
    const endsWork =
      turnItemUpdateCanEndBackgroundWork(item) &&
      (shells.get(threadId)?.pendingBackgroundTasks ?? []).length > 0;
    return endsWork || turnItemCanChangeUserWait(item) ? { threadId } : null;
  }
  if (event.type === "run.updated" && event.payload.status === "rolled_back") {
    return { threadId, reread: true };
  }
  return CHAT_EVENT.test(event.type) && event.type !== "thread.visit-recorded"
    ? { threadId }
    : null;
}

/**
 * How long a chat that waited for its own work, or for its sub-sessions, keeps that step once the
 * work is over: its wake starts moments later, and only without one is the owner needed.
 */
const WAKE_GAP_MS = 30_000;
const waitedForWork = ({ step }: HarnessChatStep) =>
  step.kind === "units" || (step.kind === "working" && step.background !== undefined);

/** A burst of events is one change: the end of a turn alone writes several. */
const COALESCE = Duration.millis(50);
/** A source that could not be read is left alone for this long, then read again. */
const REREAD_MS = 10_000;
const WATCH_AGAIN = Duration.seconds(10);
const RETRY_FIRST_MS = 60_000;
const RETRY_LAST_MS = 5 * 60_000;
/** Invoyer may answer later; any other refusal stands until something in the chat changes. */
const LATER: ReadonlySet<TicketErrorReason> = new Set([
  "unreachable",
  "unauthenticated",
  "rate-limited",
]);

const sameStep = Schema.toEquivalence(HarnessChatStep);

/** It works, or does so again without the owner, or with their word to one of its requests. */
const GOES_ON: ReadonlySet<HarnessChatStep["step"]["kind"]> = new Set([
  "working",
  "held",
  "units",
  "request",
]);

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
    /** The chat the owner acts in for this one: a sub-session's is its ticket's. */
    readonly asksIn: (threadId: string) => Effect.Effect<string>;
    /** The first line of what a chat asks the owner now, also for its sub-session; never a command. */
    readonly questionOf: (threadId: string) => Effect.Effect<string | null>;
    /** The one chat a ticket has now, by the same rule; null without an open one. */
    readonly ticketChat: (code: string) => Effect.Effect<string | null>;
    /** Whether that chat goes on by itself. As long as its step is unknown nothing says otherwise. */
    readonly goesOn: (code: string) => Effect.Effect<boolean>;
  }
>()("t3/harness/steps/NextSteps") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const tickets = yield* TicketService;
  const notices = yield* OwnerNotices;
  const gate = yield* HarnessGate;
  const cutRuns = yield* CutRuns;
  const tests = yield* TestStore;
  const liveSteps = yield* LiveSteps;
  const heldAnswers = yield* HeldAnswers;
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
    live: new Map<string, NonNullable<ChatFacts["live"]>>(),
    tested: new Map() as Known["tested"],
    held: new Map<string, number>(),
    holds: (shell: Shell) =>
      shell.status === "failed" &&
      shell.latestRunId !== null &&
      cutRuns.waits({ threadId: shell.id, runId: shell.latestRunId }),
  };
  /** Tickets to read: never read yet, or a turn that may have moved them ended. */
  const stale = new Set<string>();
  let noticesRead = false;
  /** What the owner said about the tests; an answer is a change of its chat. */
  let testsRead = false;
  /**
   * An agent wrote into a test, or is about to be asked about it. File events can be late or never
   * come, so its files are read again at these moments whatever the folder's watch says.
   */
  let recordsStale = false;
  /** Chats whose plan and wrap-up were read; the events tell the rest. */
  const turnsRead = new Set<string>();
  /** Changes in chats that could not be read then. */
  let missed: ReadonlyArray<Change> = [];
  /** Sources that could not be read, and when to try again. */
  const paused = new Map<string, number>();
  /** Before the open chats were read once there is no answer, not even an empty one. */
  let started = false;
  let reading = false;
  let retry = { at: 0, after: RETRY_FIRST_MS };

  /** Reads one source; when that fails, what is known of it stands, and the others go on. */
  const source = Effect.fnUntraced(function* <A, E>(name: string, read: Effect.Effect<A, E>) {
    const now = yield* Clock.currentTimeMillis;
    if ((paused.get(name) ?? 0) > now) return Option.none<A>();
    paused.delete(name);
    return yield* read.pipe(
      Effect.asSome,
      Effect.catchCause((cause) => {
        paused.set(name, now + REREAD_MS);
        return Effect.logError("Resolver next steps: could not read a source", {
          source: name,
          cause,
        }).pipe(Effect.as(Option.none<A>()));
      }),
    );
  });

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
      const asked = {
        questions: item.questions.length,
        ...toldBy(signoffIn(text), item.questions[0]?.question),
      };
      if (!isAboutTest(asked)) return asked;
      const records = yield* tests.refresh;
      const token = testTokenIn(text);
      if (token?.kind !== "test-ok") return asked;
      const minutes = records.find(({ record }) => record?.tree?.startsWith(token.tree))?.record
        ?.minutes;
      return minutes == null ? asked : { ...asked, minutes };
    }
    if (item?.type === "approval_request") {
      const text = [item.prompt, item.reason].filter(Boolean).join("\n");
      return { questions: 1, ...toldBy(signoffIn(text), item.reason || item.prompt) };
    }
    return NOTHING_ASKED;
  });

  const learn = Effect.fnUntraced(function* (changes: ReadonlyArray<Change>) {
    const all = changes.findLast((change) => change.all !== undefined)?.all;
    if (all !== undefined) {
      started = true;
      known.shells.clear();
      for (const shell of all) known.shells.set(shell.id, shell);
      for (const id of known.turns.keys()) if (!known.shells.has(id)) known.turns.delete(id);
      turnsRead.clear();
      for (const code of ticketChats(known.shells).keys()) stale.add(code);
      noticesRead = false;
      testsRead = false;
      // Nobody told of what happened while the watch was down.
      recordsStale = true;
    }
    if (changes.some(({ item, threadId }) => threadId !== undefined && item === undefined)) {
      testsRead = false;
    }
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
          turnsRead.delete(id);
          continue;
        }
        known.shells.set(id, shell);
        if (before !== undefined && before.activeRunId !== null && shell.activeRunId === null) {
          const code = ticketCodeOf(shell);
          if (code !== null) {
            stale.add(code);
            recordsStale = true;
          }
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
      if (reread) turnsRead.delete(threadId);
      const turn = turnsRead.has(threadId) ? known.turns.get(threadId) : undefined;
      // Not read yet: the read below sees this item too.
      if (item !== undefined && turn !== undefined) {
        known.turns.set(threadId, withTool(turn, item, ms(item.updatedAt)));
      }
    }
  });

  /** What another computer does, or will do by itself, for each ticket. */
  const readLive = Effect.gen(function* () {
    const steps = yield* liveSteps.all;
    known.live.clear();
    if (steps.length === 0) return;
    const newest = yield* tests.newest;
    const computer = yield* liveSteps.computer;
    const alive = yield* liveSteps.alive;
    for (const step of steps) {
      const test = newest.find(({ ticket }) => ticket === step.ticket);
      // Tested anew, the ticket is its chat's again.
      if (test !== undefined && test.run !== step.run) continue;
      const shown = liveStepShown(step, test?.record ?? null, alive);
      if (shown?.state !== "waiting" && shown?.state !== "running") continue;
      const running = shown.state === "running";
      // Another computer does live work now: nobody comes for this step any more.
      if (!running && computer?.environmentId !== step.computer.environmentId) continue;
      const { commands, computer: name, on } = shown;
      known.live.set(step.ticket, {
        computer: name,
        running,
        ...(on === undefined ? {} : { on }),
        ...(commands === undefined ? {} : { commands }),
      });
    }
  });

  const readTests = Effect.gen(function* () {
    known.held = new Map(
      [...(yield* heldAnswers.all)].flatMap(([id, { number, refused }]) =>
        refused === null ? [[id as string, number] as const] : [],
      ),
    );
    if (testsRead) return;
    const open = ticketChats(known.shells);
    const newest = (yield* tests.newest).filter(({ ticket }) => open.has(ticket));
    const answered = newest.length === 0 ? [] : yield* answeredTestQuestions;
    const steps = yield* liveSteps.all;
    const chats = [...known.shells.values()];
    known.tested = new Map(
      yield* Effect.forEach(
        newest,
        Effect.fnUntraced(function* (test) {
          const { ticket, run, record } = test;
          const step = steps.find((entry) => entry.ticket === ticket && entry.run === run);
          const word = record === null ? null : ownersWord(answered, ticket, record, steps);
          const live = liveCheckOf(step, record?.live ?? null);
          const ended = endedNotLive(answered, test);
          const isMerged = isMergedIn(ticket, chats, record?.pullRequest?.number ?? null);
          const commands = yield* commandsHere(test, answered, steps, isMerged).pipe(
            Effect.provideService(HarnessGate, gate),
          );
          return [
            ticket,
            {
              word: word === "parked" && isLiveChecked(live) ? null : word,
              liveBad: live?.state === "bad" ? { note: live.note } : null,
              ...(live?.state === "good"
                ? {
                    liveGood: {
                      note: live.note,
                      at: live.at === null ? null : Date.parse(live.at),
                    },
                  }
                : {}),
              notLive: ended,
              commandsWait: commands === "wait" || commandsWait(step, live),
              change: testedChange(test, steps, commands !== null),
              ...(step?.state === "stopped" && step.stoppedAt !== undefined
                ? {
                    stopped: {
                      computer: step.computer.name,
                      command: step.stoppedAt.command,
                      at: step.since,
                    },
                  }
                : {}),
            },
          ] as const;
        }),
      ),
    );
    testsRead = true;
  });

  const complete = Effect.fnUntraced(function* () {
    const shells = [...known.shells.values()];
    const unknown = shells.filter((shell) => isChat(shell) && !turnsRead.has(shell.id));
    if (unknown.length > 0) {
      const turns = yield* source(
        "turns",
        readTurns(unknown.map((shell) => shell.id)).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
      );
      for (const [id, turn] of Option.getOrElse(turns, () => [])) {
        known.turns.set(id, turn);
        turnsRead.add(id);
      }
    }
    const open = new Set<string>();
    for (const shell of shells) {
      const pending = pendingOf(shell);
      if (pending === null) continue;
      open.add(pending.id);
      if (known.asked.has(pending.id)) continue;
      const asked = yield* source(`question ${pending.id}`, readAsked(shell, pending.id));
      if (Option.isNone(asked)) continue;
      known.asked.set(pending.id, asked.value);
      // Its answers hang on the stage, which the chat can have moved in this very turn.
      const code = isAboutTest(asked.value) ? ticketCodeOf(shell) : null;
      if (code !== null) stale.add(code);
    }
    for (const [id, asked] of known.asked) {
      if (open.has(id)) continue;
      known.asked.delete(id);
      if (isAboutTest(asked)) recordsStale = true;
    }
    if (recordsStale) {
      recordsStale = false;
      yield* tests.refresh;
    }
    if (!noticesRead) {
      const list = yield* source("notices", notices.list());
      noticesRead = Option.isSome(list);
      known.notices = Option.getOrElse(list, () => known.notices);
    }
    const unsettled = shells.some(
      (shell) => shell.lastErrorCode === HARNESS_SETTINGS_PENDING_ERROR_CODE,
    );
    yield* source("live steps", readLive);
    yield* source("tests", readTests.pipe(Effect.provideService(SqlClient.SqlClient, sql)));
    const cards = unsettled ? yield* source("settings", gate.settingsCards()) : Option.some([]);
    if (Option.isSome(cards)) {
      known.settings = new Set(cards.value.flatMap((card) => card.threadIds));
    }
  });

  /** Until when a chat whose work is over keeps the step it waited with. */
  const wakeGaps = new Map<string, number>();

  // Only this fiber writes the steps. A chat that stands as before keeps its entry, so what a
  // subscriber has yet to hear is found by comparing entries.
  const publish = Effect.fnUntraced(function* (now: number) {
    const before = yield* SubscriptionRef.get(steps);
    let changed = false;
    const after = new Map<string, HarnessChatStep>();
    for (const [id, chat] of chatSteps(known, now)) {
      const old = before?.get(id);
      if (old !== undefined && waitedForWork(old) && chat.step.kind === "stage") {
        const until = wakeGaps.get(id) ?? now + WAKE_GAP_MS;
        wakeGaps.set(id, until);
        if (until > now && !chat.step.failed) {
          after.set(id, old);
          continue;
        }
      }
      wakeGaps.delete(id);
      const same = old !== undefined && sameStep(old, chat);
      after.set(id, same ? old : chat);
      changed ||= !same;
    }
    if (changed || before?.size !== after.size) yield* SubscriptionRef.set(steps, after);
  });

  const apply = Effect.fn("NextSteps.apply")(function* (changes: ReadonlyArray<Change>) {
    const news = [...missed, ...changes];
    missed = Option.isSome(yield* source("chats", learn(news))) ? [] : news;
    yield* complete();
    const now = yield* Clock.currentTimeMillis;
    if (started) yield* publish(now);
    yield* askTickets(now);
  });

  /** How long until a "Later" ends, a wait for work is over, or Invoyer is asked again. */
  const nextWake = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;
    const wakes = [...known.shells.values()].map((shell) => ms(shell.snoozedUntil));
    if (!reading) wakes.push(retry.at);
    wakes.push(...paused.values(), ...wakeGaps.values());
    wakes.push(...[...known.shells.values()].map(unmarkedUntil));
    const due = wakes.filter((at) => at > now);
    return due.length === 0 ? null : Math.min(...due) - now;
  });

  /** The chats as they are, then every event since. */
  const watch = Effect.gen(function* () {
    const snapshot = yield* engine.getShellSnapshot({ location: "active" });
    yield* Queue.offer(queue, { all: snapshot.threads });
    yield* Stream.runForEach(engine.streamDomainEventsFrom(snapshot.snapshotSequence), (event) => {
      const change = changeOf(event, known.shells);
      return change === null ? Effect.void : Queue.offer(queue, change);
    });
    yield* Effect.logWarning("Resolver next steps: the watch ended, starting it again");
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Resolver next steps: watch stopped", cause)),
    Effect.andThen(Effect.sleep(WATCH_AGAIN)),
    Effect.forever,
  );

  const run = Effect.gen(function* () {
    yield* Effect.forkScoped(watch);
    yield* Effect.forkScoped(
      Stream.runForEach(tickets.readings, (ticket) => Queue.offer(queue, { reading: ticket })),
    );
    yield* Effect.forkScoped(Stream.runForEach(heldAnswers.changes, () => Queue.offer(queue, {})));
    const readTestsAgain = Effect.suspend(() => {
      testsRead = false;
      return Queue.offer(queue, {});
    });
    const testsChanges = Stream.as(tests.changes, undefined);
    for (const changes of [liveSteps.changes, testsChanges, gate.commandsChanges]) {
      yield* Effect.forkScoped(Stream.runForEach(changes, () => readTestsAgain));
    }
    // A run on hold also ends its wait without a thread event; taking its notice back says so.
    yield* Effect.forkScoped(
      Stream.runForEach(notices.topics, () =>
        Effect.suspend(() => {
          noticesRead = false;
          return Queue.offer(queue, {});
        }),
      ),
    );
    while (true) {
      const wake = yield* nextWake();
      const first = yield* wake === null
        ? Effect.asSome(Queue.take(queue))
        : Queue.take(queue).pipe(Effect.timeoutOption(Math.min(wake, 2 ** 31 - 1)));
      if (Option.isSome(first) && first.value.all === undefined) yield* Effect.sleep(COALESCE);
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
    asksIn: Effect.fn("NextSteps.asksIn")(function* (threadId) {
      return (yield* SubscriptionRef.get(steps))?.get(threadId)?.asksIn ?? threadId;
    }),
    questionOf: Effect.fn("NextSteps.questionOf")(function* (threadId) {
      const step = (yield* SubscriptionRef.get(steps))?.get(threadId)?.step;
      if (step?.kind !== "request" || step.request !== "questions") return null;
      const pending = pendingOf(known.shells.get(step.from?.threadId ?? threadId));
      return pending === null ? null : (known.asked.get(pending.id)?.text ?? null);
    }),
    ticketChat: Effect.fn("NextSteps.ticketChat")(function* (code) {
      return yield* Effect.sync(() => ticketChats(known.shells).get(code)?.id ?? null);
    }),
    goesOn: Effect.fn("NextSteps.goesOn")(function* (code) {
      const chat = ticketChats(known.shells).get(code)?.id;
      const step = (yield* SubscriptionRef.get(steps))?.get(chat ?? "")?.step;
      return step === undefined || GOES_ON.has(step.kind);
    }),
  });
});

export const layer = Layer.effect(NextSteps, make);
