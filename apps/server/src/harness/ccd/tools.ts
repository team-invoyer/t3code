import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { CcdPlanItem, CcdSessionRow, CcdTurnEventResult } from "@t3tools/contracts/harnessCcd";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as McpSchema from "effect/ai/McpSchema";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";

// Harness copies of the Claude Code desktop session tools, by the same names, inputs and result
// meaning, so the owner's CLAUDE.md runs unchanged (INVR-595-2). Each toolkit is its own MCP
// server (`ccd_session`, `ccd_session_mgmt`, `ccd_turn`), so Claude names them `mcp__ccd_*__*`.

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OrchestratorMcpService.OrchestratorMcpService,
  GitVcsDriver.GitVcsDriver,
  SecureRandom.SecureRandom,
  HarnessEngine,
];

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies,
};

const Text = (max: number, description: string) =>
  Schema.String.check(Schema.isMaxLength(max)).annotate({ description });
const SessionId = TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
  description: 'The session id start_session or list_sessions gave, or "parent".',
});
/** Desktop inputs Harness does not offer; given, they are refused with a reason. */
const Unsupported = Schema.optional(Schema.Unknown);

const StartSessionTool = Tool.make("start_session", {
  description:
    "Start a separate session for a task of its own. It runs in parallel in its own git worktree and branch (use_worktree, default true), cut from source_branch or your branch tip, with prompt as its first message. In a project with several repositories cwd names the one it gets a worktree of. Returns its session_id. When it ends a turn you get a note quoting its final report. With initiation own_initiative it only suggests: for work of its own that you noticed, the owner sees a card with title, why and prompt and starts it, puts it aside or dismisses it; returns a task_id. Its place is ticket (a sub-session of yours, the default) or newTicket (its own Invoyer ticket and chat). At most three wait at once; never suggest what the ticket already asks for or a one-line fix. Only context fresh is supported; cloud, ssh, presets, fork, offer and proposal_id are not.",
  parameters: Schema.Struct({
    initiation: Schema.optional(Schema.Literals(["user_asked", "own_initiative", "offer"])),
    title: Schema.optional(
      Text(200, "A short title for the session; for a suggestion at most 80 characters."),
    ),
    why: Schema.optional(
      Text(
        200,
        "For a suggestion: one sentence that tells the owner why. Default: background's first sentence.",
      ),
    ),
    place: Schema.optional(
      Schema.Literals(["newTicket", "ticket"]).annotate({
        description:
          "For a suggestion: ticket when it belongs to this ticket, newTicket when it does not.",
      }),
    ),
    prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(100_000)).annotate({
      description: "The self-contained brief, sent as the session's first message.",
    }),
    background: Schema.optional(Text(100_000, "Context sent before the brief.")),
    context: Schema.optional(Schema.Literals(["fresh", "fork"])),
    use_worktree: Schema.optional(Schema.Boolean),
    branch_name: Schema.optional(Text(200, "The new worktree's branch name.")),
    source_branch: Schema.optional(Text(200, "The branch to cut it from. Default: your tip.")),
    name: Schema.optional(Text(64, "A short name for the session.")),
    model: Schema.optional(Text(200, "Model id. Default: yours.")),
    effort: Schema.optional(Schema.Literals(["low", "medium", "high", "xhigh", "max"])),
    wake_when_done: Schema.optional(Schema.Boolean),
    permission_mode: Unsupported,
    cwd: Schema.optional(
      Text(
        1_000,
        "A repository of this project the session works in: its name or the path of the ticket's copy.",
      ),
    ),
    target: Unsupported,
    host: Unsupported,
    preset: Unsupported,
    environment: Unsupported,
    repository: Unsupported,
    proposal_id: Unsupported,
  }),
  success: Schema.Struct({
    /** Of a started session. */
    session_id: Schema.optionalKey(Schema.String),
    /** Of a suggestion: what dismiss_task takes. */
    task_id: Schema.optionalKey(Schema.String),
    title: Schema.String,
    status: Schema.String,
    note: Schema.String,
  }),
  ...common,
})
  .annotate(Tool.Title, "Start a session")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DismissTaskTool = Tool.make("dismiss_task", {
  description:
    "Take back a session you suggested that the owner has not started, once it is done or no longer needed.",
  parameters: Schema.Struct({
    task_id: Text(200, "The task_id start_session gave."),
    reason: Schema.optional(Text(500, "Why it is no longer needed.")),
  }),
  success: Schema.Struct({ dismissed: Schema.Boolean }),
  ...common,
})
  .annotate(Tool.Title, "Take back a suggestion")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MarkChapterTool = Tool.make("mark_chapter", {
  description:
    "Mark the start of a new chapter in this session when the work moves to a different phase. Use sparingly.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
    summary: Schema.optional(Text(300, "One line on what the chapter covers.")),
  }),
  success: CcdTurnEventResult,
  ...common,
})
  .annotate(Tool.Title, "Mark a chapter")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PushNotificationTool = Tool.make("PushNotification", {
  description:
    "Notify the owner on their desktop and phone and list it under Waiting on you, when you are waiting on something only they can do. One notification per wait.",
  parameters: Schema.Struct({
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
    status: Schema.optional(Text(40, "proactive or normal.")),
  }),
  success: CcdTurnEventResult,
  ...common,
})
  .annotate(Tool.Title, "Notify the owner")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendMessageTool = Tool.make("send_message", {
  description:
    "Send a message to a session of your family (your parent, your sessions, their siblings); it starts that session's turn. It is sent as yours, never as the owner's.",
  parameters: Schema.Struct({
    session_id: SessionId,
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(100_000)),
  }),
  success: Schema.Struct({ delivered: Schema.Boolean, session_id: Schema.String }),
  ...common,
})
  .annotate(Tool.Title, "Message a session")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListEventsTool = Tool.make("list_events", {
  description:
    "Read a session of your family as a compact plaintext transcript, most recent last. Pass before_uuid from the answer for older events.",
  parameters: Schema.Struct({
    session_id: SessionId,
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    before_uuid: Schema.optional(Text(40, "The cursor an earlier answer gave.")),
  }),
  success: Schema.Struct({
    session_id: Schema.String,
    transcript: Schema.String,
    before_uuid: Schema.NullOr(Schema.String),
  }),
  ...common,
})
  .annotate(Tool.Title, "Read a session")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListSessionsTool = Tool.make("list_sessions", {
  description:
    "List the sessions of your family (your parent, the sessions you started, their siblings) with id, title, state (working, needs_input, idle), branch and parent.",
  parameters: Schema.Struct({
    linked: Schema.optional(Schema.Boolean),
    include_archived: Schema.optional(Schema.Boolean),
    group: Unsupported,
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Struct({ sessions: Schema.Array(CcdSessionRow) }),
  ...common,
})
  .annotate(Tool.Title, "List sessions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GetSessionTool = Tool.make("get_session", {
  description: 'One session of your family, or "self": id, title, state, branch and parent.',
  parameters: Schema.Struct({ session_id: SessionId }),
  success: CcdSessionRow,
  ...common,
})
  .annotate(Tool.Title, "Get a session")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArchiveSessionTool = Tool.make("archive_session", {
  description:
    "Archive an idle session you started. Its branch is kept. Its worktree is removed only when it is clean and its branch is merged into your branch; otherwise the worktree stays and the answer says why.",
  parameters: Schema.Struct({
    session_id: SessionId,
    session: Schema.optional(Text(200, "The target's title, as list_sessions gives it.")),
    reason: Schema.optional(Text(500, "Why it is archived.")),
  }),
  success: Schema.Struct({
    archived: Schema.Boolean,
    worktree: Schema.Literals(["removed", "kept", "none"]),
    note: Schema.String,
  }),
  ...common,
})
  .annotate(Tool.Title, "Archive a session")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdatePlanTool = Tool.make("update_plan", {
  description:
    "Keep the task list pinned under your latest message. Send it with the first tool call of every request that edits files or runs more than one command, and each update with the next call. First call: items, the whole plan, one in_progress. Then advance: true (completes the in_progress step, starts the next), or done (1-based) and start. Plan changed: items again.",
  parameters: Schema.Struct({
    intro: Schema.optional(Text(300, "One line above the list.")),
    items: Schema.optional(Schema.Array(CcdPlanItem).check(Schema.isMaxLength(12))),
    scope: Schema.optional(Text(40, "first_task, new_task or continuation.")),
    advance: Schema.optional(Schema.Boolean),
    done: Schema.optional(Schema.Array(Schema.Int)),
    start: Schema.optional(Schema.Int),
  }),
  success: CcdTurnEventResult,
  ...common,
})
  .annotate(Tool.Title, "Update the plan")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WrapUpTool = Tool.make("wrap_up", {
  description:
    "Fill the next-step card at the end of your turn: a short recap and, when the owner has a decision to make, one question (ask) with 1 or 2 buttons (actions). A click sends the button's label as the owner's message. A label that reads as an approval is sent as a click, never as the owner's typed sign-off.",
  parameters: Schema.Struct({
    recap: TrimmedNonEmptyString.check(Schema.isMaxLength(600)),
    ask: Schema.optional(Text(200, "The one question.")),
    actions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          label: TrimmedNonEmptyString.check(Schema.isMaxLength(40)),
          action: Schema.optional(Text(40, "Desktop app action; a reply here.")),
        }),
      ).check(Schema.isMaxLength(2)),
    ),
    blocked: Schema.optional(Schema.Boolean),
  }),
  success: CcdTurnEventResult,
  ...common,
})
  .annotate(Tool.Title, "Wrap up")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CcdSessionToolkit = Toolkit.make(
  StartSessionTool,
  DismissTaskTool,
  MarkChapterTool,
  PushNotificationTool,
);

export const CcdSessionMgmtToolkit = Toolkit.make(
  SendMessageTool,
  ListEventsTool,
  ListSessionsTool,
  GetSessionTool,
  ArchiveSessionTool,
);

export const CcdTurnToolkit = Toolkit.make(UpdatePlanTool, WrapUpTool);
