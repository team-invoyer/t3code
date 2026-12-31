import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import { taskCode } from "@t3tools/issue-tracker-invoyer/shared/issueUrl";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { isMainSession } from "../accounts/refusedTools.ts";
import { CouncilStore } from "../council/CouncilStore.ts";
import { CredentialsService } from "../credentials/CredentialsService.ts";
import { siteOrigin } from "../credentials/match.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { LiveRuns } from "../tests/LiveRuns.ts";
import { quoted } from "../tests/spelledOut.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { TicketService, timeEntryHours } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { HarnessCards, type CardProposal } from "./HarnessCards.ts";
import { FIELD_CHARS, HarnessToolkit, type TicketTextField } from "./tools.ts";

const MAX_PENDING_PER_THREAD = 20;
/** How far up a sub-session's parents its task code is looked for. */
const MAX_LINEAGE = 8;
const TEXT_FIELDS: ReadonlyArray<TicketTextField> = [
  "gameplan",
  "scope",
  "acceptanceCriteria",
  "testQaPlan",
  "flowchart",
];

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The app could not read this session.",
  });

/** Control characters have no place in a one-line notification. */
const oneLine = (text: string) => text.replace(/\p{Cc}/gu, " ");
const clip = (text: string, chars: number) => {
  const trimmed = text.trim();
  const units = Array.from(trimmed);
  return units.length > chars ? `${units.slice(0, chars).join("")}…` : trimmed;
};

/** `get_ticket` without `field`: every long text field cut to `FIELD_CHARS`. */
function cutTicket(ticket: TicketDetail): {
  readonly ticket: TicketDetail;
  readonly cut: ReadonlyArray<TicketTextField>;
} {
  const cut = TEXT_FIELDS.filter((name) => (ticket[name]?.length ?? 0) > FIELD_CHARS);
  const shortened = { ...ticket };
  for (const name of cut) shortened[name] = ticket[name]!.slice(0, FIELD_CHARS);
  return { ticket: shortened, cut };
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tickets = yield* TicketService;
  const engine = yield* HarnessEngine;
  const cards = yield* HarnessCards;
  const council = yield* CouncilStore;
  const credentials = yield* CredentialsService;
  const copies = yield* TicketCopies;
  const liveRuns = yield* LiveRuns;

  /** The calling thread and the task code it works under: its own, else its nearest parent's. */
  const caller = Effect.fn("HarnessToolkit.caller")(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const invocation = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
    let self: OrchestrationV2ThreadShell | null = null;
    let next: ThreadId | null = invocation.thread.threadId;
    for (let depth = 0; next !== null && depth < MAX_LINEAGE; depth++) {
      const shell: OrchestrationV2ThreadShell | null = yield* threads
        .getThreadShell(next)
        .pipe(Effect.mapError(unavailable));
      if (shell === null || shell.deletedAt !== null) break;
      self ??= shell;
      const code = ticketCodeOf(shell);
      if (code !== null) return { thread: self, code };
      next = shell.lineage.parentThreadId;
    }
    return yield* invalid("This session has no Invoyer task code, so it has no ticket.");
  });

  const codeOr = (raw: string | undefined, own: string) => {
    if (raw === undefined) return Effect.succeed(own);
    const code = taskCode(raw);
    return code === null
      ? Effect.fail(invalid(`"${raw}" is not a task code.`))
      : Effect.succeed(code);
  };

  const propose = Effect.fn("HarnessToolkit.propose")(function* (
    threadId: string,
    ticketCode: string,
    proposal: CardProposal,
    what: string,
  ) {
    const result = yield* cards.propose({
      threadId,
      ticketCode,
      proposal,
      maxPending: MAX_PENDING_PER_THREAD,
    });
    if (result._tag === "known") return yield* invalid("This session proposed that already.");
    if (result._tag === "tooMany") {
      return yield* invalid(
        `${result.pending} ${what} of this session wait for the owner already; propose more after they are decided.`,
      );
    }
    return result;
  });

  const projectFor = Effect.fn("HarnessToolkit.projectFor")(function* (
    own: string,
    parentCode: string | undefined,
    named: string | undefined,
  ) {
    const byName = (name: string) =>
      tickets.projects().pipe(
        Effect.flatMap((all) => {
          const found = all.find(
            (project) => String(project.id) === name || project.name.trim() === name,
          );
          return found === undefined
            ? Effect.fail(invalid(`There is no Invoyer project "${name}".`))
            : Effect.succeed(found);
        }),
      );
    const of = (code: string) =>
      tickets
        .get(code)
        .pipe(
          Effect.flatMap((ticket) =>
            ticket.project === null
              ? Effect.fail(invalid(`${code} has no project in Invoyer.`))
              : Effect.succeed(ticket.project),
          ),
        );
    if (parentCode !== undefined) {
      const parent = yield* of(parentCode);
      if (named !== undefined && (yield* byName(named)).id !== parent.id) {
        return yield* invalid(
          `A subtask belongs to its parent's project (${parent.name}). Leave project out or name that one.`,
        );
      }
      return parent;
    }
    return named === undefined ? yield* of(own) : yield* byName(named);
  });

  return {
    get_ticket: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const { code } = yield* caller();
        const ticket = yield* tickets.get(code);
        if (input.field === undefined) {
          if (input.offset !== undefined) return yield* invalid("offset needs field.");
          return { ...cutTicket(ticket), field: null };
        }
        const whole = ticket[input.field] ?? "";
        const offset = input.offset ?? 0;
        const end = offset + FIELD_CHARS;
        return {
          ticket: null,
          cut: [],
          field: {
            name: input.field,
            text: whole.slice(offset, end),
            offset,
            nextOffset: end < whole.length ? end : null,
          },
        };
      }),
    ),
    update_ticket: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { code } = yield* caller();
        return yield* tickets.updateTicket({
          code,
          stage: input.stage,
          blockedReason: input.blockedReason,
          flowchart: input.flowchart,
          internalDescription: input.handoff,
        });
      }),
    ),
    notify_user: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, code } = yield* caller();
        const ticket = yield* codeOr(input.ticketCode, code);
        const awaiting = clip(oneLine(input.awaiting), 80);
        // An agent's words are always shown as its session's, never as the app's.
        const from = quoted(thread.title, 40);
        const message = clip(oneLine(input.message ?? ""), 300);
        yield* engine.notifyOwner({
          topic: `thread ${thread.id}: ${awaiting}`,
          title: `${ticket} · ${awaiting}`,
          body:
            message === "" ? `From the session ${from}.` : `From the session ${from}: ${message}`,
          threadId: thread.id,
        });
        return { notified: true };
      }),
    ),
    propose_time_entry: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, code } = yield* caller();
        const ticket = yield* codeOr(input.ticketCode, code);
        if (timeEntryHours(input.hours) === null) {
          return yield* invalid("hours must be a number above 0 and at most 24.");
        }
        const { card, replaced } = yield* propose(
          thread.id,
          ticket,
          {
            kind: "timeEntry",
            hours: Math.round(input.hours * 100) / 100,
            description: input.description,
            chain: input.chain?.trim() || null,
            runningTotal: input.runningTotal?.trim() || null,
          },
          "time entries",
        );
        return {
          cardId: card.id,
          booked: false,
          replaced,
          note: "The owner sees a card and decides. Nothing is booked until they click Book.",
        };
      }),
    ),
    draft_client_text: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, code } = yield* caller();
        const ticket = yield* codeOr(input.ticketCode, code);
        const { card } = yield* propose(
          thread.id,
          ticket,
          { kind: "clientDraft", label: input.label ?? "client comment", text: input.text },
          "client drafts",
        );
        return {
          cardId: card.id,
          posted: false,
          note: "The owner reads, edits and approves it in Client drafts. Nothing is posted until they click Approve and post.",
        };
      }),
    ),
    propose_task: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, code } = yield* caller();
        const parentCode =
          input.parentCode === undefined ? undefined : yield* codeOr(input.parentCode, code);
        const project = yield* projectFor(code, parentCode, input.project);
        const { card } = yield* propose(
          thread.id,
          code,
          {
            kind: "task",
            title: input.title,
            description: input.description,
            parentCode: parentCode ?? null,
            project,
          },
          "task proposals",
        );
        return {
          cardId: card.id,
          created: false,
          project,
          note: "The owner sees a card and decides. Nothing is created until they click Create in Invoyer.",
        };
      }),
    ),
    record_council_review: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread, code } = yield* caller();
        if (!isMainSession(thread)) {
          return yield* invalid(
            "Only the ticket's coordinator records council reviews; a sub-session does not. Put the findings in your final report.",
          );
        }
        return { ticketCode: code, ...(yield* council.record({ ...input, ticketCode: code })) };
      }),
    ),
    report_live_step: McpToolAccess.actsAsCaller(({ result, note, owed = [], pictures }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
        if ((result === "owed") !== owed.length > 0) {
          return yield* invalid(
            "`owed` names what still waits, and goes with the result owed only.",
          );
        }
        yield* liveRuns
          .finish(thread.threadId, {
            result,
            note,
            owed,
            ...(pictures === undefined ? {} : { pictures }),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return {};
      }),
    ),
    add_repository: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { thread } = yield* caller();
        if (!isMainSession(thread)) {
          return yield* invalid(
            "Only the ticket's own chat takes in a repository; a sub-session does not. Say in your final report which one is missing.",
          );
        }
        return yield* copies
          .add({
            threadId: thread.id,
            repository: input.repository,
            branchName: input.branch_name,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }),
    ),
    harness_credentials_fill: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        yield* McpInvocationContext.requireThreadScope(scope, "This tool");
        const result = yield* credentials.fillSignIn({
          tabId: input.tabId,
          siteUrl: input.siteUrl,
          itemHint: input.itemHint,
        });
        const origin = siteOrigin(input.siteUrl);
        // The work log shows "Filled <title> into <origin>"; neither may carry a vault value.
        return {
          ...result,
          origin: origin === null ? null : yield* credentials.scrub(origin),
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof HarnessToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(HarnessToolkit, make);
