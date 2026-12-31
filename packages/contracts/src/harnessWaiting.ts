/**
 * Harness "Waiting on you" (screen 03 / 10): the owner side of what agents proposed (time
 * entries, client drafts, tasks), folders whose Claude settings wait for approval, and the gate
 * log. Nothing here acts without the owner's click on a paired device.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";
import { TicketWriteResult } from "./tickets.ts";

export const HARNESS_WAITING_WS_METHODS = {
  cards: "harnessWaiting.cards",
  actOnCard: "harnessWaiting.actOnCard",
  settingsCards: "harnessWaiting.settingsCards",
  approveSettings: "harnessWaiting.approveSettings",
  gateLog: "harnessWaiting.gateLog",
  items: "harnessWaiting.items",
  itemsChanged: "harnessWaiting.itemsChanged",
  dismissNotice: "harnessWaiting.dismissNotice",
} as const;

export const HARNESS_WAITING_RPC_SCOPES = {
  [HARNESS_WAITING_WS_METHODS.cards]: AuthOrchestrationReadScope,
  [HARNESS_WAITING_WS_METHODS.actOnCard]: AuthAccessWriteScope,
  [HARNESS_WAITING_WS_METHODS.settingsCards]: AuthOrchestrationReadScope,
  [HARNESS_WAITING_WS_METHODS.approveSettings]: AuthAccessWriteScope,
  [HARNESS_WAITING_WS_METHODS.gateLog]: AuthOrchestrationReadScope,
  [HARNESS_WAITING_WS_METHODS.items]: AuthOrchestrationReadScope,
  [HARNESS_WAITING_WS_METHODS.itemsChanged]: AuthOrchestrationReadScope,
  [HARNESS_WAITING_WS_METHODS.dismissNotice]: AuthAccessWriteScope,
} as const;

export const HarnessOwnerCardProposal = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("timeEntry"),
    hours: Schema.Number,
    description: Schema.String,
    chain: Schema.NullOr(Schema.String),
    runningTotal: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("clientDraft"), label: Schema.String, text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    title: Schema.String,
    description: Schema.String,
    parentCode: Schema.NullOr(Schema.String),
    project: Schema.Struct({ id: Schema.Number, name: Schema.String }),
  }),
  /** A session an agent suggests: nothing runs and no ticket is made until the owner starts it. */
  Schema.Struct({
    kind: Schema.Literal("session"),
    title: Schema.String,
    why: Schema.String,
    /** The brief as the agent wrote it: exactly what the session gets. */
    prompt: Schema.String,
    /** Starts as a ticket and chat of its own, or as a sub-session of the chat that suggests it. */
    place: Schema.Literals(["newTicket", "ticket"]),
    project: Schema.NullOr(Schema.Struct({ id: Schema.Number, name: Schema.String })),
    /** The repository a sub-session works on, in a project with several. */
    repository: Schema.NullOr(Schema.String),
  }),
]);
export type HarnessOwnerCardProposal = typeof HarnessOwnerCardProposal.Type;

/** Agent-written text: clients render every string as plain text. */
export const HarnessOwnerCard = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  ticketCode: Schema.String,
  createdAt: Schema.String,
  /** Its write went out but Invoyer did not confirm it: check Invoyer before acting again. */
  unconfirmedAt: Schema.NullOr(Schema.String),
  proposal: HarnessOwnerCardProposal,
  /** The turn that made it, so its chat shows it under that answer. */
  runId: Schema.optionalKey(Schema.String),
  /** A suggestion put aside until then. */
  asideUntil: Schema.optionalKey(Schema.String),
  /** A suggestion the owner started; without a thread its ticket was made but no chat opened. */
  started: Schema.optionalKey(
    Schema.Struct({ code: Schema.String, threadId: Schema.NullOr(Schema.String) }),
  ),
  /**
   * Where a suggestion can be started: `row` in a list, `view` only where its whole brief and
   * `worksOn` are shown. Absent, from an older server: `view`.
   */
  startsAt: Schema.optionalKey(Schema.Literals(["row", "view"])),
  /**
   * The repository a suggestion works on; for a new ticket the folder of its project. Absent: this
   * computer has none for it.
   */
  worksOn: Schema.optionalKey(Schema.String),
  /** Sent back unchanged with the click, so the act names exactly the card the owner saw. */
  seen: Schema.String,
});
export type HarnessOwnerCard = typeof HarnessOwnerCard.Type;

/** `later` is for suggestions only. */
export const HarnessCardAction = Schema.Literals(["accept", "dismiss", "later"]);
export type HarnessCardAction = typeof HarnessCardAction.Type;

export const HarnessSettingsCard = Schema.Struct({
  folder: Schema.String,
  sources: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
  /** Sent back unchanged on approve, so the approval names exactly what the owner saw. */
  seen: Schema.String,
  threadIds: Schema.Array(Schema.String),
});
export type HarnessSettingsCard = typeof HarnessSettingsCard.Type;

export const HarnessGateLogRow = Schema.Struct({
  threadId: Schema.String,
  command: Schema.String,
  hosts: Schema.Array(Schema.String),
  status: Schema.Literals([
    "allowed_once",
    "allowed_for_session",
    "denied",
    "closed",
    "auto_allowed",
    "refused",
  ]),
  reason: Schema.NullOr(Schema.String),
  at: Schema.Number,
});
export type HarnessGateLogRow = typeof HarnessGateLogRow.Type;

/** The notice of a thread that waits for an account to have room; the thread's id follows. */
export const ACCOUNTS_DRY_TOPIC = "accounts_dry:";
/** The one notice for every session that lost Claude in an outage. */
export const CLAUDE_UNREACHABLE_TOPIC = "claude_unreachable";

/** Whether a notice only informs: its sessions wait and go on without the owner. */
export const isNoticeWithoutDecision = (noticeId: string) =>
  noticeId === CLAUDE_UNREACHABLE_TOPIC || noticeId.startsWith(ACCOUNTS_DRY_TOPIC);

/**
 * What else waits on the owner, read from the unit board, notices and connections; what a chat
 * itself waits for is its next step (`harnessSessions.ts`).
 * Each opens its chat; nothing here acts.
 */
export const HarnessWaitingServerItem = Schema.Union([
  /** A ticket's parked questions, once none of its units works. */
  Schema.Struct({
    kind: Schema.Literal("parked"),
    ticket: Schema.String,
    questions: Schema.Number,
    units: Schema.Array(Schema.String),
    threadId: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("invoyerDisconnected") }),
  /** The Harness extension's native host is not connected: no smoke mirror, no 1Password fills. */
  Schema.Struct({ kind: Schema.Literal("chromeDisconnected") }),
  /** A unit branch already merged into its folder's branch; deleting it is asked in chat. */
  Schema.Struct({
    kind: Schema.Literal("mergedBranch"),
    ticket: Schema.String,
    branch: Schema.String,
    threadId: Schema.String,
  }),
  /**
   * Something Harness or an agent tells the owner (an agent's notify_user, every account out of
   * room). Agent-written text: clients render it as plain text. It stays until dismissed or
   * withdrawn, one about a chat until the owner writes there or it starts a new turn.
   */
  Schema.Struct({
    kind: Schema.Literal("notice"),
    id: Schema.String,
    title: Schema.String,
    body: Schema.String,
    threadId: Schema.NullOr(Schema.String),
    since: Schema.String,
  }),
]);
export type HarnessWaitingServerItem = typeof HarnessWaitingServerItem.Type;

export const HarnessWaitingErrorReason = Schema.Literals([
  "not-found",
  "stale",
  "owner-confirmation-required",
  "write-failed",
  "unexpected",
]);

export class HarnessWaitingError extends Schema.TaggedError<HarnessWaitingError>()(
  "HarnessWaitingError",
  { operation: Schema.String, reason: HarnessWaitingErrorReason, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export const HarnessWaitingRpcs = RpcGroup.make(
  Rpc.make(HARNESS_WAITING_WS_METHODS.cards, {
    payload: Schema.Struct({
      /** Only a client that knows suggestions asks for them: another could not read the list. */
      withSuggestions: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.Array(HarnessOwnerCard),
    error: HarnessWaitingError,
  }),
  /**
   * accept: the card's Invoyer write (book, post, create) or a suggestion's start; dismiss: drop
   * it, nothing written; later: put a suggestion aside until `until`.
   * "stale": the card changed since `seen`; the client shows the new card.
   */
  Rpc.make(HARNESS_WAITING_WS_METHODS.actOnCard, {
    payload: Schema.Struct({
      id: Schema.String,
      action: HarnessCardAction,
      seen: Schema.String,
      until: Schema.optionalKey(Schema.String),
      /** Sent by the view with the whole brief: a suggestion that starts at `view` needs it. */
      seenBrief: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.NullOr(TicketWriteResult),
    error: HarnessWaitingError,
  }),
  Rpc.make(HARNESS_WAITING_WS_METHODS.settingsCards, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessSettingsCard),
    error: HarnessWaitingError,
  }),
  /** "stale": the folder's settings changed since the card; the client shows the new card. */
  Rpc.make(HARNESS_WAITING_WS_METHODS.approveSettings, {
    payload: Schema.Struct({ folder: Schema.String, seen: Schema.String }),
    success: Schema.Literals(["done", "stale", "missing"]),
    error: HarnessWaitingError,
  }),
  Rpc.make(HARNESS_WAITING_WS_METHODS.gateLog, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessGateLogRow),
    error: HarnessWaitingError,
  }),
  Rpc.make(HARNESS_WAITING_WS_METHODS.items, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessWaitingServerItem),
    error: HarnessWaitingError,
  }),
  /**
   * When a notice was put or taken back, a card changed, or Chrome's helper came or went, in
   * epoch milliseconds, and once on subscribing: `items` and `cards` are read again then.
   */
  Rpc.make(HARNESS_WAITING_WS_METHODS.itemsChanged, {
    payload: Schema.Struct({}),
    success: Schema.Number,
    stream: true,
  }),
  /** The owner read a notice: it leaves the list. */
  Rpc.make(HARNESS_WAITING_WS_METHODS.dismissNotice, {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Void,
    error: HarnessWaitingError,
  }),
);
