import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  HarnessCouncilDiff,
  HarnessCouncilSeverity,
  HarnessCouncilTarget,
  HarnessCouncilVerdict,
} from "@t3tools/contracts/harnessCouncil";
import { HarnessTestLiveResult, HarnessTestRun } from "@t3tools/contracts/harnessTests";
import { TicketDetail, TicketError, TicketWriteResult } from "@t3tools/contracts/tickets";
import * as McpSchema from "effect/ai/McpSchema";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { CouncilStore } from "../council/CouncilStore.ts";
import { CredentialsService } from "../credentials/CredentialsService.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { LiveRuns } from "../tests/LiveRuns.ts";
import * as TicketService from "../tickets/TicketService.ts";
import { HarnessEngine, HarnessEngineError } from "../units/HarnessEngine.ts";
import { HarnessStateError } from "../units/jsonState.ts";
import * as HarnessCards from "./HarnessCards.ts";

// Ported from Harness `bridge_tools.rs` (`invoyer_claude`). The scheduled-task tools are T3's own
// (`schedule_task` and friends), sealed by `SealedTasks`; they are not repeated here.

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  TicketService.TicketService,
  HarnessEngine,
  HarnessCards.HarnessCards,
  CouncilStore,
  CredentialsService,
  TicketCopies,
  LiveRuns,
];

export const HarnessToolError = Schema.Union([
  OrchestratorMcpFailure,
  TicketError,
  HarnessStateError,
  HarnessEngineError,
]);

/** A field longer than this is cut in `get_ticket` and listed under `cut`. */
export const FIELD_CHARS = 20_000;
export const TicketTextField = Schema.Literals([
  "gameplan",
  "scope",
  "acceptanceCriteria",
  "testQaPlan",
  "flowchart",
]);
export type TicketTextField = typeof TicketTextField.Type;

const TicketCode = TrimmedNonEmptyString.check(Schema.isMaxLength(40)).annotate({
  description: "Invoyer task code such as INVR-595. Defaults to your own task.",
});

const GetTicketTool = Tool.make("get_ticket", {
  description:
    "Read your own Invoyer task: title, stage, gameplan, scope, acceptance criteria, test and QA plan, flowchart and handoff. Prefer it to the Invoyer API. A field over 20000 characters is cut and listed under cut; read the rest with field and offset.",
  parameters: Schema.Struct({
    field: Schema.optional(TicketTextField.annotate({ description: "Read only this text field." })),
    offset: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "Where in field to start, in characters. Default 0.",
      }),
    ),
  }),
  success: Schema.Struct({
    ticket: Schema.NullOr(TicketDetail),
    cut: Schema.Array(TicketTextField),
    field: Schema.NullOr(
      Schema.Struct({
        name: TicketTextField,
        text: Schema.String,
        offset: Schema.Int,
        nextOffset: Schema.NullOr(Schema.Int),
      }),
    ),
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read your ticket")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UpdateTicketTool = Tool.make("update_ticket", {
  description:
    "Write your own task's progress to Invoyer: internal stage, flowchart, handoff. Give only the fields you change; the answer says whether Invoyer kept them. Stage 12 Verified live is never yours: the owner sets it after confirming the production smoke. Writes nothing else: no comments, time entries or tasks.",
  parameters: Schema.Struct({
    stage: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 13 })).annotate({
        description: "Workflow stage 1 to 11, or 13 Blocked (needs blockedReason).",
      }),
    ),
    blockedReason: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(255)).annotate({
        description: "Short reason; required with stage 13.",
      }),
    ),
    flowchart: Schema.optional(
      Schema.String.check(Schema.isMaxLength(100_000)).annotate({
        description: "Raw Mermaid starting with flowchart TD or flowchart LR, no code fence.",
      }),
    ),
    handoff: Schema.optional(
      Schema.String.check(Schema.isMaxLength(500_000)).annotate({
        description:
          "The handoff (internal_description) as HTML: CURRENT STATE, then SESSION HISTORY. It replaces the field, so send the whole text.",
      }),
    ),
  }),
  success: TicketWriteResult,
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update your ticket")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const NotifyUserTool = Tool.make("notify_user", {
  description:
    "Show the owner a notification and list it under Waiting on you, as your session's words. Use it when you are blocked on something only the owner can do. It asks; it approves or answers nothing.",
  parameters: Schema.Struct({
    awaiting: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
      description: "What you are waiting for, in a few words.",
    }),
    message: Schema.optional(
      Schema.String.check(Schema.isMaxLength(2_000)).annotate({ description: "More detail." }),
    ),
    ticketCode: Schema.optional(TicketCode),
  }),
  success: Schema.Struct({ notified: Schema.Boolean }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Notify the owner")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProposeTimeEntryTool = Tool.make("propose_time_entry", {
  description:
    "Propose a time entry of all unbooked hours; it replaces the ticket's open one. Only the owner books.",
  parameters: Schema.Struct({
    ticketCode: Schema.optional(TicketCode),
    hours: Schema.Number.annotate({ description: "Hours, above 0 and at most 24, e.g. 1.5." }),
    description: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)).annotate({
      description: "Customer-shareable report of what was delivered.",
    }),
    chain: Schema.optional(
      Schema.String.check(Schema.isMaxLength(300)).annotate({
        description: "How the hours were worked out, one line.",
      }),
    ),
    runningTotal: Schema.optional(
      Schema.String.check(Schema.isMaxLength(300)).annotate({
        description: "Booked so far against the quote, one line.",
      }),
    ),
  }),
  success: Schema.Struct({
    cardId: Schema.String,
    booked: Schema.Boolean,
    replaced: Schema.Int.annotate({
      description: "How many open cards of the ticket it took the place of.",
    }),
    note: Schema.String,
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Propose a time entry")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DraftClientTextTool = Tool.make("draft_client_text", {
  description:
    "Draft text for the client, such as a ticket comment or estimate. It goes to Client drafts, where the owner reads, edits and approves it; this call posts nothing.",
  parameters: Schema.Struct({
    ticketCode: Schema.optional(TicketCode),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(5_000)).annotate({
      description: "The text, in the owner's voice.",
    }),
    label: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(40)).annotate({
        description: "What kind of text it is. Default: client comment.",
      }),
    ),
  }),
  success: Schema.Struct({ cardId: Schema.String, posted: Schema.Boolean, note: Schema.String }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Draft client text")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProposeTaskTool = Tool.make("propose_task", {
  description:
    "Propose a new Invoyer task. The owner sees a card and creates, edits or skips it; this call creates nothing. A subtask takes its parent's project; otherwise the project you name, else your own task's.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
    description: TrimmedNonEmptyString.check(Schema.isMaxLength(10_000)).annotate({
      description: "What the task is about; it becomes the task's scope.",
    }),
    parentCode: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(40)).annotate({
        description: "Code of the task this is a subtask of.",
      }),
    ),
    project: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(255)).annotate({
        description: "An Invoyer project's id or exact name.",
      }),
    ),
  }),
  success: Schema.Struct({
    cardId: Schema.String,
    created: Schema.Boolean,
    project: Schema.Struct({ id: Schema.Number, name: Schema.String }),
    note: Schema.String,
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Propose a task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RecordCouncilReviewTool = Tool.make("record_council_review", {
  description:
    "Record one round of a council review of your ticket, for the owner's Council page. Call it once every finding of the round has a verdict; the same target and round again replaces the record. Only the ticket's main session can. The owner answers rejected findings in the chat, not on that page.",
  parameters: Schema.Struct({
    target: HarnessCouncilTarget.annotate({
      description: "plan: the spec and plan review. diff: the ticket's code.",
    }),
    round: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
    scores: Schema.Array(
      Schema.Struct({
        lens: TrimmedNonEmptyString,
        score: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
      }),
    ).check(Schema.isMaxLength(20)),
    findings: Schema.Array(
      Schema.Struct({
        id: TrimmedNonEmptyString,
        severity: HarnessCouncilSeverity,
        title: TrimmedNonEmptyString,
        location: Schema.optional(Schema.String),
        verdict: HarnessCouncilVerdict,
        claim: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
        commit: Schema.optional(Schema.String),
      }),
    )
      .check(Schema.isMaxLength(100))
      .annotate({
        description:
          "For a rejected finding give claim, the reviewer's words, and reason, why you rejected it. A text over 500 characters is cut.",
      }),
    diff: Schema.optional(HarnessCouncilDiff),
    tokens: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "Tokens the reviewers used.",
      }),
    ),
  }),
  success: Schema.Struct({
    ticketCode: Schema.String,
    replaced: Schema.Boolean,
    textsCut: Schema.Int,
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Record a council review")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AddRepositoryTool = Tool.make("add_repository", {
  description:
    "Take a repository of a project with several into your ticket: makes the ticket's own copy at ./<name> in your folder, on the ticket's branch, cut from the newest commit of the repository's main branch, with .env linked and vendor and node_modules copied. The main folder stays untouched. An existing ticket branch is continued. Read notes in the answer: they say what the copy still needs. Only the ticket's own chat can.",
  parameters: Schema.Struct({
    repository: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)).annotate({
      description: "The repository's name, as your instructions list it.",
    }),
    branch_name: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
        description:
          "Another branch for this ticket. Only with its first copy: every copy is on the same branch.",
      }),
    ),
  }),
  success: Schema.Struct({
    path: Schema.String,
    branch: Schema.String,
    base: Schema.String,
    notes: Schema.Array(Schema.String),
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Take in a repository")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FillStatus = Schema.Literals([
  "filled",
  "no_match",
  "ambiguous",
  "origin_mismatch",
  "field_not_found",
  "op_unavailable",
  "touch_id_refused",
  "extension_unavailable",
  "op_error",
]);

const CredentialsFillTool = Tool.make("harness_credentials_fill", {
  description:
    "Fill a sign-in form in a Claude in Chrome tab from the owner's Harness 1Password vault (test logins). Use it only on a sign-in form. It fills the username, password and one-time code but never submits: click Sign in yourself afterwards. You never see the values. Never ask the owner for a password and never type one yourself. On ambiguous, call once more with itemHint set to one of the candidates if the owner's words name it. On any other status than filled, stop and tell the owner the status word; do not retry or work around it.",
  parameters: Schema.Struct({
    tabId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "The Claude in Chrome tab id of the page with the sign-in form.",
    }),
    siteUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)).annotate({
      description: "The URL of that page. Only its origin is matched against the vault items.",
    }),
    itemHint: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(100)).annotate({
        description: "Part of a 1Password item title, to choose between several items.",
      }),
    ),
  }),
  success: Schema.Struct({
    status: FillStatus,
    origin: Schema.NullOr(Schema.String),
    itemTitle: Schema.optional(Schema.String),
    candidates: Schema.optional(Schema.Array(Schema.String)),
    filledFields: Schema.optional(Schema.Array(Schema.Literals(["username", "password", "otp"]))),
  }),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Fill a sign-in form")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReportLiveStepTool = Tool.make("report_live_step", {
  description:
    "Report how this live step went, once, at its end. Only what you saw yourself. The ticket's chat hears it and goes on.",
  parameters: Schema.Struct({
    result: HarnessTestLiveResult.annotate({
      description:
        "good: all fine. owed: a part still waits, named in `owed`. bad: a wrong version, an error, a failed command, or neither version nor log can be read.",
    }),
    note: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)).annotate({
      description: "What you saw, in one to three plain sentences.",
    }),
    owed: Schema.optional(
      Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200)))
        .check(Schema.isMaxLength(5))
        .annotate({ description: "What still waits, only with owed." }),
    ),
    pictures: Schema.optional(
      HarnessTestRun.annotate({ description: "The run of your record, when it has pictures." }),
    ),
  }),
  success: Schema.Struct({}),
  failure: HarnessToolError,
  dependencies,
})
  .annotate(Tool.Title, "Report a live step")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // Its chat ends with this call, so it must not wait behind tool search.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.liveStepsOnly);

export const HarnessToolkit = Toolkit.make(
  GetTicketTool,
  UpdateTicketTool,
  NotifyUserTool,
  ProposeTimeEntryTool,
  DraftClientTextTool,
  ProposeTaskTool,
  RecordCouncilReviewTool,
  AddRepositoryTool,
  CredentialsFillTool,
  ReportLiveStepTool,
);
