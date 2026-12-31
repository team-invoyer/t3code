/**
 * Harness copies of the Claude Code desktop session tools (`mcp__ccd_*`), so the owner's
 * CLAUDE.md works unchanged. The server answers `ccd_turn` and `ccd_session` display tools with a
 * `CcdTurnEvent`; clients draw the plan, wrap-up card, chapters and notifications from the tool
 * call's result in the thread, as the AskUserQuestion card is drawn from its call.
 */
import * as Schema from "effect/Schema";

export const CCD_MCP_SERVERS = ["ccd_session", "ccd_session_mgmt", "ccd_turn"] as const;
export type CcdMcpServer = (typeof CCD_MCP_SERVERS)[number];

/** Each server is served at `${CCD_MCP_HTTP_PATH}/<server>`, listing only its own tools. */
export const CCD_MCP_HTTP_PATH = "/mcp/ccd";

/**
 * A wrap-up button click goes to the thread as the owner's message with an id that starts
 * with this, so the server can tell a click from typed text: a click whose label reads as an
 * owner approval is never stamped as a human turn.
 */
export const CCD_WRAP_UP_MESSAGE_ID_PREFIX = "message:wrap-up:";

/**
 * What the buttons of a stopped live step and of a test that is not live yet send as such a click,
 * word for word: the chat asks its question about going live. Neither is a yes. The server takes
 * them while the chat is at something else, one at a time.
 */
export const ASK_WITH_THE_COMMAND =
  "The live step stopped at a command I had not allowed. Ask me your question about going live again, with that command in it.";
export const ASK_TO_GO_LIVE = "I want it live now. Ask me your question about going live.";

/** The full tool names as Claude reports them in a thread's tool calls. */
export const CCD_TOOL_NAMES = {
  updatePlan: "mcp__ccd_turn__update_plan",
  wrapUp: "mcp__ccd_turn__wrap_up",
  markChapter: "mcp__ccd_session__mark_chapter",
  pushNotification: "mcp__ccd_session__PushNotification",
} as const;

export const CcdPlanItemStatus = Schema.Literals(["pending", "in_progress", "completed"]);
export type CcdPlanItemStatus = typeof CcdPlanItemStatus.Type;

export const CcdPlanItem = Schema.Struct({
  content: Schema.String,
  status: CcdPlanItemStatus,
});
export type CcdPlanItem = typeof CcdPlanItem.Type;

export const CcdWrapUpAction = Schema.Struct({
  label: Schema.String,
  /** Desktop's app action name; Harness has none of them, so every button is a reply. */
  action: Schema.optional(Schema.String),
});
export type CcdWrapUpAction = typeof CcdWrapUpAction.Type;

export const CcdTurnEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("turn.plan"),
    intro: Schema.optional(Schema.String),
    items: Schema.Array(CcdPlanItem),
  }),
  Schema.Struct({
    type: Schema.Literal("turn.wrapUp"),
    recap: Schema.String,
    ask: Schema.optional(Schema.String),
    actions: Schema.Array(CcdWrapUpAction),
    blocked: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("turn.chapter"),
    title: Schema.String,
    summary: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("owner.notify"),
    message: Schema.String,
    status: Schema.optional(Schema.String),
  }),
]);
export type CcdTurnEvent = typeof CcdTurnEvent.Type;

/** What a display tool answers; `event` is what clients draw. */
export const CcdTurnEventResult = Schema.Struct({ ok: Schema.Boolean, event: CcdTurnEvent });
export type CcdTurnEventResult = typeof CcdTurnEventResult.Type;

export const CcdSessionState = Schema.Literals(["working", "needs_input", "idle"]);
export type CcdSessionState = typeof CcdSessionState.Type;

export const CcdSessionRow = Schema.Struct({
  session_id: Schema.String,
  title: Schema.String,
  state: CcdSessionState,
  branch: Schema.NullOr(Schema.String),
  worktree_path: Schema.NullOr(Schema.String),
  parent_session_id: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
});
export type CcdSessionRow = typeof CcdSessionRow.Type;
