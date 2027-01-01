import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GitCommandError } from "@t3tools/contracts/git";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { CcdPlanItem, CcdSessionRow, CcdTurnEvent } from "@t3tools/contracts/harnessCcd";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Tool from "effect/ai/Tool";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessCards } from "../mcp/HarnessCards.ts";
import {
  checkedOutBranch,
  copyHolds,
  type GitRun,
  TicketCopies,
} from "../repositories/TicketCopies.ts";
import { whyNoSignOff } from "../steps/signoff.ts";
import { quoted } from "../tests/spelledOut.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine, pushNoticeTopic } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import {
  branchRefusal,
  invalidRequest as invalid,
  makeFolders,
  makeStartSession,
  unreadableSession as unavailable,
} from "./startSession.ts";
import { CcdSessionMgmtToolkit, CcdSessionToolkit, CcdTurnToolkit } from "./tools.ts";

export type { GitRun };

type Shell = OrchestrationV2ThreadShell;

const event = (value: CcdTurnEvent) => ({ ok: true, event: value });

const sessionRow = (shell: Shell): CcdSessionRow => ({
  session_id: shell.id,
  title: shell.title,
  state:
    shell.pendingRuntimeRequest !== null
      ? "needs_input"
      : shell.activeRunId !== null ||
          backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
        ? "working"
        : "idle",
  branch: shell.branch,
  worktree_path: shell.worktreePath,
  parent_session_id: shell.lineage.parentThreadId,
  archived: shell.archivedAt !== null,
});

/** The plan after one update_plan call; `null` when there is no list to change. */
function nextPlan(
  current: ReadonlyArray<CcdPlanItem> | undefined,
  input: {
    readonly items?: ReadonlyArray<CcdPlanItem> | undefined;
    readonly advance?: boolean | undefined;
    readonly done?: ReadonlyArray<number> | undefined;
    readonly start?: number | undefined;
  },
): ReadonlyArray<CcdPlanItem> | null {
  if (input.items !== undefined) return input.items;
  if (current === undefined) return null;
  const items = current.map((item) => ({ ...item }));
  if (input.advance === true) {
    const active = items.findIndex((item) => item.status === "in_progress");
    if (active >= 0) items[active]!.status = "completed";
    const next = items.findIndex((item, at) => at > active && item.status === "pending");
    if (next >= 0) items[next]!.status = "in_progress";
  }
  for (const step of input.done ?? []) {
    if (items[step - 1] !== undefined) items[step - 1]!.status = "completed";
  }
  if (input.start !== undefined && items[input.start - 1] !== undefined) {
    for (const item of items) if (item.status === "in_progress") item.status = "pending";
    items[input.start - 1]!.status = "in_progress";
  }
  return items;
}

export { branchRefusal, checkedOutBranch };

const removedNote = (branch: string | null) =>
  branch === null
    ? "Its worktree was removed."
    : `Its worktree was removed; its branch ${branch} is kept.`;

/**
 * F8: an archived session's worktree goes only when nothing lives only there: clean, no ignored
 * dotfile, and what it has checked out merged into the coordinator's branch. The branch itself is
 * always kept.
 */
export const disposeWorktree = Effect.fn("Ccd.disposeWorktree")(function* (input: {
  readonly run: GitRun;
  readonly remove: (cwd: string, path: string) => Effect.Effect<void, GitCommandError>;
  readonly worktreePath: string | null;
  /** Whether a worktree is the one the app made at that place. */
  readonly own: (worktreePath: string) => Effect.Effect<boolean>;
  readonly branch: string | null;
  /** The branch the coordinator has checked out now, read from git. */
  readonly parentBranch: string | null;
}) {
  const kept = (note: string) => ({ worktree: "kept" as const, note });
  const path = input.worktreePath;
  if (path === null) return { worktree: "none" as const, note: "It had no worktree of its own." };
  const holds = yield* copyHolds({
    run: input.run,
    copy: path,
    own: input.own(path),
    savedIn: input.parentBranch === null ? null : `refs/heads/${input.parentBranch}`,
  });
  if (holds.length > 0) {
    const said = holds.map((hold) => {
      switch (hold.kind) {
        case "strange":
          return `What is at ${path} is not the worktree that was made there, so it was kept.`;
        case "unread":
          return `Its worktree at ${path} could not be read, so it was kept.`;
        case "changes":
          return `Its worktree at ${path} has changes that are not committed, so it was kept.`;
        case "files":
          return `Its worktree at ${path} was kept: ignored files: ${hold.names.join(", ")}.`;
        case "repositories":
          return `Its worktree at ${path} was kept: it holds a repository of its own: ${hold.names.join(", ")}.`;
        case "unknown":
          return `Its worktree at ${path} was kept: your own branch could not be read, so its merge is unknown.`;
        case "unsaved":
          return `What its worktree at ${path} has checked out is not merged into ${input.parentBranch}, so it was kept.`;
      }
    });
    return kept(said.join(" "));
  }
  const common = yield* input
    .run(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    .pipe(Effect.option);
  if (common._tag === "None" || common.value.exitCode !== 0) {
    return kept(`Its repository could not be found, so its worktree at ${path} was kept.`);
  }
  const root = common.value.stdout.trim().replace(/\/\.git\/?$/u, "");
  const removed = yield* input.remove(root, path).pipe(Effect.option);
  return removed._tag === "None"
    ? kept(`Git did not remove its worktree at ${path}, so it was kept.`)
    : {
        worktree: "removed" as const,
        note: removedNote(input.branch),
      };
});

const makeShared = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { git, run, folderOf } = yield* makeFolders;
  const shellOf = (id: ThreadId) =>
    threads.getThreadShell(id).pipe(
      Effect.mapError(unavailable),
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
    );
  const caller = Effect.fn("Ccd.caller")(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const invocation = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
    const self = yield* shellOf(invocation.thread.threadId);
    if (self === null) return yield* unavailable();
    return { scope: invocation, self };
  });
  const childrenOf = (id: ThreadId) =>
    threads.listAppOwnedChildThreadIds(id).pipe(Effect.mapError(unavailable));
  /** F9: the caller's parent, the sessions it started and their siblings; never itself. */
  const family = Effect.fn("Ccd.family")(function* (self: Shell) {
    const parent = self.lineage.parentThreadId;
    const ids = new Set<ThreadId>([
      ...(parent === null ? [] : [parent, ...(yield* childrenOf(parent))]),
      ...(yield* childrenOf(self.id)),
    ]);
    ids.delete(self.id);
    const shells: Array<Shell> = [];
    for (const id of ids) {
      const shell = yield* shellOf(id);
      if (shell !== null) shells.push(shell);
    }
    return shells;
  });
  const member = Effect.fn("Ccd.member")(function* (self: Shell, sessionId: string) {
    const id = sessionId === "parent" ? self.lineage.parentThreadId : ThreadId.make(sessionId);
    const found = (yield* family(self)).find((shell) => shell.id === id);
    if (found === undefined) {
      return yield* invalid(
        `${sessionId} is not a session of your family (your parent, the sessions you started and their siblings).`,
      );
    }
    return found;
  });
  return { threads, caller, family, member, folderOf, git, run };
});

/** At most this many suggestions of a chat wait for the owner at once. */
const MAX_SUGGESTIONS = 3;
const SUGGESTION_TITLE = 80;
const SUGGESTION_WHY = 200;
/** The owner reads all of it before a click starts it, and it goes into the ticket's scope. */
const SUGGESTION_BRIEF = 20_000;

const oneLine = (text: string) => text.trim().replace(/\s+/gu, " ");

/** The first sentence of a text on one line, cut where it is longer than a card holds. */
function firstSentence(text: string): string {
  const line = oneLine(text);
  const sentence = /^.+?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
  return sentence.length <= SUGGESTION_WHY
    ? sentence
    : `${sentence.slice(0, SUGGESTION_WHY - 1).trimEnd()}…`;
}

const makeSession = Effect.gen(function* () {
  const { caller } = yield* makeShared;
  const { place, start, elsewhere } = yield* makeStartSession;
  const engine = yield* HarnessEngine;
  const cards = yield* HarnessCards;
  const tickets = yield* TicketService;

  /** `initiation: "own_initiative"`: a card the owner starts, puts aside or dismisses. */
  const suggest = Effect.fn("Ccd.suggest")(function* (
    self: Shell,
    input: Tool.Parameters<typeof CcdSessionToolkit.tools.start_session>,
  ) {
    const code = ticketCodeOf(self);
    if (code === null) {
      return yield* invalid("This session has no Invoyer task code, so it can suggest nothing.");
    }
    const own = input.place === "newTicket";
    const left = (
      [
        ["model", input.model !== undefined],
        ["branch_name", input.branch_name !== undefined],
        ["source_branch", input.source_branch !== undefined],
        ["use_worktree false", input.use_worktree === false],
        ["cwd", own && input.cwd !== undefined],
      ] as const
    ).flatMap(([name, given]) => (given ? [name] : []));
    if (left.length > 0) {
      return yield* invalid(
        `A suggestion${own ? " for a new ticket" : ""} takes no ${left.join(", ")}: the owner starts it as the card shows it. Leave it out.`,
      );
    }
    const title = oneLine(input.title ?? input.name ?? "");
    if (title === "" || title.length > SUGGESTION_TITLE) {
      return yield* invalid(
        `A suggestion needs a title of at most ${SUGGESTION_TITLE} characters, in the owner's words.`,
      );
    }
    const why =
      input.why === undefined ? firstSentence(input.background ?? "") : oneLine(input.why);
    if (why === "") {
      return yield* invalid(
        "Say why in one sentence the owner understands: give why, or background that starts with it.",
      );
    }
    const prompt = [input.background, input.prompt]
      .filter((part) => part !== undefined)
      .join("\n\n");
    if (prompt.length > SUGGESTION_BRIEF) {
      return yield* invalid(
        `The brief of a suggestion has at most ${SUGGESTION_BRIEF} characters with its background: the owner reads it before starting it.`,
      );
    }
    // What would stop a sub-session is said now, to the one who can mend it.
    const copy = own ? null : (yield* place(self, input)).copy;
    const project = yield* tickets.get(code).pipe(
      Effect.map((ticket) => ticket.project),
      // A part of this ticket starts without it; the card only shows its name.
      Effect.catch((error) => (own ? invalid(error.message) : Effect.succeed(null))),
    );
    if (own && project === null) {
      return yield* invalid(
        `${code} has no project in Invoyer, so a new ticket has no place. Suggest it with place ticket.`,
      );
    }
    const result = yield* cards
      .propose({
        threadId: self.id,
        ticketCode: code,
        runId: self.activeRunId ?? undefined,
        maxPending: MAX_SUGGESTIONS,
        proposal: {
          kind: "session",
          title,
          why,
          prompt,
          place: own ? "newTicket" : "ticket",
          project,
          repository: copy?.repository.name ?? null,
        },
      })
      .pipe(Effect.mapError((error) => invalid(error.message)));
    switch (result._tag) {
      case "tooMany":
        return yield* invalid(
          `${result.pending} suggestions of this session wait for the owner already. Take one back with dismiss_task, or leave this one out.`,
        );
      case "known":
        return yield* invalid(
          result.as === "dismissed"
            ? "The owner dismissed this. Do not suggest it again."
            : `You suggested this already: it ${result.as === "open" ? "waits for the owner" : "was started"}.`,
        );
      case "proposed":
        return {
          task_id: result.card.id,
          title,
          status: "suggested",
          note: "The owner sees a card. Nothing runs until they start it. Take it back with dismiss_task when it is no longer needed.",
        };
    }
  });

  return {
    start_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        if (self.lineage.relationshipToParent === "subagent") {
          return yield* invalid(
            "A sub-session cannot start or suggest sessions. Park the work and report it in your final message; your coordinator decides.",
          );
        }
        if (input.proposal_id !== undefined) {
          return yield* invalid(
            "Only the owner starts a suggestion, with Start on its card. If they told you to do it now, start it with user_asked and its brief, and take the card back with dismiss_task.",
          );
        }
        if (input.initiation === "offer") {
          return yield* invalid(
            "Resolver has no offers. Suggest it with own_initiative, or ask the owner in wrap_up.",
          );
        }
        if (input.context === "fork") {
          return yield* invalid(
            'Resolver has no forked sessions. Use context "fresh" with a self-contained prompt and background.',
          );
        }
        const unsupported = (
          ["target", "host", "preset", "environment", "repository", "permission_mode"] as const
        ).filter((key) => input[key] !== undefined);
        if (unsupported.length > 0) return yield* elsewhere(unsupported.join(", "));
        if (input.initiation === "own_initiative") return yield* suggest(self, input);
        const { threadId, title, status, worktree } = yield* start(scope, self, input);
        return {
          session_id: threadId,
          title,
          status,
          note: `${worktree ? "It works in its own worktree. " : ""}When it ends a turn you get a note quoting its final report. Message it with mcp__ccd_session_mgmt__send_message.${input.effort === undefined ? "" : " effort is not supported here and was left at yours."}${input.wake_when_done === undefined ? "" : " wake_when_done is not supported here: you get the note whenever it ends a turn."}`,
        };
      }),
    ),
    dismiss_task: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const card = yield* cards
          .changeSuggestion(input.task_id, { threadId: self.id }, () => null)
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (card === null || typeof card === "string") {
          return yield* invalid(
            "This session has no open suggestion with that id: the owner started or dismissed it, you took it back already, or another session made it.",
          );
        }
        return { dismissed: true };
      }),
    ),
    mark_chapter: McpToolAccess.actsAsCaller((input) =>
      Effect.succeed(
        event({
          type: "turn.chapter",
          title: input.title,
          ...(input.summary === undefined ? {} : { summary: input.summary }),
        }),
      ),
    ),
    PushNotification: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const code = ticketCodeOf(self);
        // An agent's words are always shown as its session's, never as the app's.
        yield* engine
          .notifyOwner({
            topic: pushNoticeTopic(self.id),
            title: `${code === null ? self.title : code}: ${input.message}`.slice(0, 200),
            body: `From the session ${quoted(self.title)}.`,
            threadId: self.id,
          })
          .pipe(Effect.mapError(unavailable));
        return event({
          type: "owner.notify",
          message: input.message,
          ...(input.status === undefined ? {} : { status: input.status }),
        });
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdSessionToolkit.tools>;
});

const makeSessionMgmt = Effect.gen(function* () {
  const { threads, caller, family, member, folderOf, git, run } = yield* makeShared;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const ticketCopies = yield* TicketCopies;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  /** `disposeWorktree` for a session whose folder holds its copies: the folder goes as a whole. */
  const disposeFolder = Effect.fn("Ccd.disposeFolder")(function* (target: Shell) {
    const { removed, reasons } = yield* ticketCopies
      .tidy(target.id)
      .pipe(Effect.catch((error) => Effect.succeed({ removed: false, reasons: [error.message] })));
    return removed
      ? {
          worktree: "removed" as const,
          note: removedNote(target.branch),
        }
      : {
          worktree: "kept" as const,
          note: `Its folder at ${target.worktreePath} was kept: ${reasons.join("; ") || "another chat works in it, or it is gone already"}.`,
        };
  });
  return {
    send_message: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        const target = yield* member(self, input.session_id);
        // Sent as the caller's (agent, mcp): never a human turn, and approval lines are stripped.
        yield* orchestrator.sendToThread(scope, {
          threadId: target.id,
          message: input.message,
          mode: "auto",
        });
        // An ended unit given a new turn works again on the board.
        const board = yield* Effect.serviceOption(UnitBoard);
        if (Option.isSome(board)) {
          yield* board.value.threadResumed(target.id).pipe(Effect.mapError(unavailable));
        }
        return { delivered: true, session_id: target.id };
      }),
    ),
    list_events: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        const target = yield* member(self, input.session_id);
        const before = input.before_uuid === undefined ? undefined : Number(input.before_uuid);
        if (before !== undefined && !(Number.isInteger(before) && before >= 0)) {
          return yield* invalid("before_uuid is not a cursor this tool gave.");
        }
        const page = yield* orchestrator.readThread(scope, {
          threadId: target.id,
          view: "messages",
          limit: input.limit ?? 40,
          ...(before === undefined ? {} : { beforePosition: before }),
        });
        const lines = [...page.items]
          .sort((a, b) => a.position - b.position)
          .map((item) => {
            const who =
              item.createdBy === "user" ? "user" : item.createdBy === "agent" ? "agent" : item.type;
            return `[${who}] ${item.title ? `${item.title}: ` : ""}${item.text ?? ""}`;
          });
        return {
          session_id: target.id,
          transcript: lines.join("\n\n"),
          before_uuid:
            page.earlierPosition === undefined || page.earlierPosition === null
              ? null
              : String(page.earlierPosition),
        };
      }),
    ),
    list_sessions: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const rows = (yield* family(self))
          .filter((shell) => input.include_archived === true || shell.archivedAt === null)
          .map(sessionRow);
        return { sessions: rows.slice(0, input.limit ?? 20) };
      }),
    ),
    get_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        return sessionRow(
          input.session_id === "self" ? self : yield* member(self, input.session_id),
        );
      }),
    ),
    archive_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const target = yield* member(self, input.session_id);
        if (target.lineage.parentThreadId !== self.id) {
          return yield* invalid("You can archive only the sessions you started.");
        }
        const state = sessionRow(target).state;
        if (state !== "idle") {
          return yield* invalid(
            `${target.title} is ${state === "working" ? "still working" : "waiting for an answer"}; archive it once it is idle.`,
          );
        }
        const ownFolder = yield* folderOf(self);
        const real = (folder: string) =>
          fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
        // Its thread is archived; the folder is the caller's too, so it stays.
        const inMyFolder =
          target.worktreePath !== null &&
          ownFolder !== undefined &&
          (yield* real(target.worktreePath)) === (yield* real(ownFolder));
        if (target.archivedAt === null) {
          const commandId = CommandId.make(
            `ccd:archive:${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`,
          );
          yield* ticketCopies
            .archiving(
              target.id,
              threads.dispatch({ type: "thread.archive", commandId, threadId: target.id }),
            )
            .pipe(Effect.mapError(unavailable));
        }
        // The session is archived by now, so what can't be read only keeps its folder.
        const inTicketFolder =
          (yield* ticketCopies.list(target.id).pipe(Effect.orElseSucceed(() => null))) !== null;
        const disposal = inMyFolder
          ? { worktree: "kept" as const, note: "Worktree kept: it is your folder." }
          : inTicketFolder
            ? yield* disposeFolder(target)
            : yield* disposeWorktree({
                run,
                remove: (cwd, path) => git.removeWorktree({ cwd, path, force: false }),
                worktreePath: target.worktreePath,
                own: (worktree) => ticketCopies.ownWorktree(target.projectId, worktree),
                branch: target.branch,
                parentBranch: yield* checkedOutBranch(run, ownFolder),
              });
        const board = yield* Effect.serviceOption(UnitBoard);
        if (Option.isSome(board)) {
          yield* board.value.threadArchived(target.id).pipe(Effect.mapError(unavailable));
        }
        return { archived: true, ...disposal };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdSessionMgmtToolkit.tools>;
});

const makeTurn = Effect.gen(function* () {
  const { caller } = yield* makeShared;
  // Kept in memory: after a server restart the next update_plan sends its items again.
  const plans = new Map<string, ReadonlyArray<CcdPlanItem>>();
  return {
    update_plan: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const items = nextPlan(plans.get(self.id), input);
        if (items === null) {
          return yield* invalid("There is no plan yet: send the whole plan as items first.");
        }
        plans.set(self.id, items);
        return event({
          type: "turn.plan",
          ...(input.intro === undefined ? {} : { intro: input.intro }),
          items,
        });
      }),
    ),
    wrap_up: McpToolAccess.actsAsCaller((input) => {
      const { recap, ask, actions = [], blocked } = input;
      const texts = [ask ?? "", ...actions.map(({ label }) => label)];
      const why = texts.map(whyNoSignOff).find((found) => found !== null);
      return why !== undefined
        ? invalid(why)
        : Effect.succeed(
            event({
              type: "turn.wrapUp",
              recap,
              ...(ask === undefined ? {} : { ask }),
              actions,
              ...(blocked === undefined ? {} : { blocked }),
            }),
          );
    }),
  } satisfies McpToolAccess.Handlers<typeof CcdTurnToolkit.tools>;
});

export const sessionLayer = McpToolAccess.toLayer(CcdSessionToolkit, makeSession);
export const sessionMgmtLayer = McpToolAccess.toLayer(CcdSessionMgmtToolkit, makeSessionMgmt);
export const turnLayer = McpToolAccess.toLayer(CcdTurnToolkit, makeTurn);
