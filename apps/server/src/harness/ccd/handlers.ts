import {
  CommandId,
  type GitCommandError,
  OrchestratorMcpFailure,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { CcdPlanItem, CcdSessionRow, CcdTurnEvent } from "@t3tools/contracts/harnessCcd";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { CcdSessionMgmtToolkit, CcdSessionToolkit, CcdTurnToolkit } from "./tools.ts";

type Shell = OrchestrationV2ThreadShell;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The app could not read this session.",
  });
const event = (value: CcdTurnEvent) => ({ ok: true, event: value });

export const sessionRow = (shell: Shell): CcdSessionRow => ({
  session_id: shell.id,
  title: shell.title,
  state:
    shell.pendingRuntimeRequest !== null
      ? "needs_input"
      : shell.activeRunId !== null
        ? "working"
        : "idle",
  branch: shell.branch,
  worktree_path: shell.worktreePath,
  parent_session_id: shell.lineage.parentThreadId,
  archived: shell.archivedAt !== null,
});

/** The plan after one update_plan call; `null` when there is no list to change. */
export function nextPlan(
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

/** Runs git in `cwd`; a non-zero exit is an answer, not a failure. */
export type GitRun = (
  cwd: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, GitCommandError>;

/**
 * F8: an archived session's worktree goes only when nothing lives only there: clean, and its
 * branch merged into the coordinator's. The branch itself is always kept.
 */
export const disposeWorktree = Effect.fn("Ccd.disposeWorktree")(function* (input: {
  readonly run: GitRun;
  readonly remove: (cwd: string, path: string) => Effect.Effect<void, GitCommandError>;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly parentBranch: string | null;
}) {
  const kept = (note: string) => ({ worktree: "kept" as const, note });
  const path = input.worktreePath;
  if (path === null) return { worktree: "none" as const, note: "It had no worktree of its own." };
  const status = yield* input.run(path, ["status", "--porcelain"]).pipe(Effect.option);
  if (status._tag === "None" || status.value.exitCode !== 0) {
    return kept(`Its worktree at ${path} could not be read, so it was kept.`);
  }
  if (status.value.stdout.trim() !== "") {
    return kept(`Its worktree at ${path} has changes that are not committed, so it was kept.`);
  }
  if (input.branch === null || input.parentBranch === null) {
    return kept(`Its worktree at ${path} was kept: without both branches its merge is unknown.`);
  }
  const merged = yield* input
    .run(path, [
      "merge-base",
      "--is-ancestor",
      `refs/heads/${input.branch}`,
      `refs/heads/${input.parentBranch}`,
    ])
    .pipe(Effect.option);
  if (merged._tag === "None" || merged.value.exitCode !== 0) {
    return kept(
      `Its branch ${input.branch} is not merged into ${input.parentBranch}, so its worktree at ${path} was kept.`,
    );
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
        note: `Its worktree was removed; its branch ${input.branch} is kept.`,
      };
});

const makeShared = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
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
  return { threads, caller, family, member };
});

const makeSession = Effect.gen(function* () {
  const { caller } = yield* makeShared;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const engine = yield* HarnessEngine;
  return {
    start_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        if (self.lineage.relationshipToParent === "subagent") {
          return yield* invalid(
            "A sub-session cannot start sessions. Park the work and report it in your final message; your coordinator decides.",
          );
        }
        if ((input.initiation ?? "user_asked") !== "user_asked") {
          return yield* invalid(
            "Harness starts only sessions with initiation user_asked. Name the proposed work in your reply instead of a card.",
          );
        }
        if (input.context === "fork") {
          return yield* invalid(
            'Harness has no forked sessions. Use context "fresh" with a self-contained prompt and background.',
          );
        }
        const elsewhere = (
          [
            "cwd",
            "target",
            "host",
            "preset",
            "environment",
            "repository",
            "proposal_id",
            "permission_mode",
          ] as const
        ).filter((key) => input[key] !== undefined);
        if (elsewhere.length > 0) {
          return yield* invalid(
            `Harness starts sessions only in this project on this computer; ${elsewhere.join(", ")} is not supported. Leave it out.`,
          );
        }
        const worktree = input.use_worktree !== false;
        const title = input.title ?? input.name;
        const result = yield* orchestrator
          .delegateTask(scope, {
            task:
              input.background === undefined
                ? input.prompt
                : `${input.background}\n\n${input.prompt}`,
            ...(title === undefined ? {} : { title }),
            isolation: worktree ? "worktree" : "shared",
            mode: "async",
            ...(input.model === undefined ? {} : { target: { model: input.model } }),
          })
          .pipe(
            Effect.provideService(
              OrchestratorMcpService.DelegatedWorktree,
              worktree ? { branch: input.branch_name, baseRef: input.source_branch } : undefined,
            ),
          );
        if (result.childThreadId === null) {
          return yield* invalid("The session did not start here.");
        }
        return {
          session_id: result.childThreadId,
          title: title ?? "",
          status: result.status,
          note: `${worktree ? "It works in its own worktree. " : ""}When it ends a turn you get a note quoting its final report. Message it with mcp__ccd_session_mgmt__send_message.${input.effort === undefined ? "" : " effort is not supported here and was left at yours."}`,
        };
      }),
    ),
    dismiss_task: McpToolAccess.actsAsCaller(() => Effect.succeed({ dismissed: true })),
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
            topic: `push:${self.id}`,
            title: `${code === null ? self.title : code}: ${input.message}`.slice(0, 200),
            body: `From the session "${self.title}".`,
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
  const { threads, caller, family, member } = yield* makeShared;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const run: GitRun = (cwd, args) =>
    git.execute({ operation: "Ccd.archiveSession", cwd, args, allowNonZeroExit: true });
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
            return `[${who}] ${item.title === null ? "" : `${item.title}: `}${item.text ?? ""}`;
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
        if (sessionRow(target).state === "working") {
          return yield* invalid(`${target.title} is still working; archive it once it is idle.`);
        }
        if (target.archivedAt === null) {
          const commandId = CommandId.make(
            `ccd:archive:${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`,
          );
          yield* threads
            .dispatch({ type: "thread.archive", commandId, threadId: target.id })
            .pipe(Effect.mapError(unavailable));
        }
        const disposal = yield* disposeWorktree({
          run,
          remove: (cwd, path) => git.removeWorktree({ cwd, path, force: false }),
          worktreePath: target.worktreePath,
          branch: target.branch,
          parentBranch: self.branch,
        });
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
    wrap_up: McpToolAccess.actsAsCaller((input) =>
      Effect.succeed(
        event({
          type: "turn.wrapUp",
          recap: input.recap,
          ...(input.ask === undefined ? {} : { ask: input.ask }),
          actions: input.actions ?? [],
          ...(input.blocked === undefined ? {} : { blocked: input.blocked }),
        }),
      ),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdTurnToolkit.tools>;
});

export const sessionLayer = McpToolAccess.toLayer(CcdSessionToolkit, makeSession);
export const sessionMgmtLayer = McpToolAccess.toLayer(CcdSessionMgmtToolkit, makeSessionMgmt);
export const turnLayer = McpToolAccess.toLayer(CcdTurnToolkit, makeTurn);
