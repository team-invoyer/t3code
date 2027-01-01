/**
 * Harness ticket RPCs over Invoyer Cloud. Reads need `orchestration:read`. Every write here is
 * the owner's click and needs `access:write`, which agent MCP sessions never hold; the agent's
 * own `update_ticket` is a server method, not an RPC.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";
import type { ThreadPullRequestLink } from "./threadPullRequest.ts";

export const TICKET_WS_METHODS = {
  ticketsToday: "tickets.today",
  ticketsGet: "tickets.get",
  ticketsComments: "tickets.comments",
  ticketsProjects: "tickets.projects",
  ticketsPostComment: "tickets.postComment",
  ticketsCreateTask: "tickets.createTask",
  ticketsCreateSubtask: "tickets.createSubtask",
  ticketsAddTimeEntry: "tickets.addTimeEntry",
  ticketsSetStage: "tickets.setStage",
  ticketsPullRequestHead: "tickets.pullRequestHead",
  ticketsMergePullRequest: "tickets.mergePullRequest",
} as const;

export const TICKET_RPC_SCOPES = {
  [TICKET_WS_METHODS.ticketsToday]: AuthOrchestrationReadScope,
  [TICKET_WS_METHODS.ticketsGet]: AuthOrchestrationReadScope,
  [TICKET_WS_METHODS.ticketsComments]: AuthOrchestrationReadScope,
  [TICKET_WS_METHODS.ticketsProjects]: AuthOrchestrationReadScope,
  [TICKET_WS_METHODS.ticketsPostComment]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsCreateTask]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsCreateSubtask]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsAddTimeEntry]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsSetStage]: AuthAccessWriteScope,
  [TICKET_WS_METHODS.ticketsPullRequestHead]: AuthOrchestrationReadScope,
  [TICKET_WS_METHODS.ticketsMergePullRequest]: AuthAccessWriteScope,
} as const;

/** 1–4 Brainstorm, 5–6 Coding, 7–12 Testing & shipping, 13 Blocked. */
export const TicketStage = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 13 }));
export type TicketStage = typeof TicketStage.Type;
export const TICKET_STAGE_READY_FOR_TESTING = 7;
export const TICKET_STAGE_SHIPPED = 11;
export const TICKET_STAGE_VERIFIED_LIVE = 12;
export const TICKET_STAGE_BLOCKED = 13;

/**
 * 8 In testing, 9 Accepted and 10 Ready for shipping: the owner may merge from testing on, which
 * also approves the pull request.
 */
export const mergeStage = (stage: number): boolean => stage >= 8 && stage <= 10;

export const TicketProject = Schema.Struct({ id: Schema.Number, name: Schema.String });
export type TicketProject = typeof TicketProject.Type;

export const TicketSummary = Schema.Struct({
  code: Schema.String,
  title: Schema.String,
  stage: Schema.Number,
  stageLabel: Schema.NullOr(Schema.String),
  blockedReason: Schema.NullOr(Schema.String),
  project: Schema.NullOr(TicketProject),
  severityLabel: Schema.NullOr(Schema.String),
  dailyStatusLabel: Schema.NullOr(Schema.String),
  finished: Schema.Boolean,
  /** Stages 5–8: the handoff records the coding-start confirmation. Absent from older servers. */
  authorizationConfirmed: Schema.optional(Schema.Boolean),
  /** `false`: not on the day's plan, listed for its open session. Absent means planned. */
  planned: Schema.optional(Schema.Boolean),
});
export type TicketSummary = typeof TicketSummary.Type;

export const TicketHandoffBlock = Schema.Struct({
  kind: Schema.Literals(["heading", "paragraph", "item"]),
  text: Schema.String,
});
export type TicketHandoffBlock = typeof TicketHandoffBlock.Type;

/** The handoff as plain text: agent-written HTML never reaches a client as markup. */
export const TicketHandoff = Schema.Struct({
  blocks: Schema.Array(TicketHandoffBlock),
  parked: Schema.Array(Schema.String),
  deviations: Schema.Array(Schema.String),
  nextAction: Schema.NullOr(Schema.String),
  /** CURRENT STATE records the owner's coding-start confirmation. Absent from older servers. */
  authorizationConfirmed: Schema.optional(Schema.Boolean),
});
export type TicketHandoff = typeof TicketHandoff.Type;

export const TicketDetail = Schema.Struct({
  code: Schema.String,
  title: Schema.String,
  stage: Schema.Number,
  stageLabel: Schema.NullOr(Schema.String),
  blockedReason: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  project: Schema.NullOr(TicketProject),
  parentCode: Schema.NullOr(Schema.String),
  gameplan: Schema.NullOr(Schema.String),
  scope: Schema.NullOr(Schema.String),
  acceptanceCriteria: Schema.NullOr(Schema.String),
  testQaPlan: Schema.NullOr(Schema.String),
  flowchart: Schema.NullOr(Schema.String),
  estimatedHours: Schema.NullOr(Schema.Number),
  loggedHours: Schema.NullOr(Schema.Number),
  handoff: TicketHandoff,
  /** Its page in Invoyer. Absent: an older server, or Invoyer did not say where it is. */
  url: Schema.optionalKey(Schema.String),
});
export type TicketDetail = typeof TicketDetail.Type;

export const TicketComment = Schema.Struct({
  id: Schema.Number,
  body: Schema.String,
  authorName: Schema.String,
  createdAt: Schema.String,
  internal: Schema.Boolean,
  /** The comment exists in Invoyer but cannot be shown here: text and author are blank. */
  unreadable: Schema.optional(Schema.Boolean),
});
export type TicketComment = typeof TicketComment.Type;

export const TicketCommentsPage = Schema.Struct({
  comments: Schema.Array(TicketComment),
  nextPage: Schema.NullOr(Schema.Number),
  total: Schema.Number,
});
export type TicketCommentsPage = typeof TicketCommentsPage.Type;

/**
 * `not_confirmed`: Invoyer may or may not have kept the write (timeout, 5xx, an unclear answer,
 * or a read-back that does not show it). Check Invoyer before sending it again.
 */
export const TicketWriteResult = Schema.Struct({
  outcome: Schema.Literals(["confirmed", "not_confirmed"]),
  message: Schema.String,
  code: Schema.NullOr(Schema.String),
});
export type TicketWriteResult = typeof TicketWriteResult.Type;

export const TicketErrorReason = Schema.Literals([
  "invalid",
  "unauthenticated",
  "not-found",
  "rejected",
  "rate-limited",
  "unreachable",
  "unexpected",
  "owner-confirmation-required",
  /** The branch a pull request goes into changed the same files since it left it. */
  "base-changed",
  /** The owner's answer about a test was the first one, and the changed files are risky. */
  "needs-go-live",
]);
export type TicketErrorReason = typeof TicketErrorReason.Type;

/** Nothing was written (or, for reads, nothing could be read). `detail` is what the owner reads. */
export class TicketError extends Schema.TaggedError<TicketError>()("TicketError", {
  operation: Schema.String,
  reason: TicketErrorReason,
  detail: Schema.String,
  /** Nothing is wrong with the pull request: its checks are not through yet. */
  checksRun: Schema.optionalKey(Schema.Literal(true)),
  /** The same click changes nothing here: its chat has to do something first. */
  ends: Schema.optionalKey(Schema.Literals(["checks", "commit", "security", "other"])),
}) {
  override get message(): string {
    return this.detail;
  }
}

const TicketCodeInput = Schema.Struct({ code: Schema.String });

export const TicketsTodayInput = Schema.Struct({
  date: Schema.String,
  /** Adds the tickets that have an open session and are not on the day's plan. */
  withOpen: Schema.optional(Schema.Boolean),
});
export const TicketsCommentsInput = Schema.Struct({
  code: Schema.String,
  page: Schema.optional(Schema.Int),
});
/** Plain text; the server escapes it and makes one `<p>` per line. Posts client-visible. */
export const TicketsPostCommentInput = Schema.Struct({ code: Schema.String, text: Schema.String });
export const TicketsCreateTaskInput = Schema.Struct({
  projectId: Schema.Number,
  title: Schema.String,
  type: Schema.Int,
  scope: Schema.String,
});
export type TicketsCreateTaskInput = typeof TicketsCreateTaskInput.Type;
export const TicketsCreateSubtaskInput = Schema.Struct({
  parentCode: Schema.String,
  title: Schema.String,
  type: Schema.Int,
  scope: Schema.String,
});
export type TicketsCreateSubtaskInput = typeof TicketsCreateSubtaskInput.Type;
export const TicketsAddTimeEntryInput = Schema.Struct({
  code: Schema.String,
  hours: Schema.Number,
  description: Schema.String,
});
export type TicketsAddTimeEntryInput = typeof TicketsAddTimeEntryInput.Type;
export const TicketsSetStageInput = Schema.Struct({
  code: Schema.String,
  stage: TicketStage,
  blockedReason: Schema.optional(Schema.String),
  /** Write only while the ticket is at this stage; one that is at `stage` already counts as written. */
  from: Schema.optionalKey(TicketStage),
});

/** The pull request a session's Merge shows; refused once the session has a newer one. */
export const TicketsPullRequestInput = Schema.Struct({
  code: Schema.String,
  threadId: Schema.String,
  number: Schema.Number,
});
/**
 * A session's own pull request: the newest one it made or the owner linked, else the newest its
 * agent linked or watches. One it has only because the host stacks the two, or only to review it,
 * is another session's.
 * Of its own that build on each other the lowest open one comes first.
 */
export function ownPullRequest(
  links: ReadonlyArray<ThreadPullRequestLink>,
): ThreadPullRequestLink | undefined {
  const made = links.filter(({ source }) => source === "created" || source === "manual");
  const own =
    made.length > 0 ? made : links.filter((link) => link.source === "agent" && !link.reviewTarget);
  let first = own.at(-1);
  // As many steps down as there are links, so that two that name each other end.
  for (const _ of own) {
    const { host, repository, snapshot } = first!;
    const below = own.find(
      (link) =>
        link !== first &&
        link.host === host &&
        link.repository === repository &&
        link.snapshot?.state === "open" &&
        link.snapshot.headBranch === snapshot?.baseBranch,
    );
    if (below === undefined) break;
    first = below;
  }
  return first;
}

/** What a merge would do now, all of one read: the dialog shows it and sends it back unchanged. */
export const TicketPullRequestHead = Schema.Struct({
  host: Schema.String,
  /** `owner/name` on that host. */
  repository: Schema.String,
  baseBranch: Schema.String,
  headSha: Schema.String,
});
export type TicketPullRequestHead = typeof TicketPullRequestHead.Type;

/**
 * The owner's Merge click on a session's open PR; only at a `mergeStage`, and only for the
 * repository, the branch and the commit the dialog showed: that is what they approved.
 */
export const TicketsMergePullRequestInput = Schema.Struct({
  ...TicketsPullRequestInput.fields,
  ...TicketPullRequestHead.fields,
});
export const TicketMergeResult = Schema.Struct({
  number: Schema.Number,
  sha: Schema.NullOr(Schema.String),
  /** Whether the ticket's chat got the note that it was merged. */
  told: Schema.Boolean,
});
export type TicketMergeResult = typeof TicketMergeResult.Type;

export const TicketRpcs = RpcGroup.make(
  Rpc.make(TICKET_WS_METHODS.ticketsToday, {
    payload: TicketsTodayInput,
    success: Schema.Array(TicketSummary),
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsGet, {
    payload: TicketCodeInput,
    success: TicketDetail,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsComments, {
    payload: TicketsCommentsInput,
    success: TicketCommentsPage,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsProjects, {
    payload: Schema.Struct({}),
    success: Schema.Array(TicketProject),
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsPostComment, {
    payload: TicketsPostCommentInput,
    success: TicketWriteResult,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsCreateTask, {
    payload: TicketsCreateTaskInput,
    success: TicketWriteResult,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsCreateSubtask, {
    payload: TicketsCreateSubtaskInput,
    success: TicketWriteResult,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsAddTimeEntry, {
    payload: TicketsAddTimeEntryInput,
    success: TicketWriteResult,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsSetStage, {
    payload: TicketsSetStageInput,
    success: TicketWriteResult,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsPullRequestHead, {
    payload: TicketsPullRequestInput,
    success: TicketPullRequestHead,
    error: TicketError,
  }),
  Rpc.make(TICKET_WS_METHODS.ticketsMergePullRequest, {
    payload: TicketsMergePullRequestInput,
    success: TicketMergeResult,
    error: TicketError,
  }),
);
