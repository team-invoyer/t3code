import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import {
  copyGit,
  type GitRun,
  isBranchName,
  mainFolderRefusal,
  TicketCopies,
} from "../repositories/TicketCopies.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";

type Shell = OrchestrationV2ThreadShell;

export const invalidRequest = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
export const unreadableSession = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The app could not read this session.",
  });

export const makeFolders = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const run = copyGit(git, "Ccd.session");
  /** The folder the session works in: its worktree, else its project's root. */
  const folderOf = (self: Shell) =>
    self.worktreePath === null
      ? projects.getById(self.projectId).pipe(
          Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
          Effect.orElseSucceed(() => undefined),
        )
      : Effect.succeed(self.worktreePath);
  return { git, run, folderOf };
});

/**
 * Why start_session may not use these branches, or `null`: each must be a valid branch name
 * (`git check-ref-format --branch`), and the new one must not exist unless it is the source.
 */
export const branchRefusal = Effect.fn("Ccd.branchRefusal")(function* (
  run: GitRun,
  cwd: string | undefined,
  input: { readonly branch: string | undefined; readonly source: string | undefined },
) {
  for (const [name, value] of [
    ["branch_name", input.branch],
    ["source_branch", input.source],
  ] as const) {
    if (value === undefined) continue;
    if (cwd === undefined) {
      return `Your folder could not be read, so ${name} cannot be checked. Leave it out.`;
    }
    if (!(yield* isBranchName(run, cwd, value))) {
      return `${name} ${value} is not a valid branch name.`;
    }
  }
  if (input.branch === undefined || input.branch === input.source || cwd === undefined) return null;
  const exists = yield* run(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${input.branch}`,
  ]).pipe(Effect.option);
  return exists._tag === "Some" && exists.value.exitCode === 0
    ? `Branch ${input.branch} already exists. Name a new branch, or leave branch_name out.`
    : null;
});

/** What a sub-session is started from; the names are start_session's inputs. */
export interface SubSessionBrief {
  readonly title?: string | undefined;
  readonly name?: string | undefined;
  readonly prompt: string;
  readonly background?: string | undefined;
  readonly use_worktree?: boolean | undefined;
  readonly branch_name?: string | undefined;
  readonly source_branch?: string | undefined;
  readonly model?: string | undefined;
  readonly cwd?: string | undefined;
}

/** start_session's own logic, for the tool and for the owner's Start on a suggestion. */
export const makeStartSession = Effect.gen(function* () {
  const { run, folderOf } = yield* makeFolders;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const projects = yield* ProjectService.ProjectService;
  const repositories = yield* ProjectRepositories;
  const ticketCopies = yield* TicketCopies;
  const threads = yield* ThreadManagementService;
  const path = yield* Path.Path;
  const refused = (error: { readonly message: string }) => invalidRequest(error.message);
  const elsewhere = (what: string) =>
    invalidRequest(
      `Resolver starts sessions only in this project on this computer; ${what} is not supported. Leave it out.`,
    );

  /** With one repository `cwd` says nothing new, so it may only name the project itself. */
  const requireProjectItself = Effect.fn("Ccd.requireProjectItself")(function* (
    self: Shell,
    cwd: string,
  ) {
    const project = yield* projects
      .getById(self.projectId)
      .pipe(Effect.mapError(unreadableSession));
    const root = path.resolve(Option.getOrUndefined(project)?.workspaceRoot ?? "/");
    if (cwd !== path.basename(root) && path.resolve(root, cwd) !== root) {
      return yield* elsewhere("cwd");
    }
  });

  /** The ticket's copy an own worktree is made of, and what it is cut from there. */
  const copyFor = Effect.fn("Ccd.copyFor")(function* (
    self: Shell,
    input: {
      readonly cwd?: string | undefined;
      readonly branch_name?: string | undefined;
      readonly source_branch?: string | undefined;
    },
  ) {
    const copies = yield* ticketCopies.list(self.id).pipe(Effect.mapError(refused));
    if (copies === null) return yield* invalidRequest(mainFolderRefusal(ticketCodeOf(self)));
    const missing = (what: string) =>
      invalidRequest(`This ticket has no copy of ${what} yet. Call add_repository first.`);
    if (input.cwd === undefined) {
      return yield* copies.length === 0
        ? missing("a repository")
        : invalidRequest(
            `This project has several repositories. Name the one the session works on with cwd, one of: ${copies.map(({ repository }) => repository.name).join(", ")}.`,
          );
    }
    const repository = yield* repositories
      .resolve(self.projectId, input.cwd)
      .pipe(Effect.mapError(refused));
    const copy = copies.find((entry) => entry.repository.folder === repository.folder);
    if (copy === undefined) return yield* missing(repository.name);
    const refusal = yield* branchRefusal(run, copy.path, {
      branch: input.branch_name,
      source: input.source_branch,
    });
    if (refusal !== null) return yield* invalidRequest(refusal);
    const wanted = input.source_branch ?? self.branch;
    if (wanted === null) {
      return yield* invalidRequest(
        "Your chat has no branch to cut from. Name one with source_branch.",
      );
    }
    // T3 starts from another branch when it does not find this one, so it has to be there.
    const source = wanted.replace(/^origin\//u, "");
    const found = yield* Effect.findFirst(
      [`refs/heads/${source}`, `refs/remotes/origin/${source}`],
      (ref) =>
        run(copy.path, ["rev-parse", "--verify", "--quiet", ref]).pipe(
          Effect.map(({ exitCode }) => exitCode === 0),
          Effect.orElseSucceed(() => false),
        ),
    );
    if (Option.isNone(found)) {
      return yield* invalidRequest(`source_branch ${source} does not exist in ${repository.name}.`);
    }
    return {
      baseRef: source,
      repository: { name: repository.name, path: repository.folder, copy: copy.path },
    };
  });

  /** What a session that shares the caller's folder is told of the repository it is meant for. */
  const sharedPlace = Effect.fn("Ccd.sharedPlace")(function* (self: Shell, cwd: string) {
    const repository = yield* repositories.resolve(self.projectId, cwd);
    const copy = (yield* ticketCopies.list(self.id))?.find(
      (entry) => entry.repository.folder === repository.folder,
    );
    return copy === undefined
      ? `Look at ${repository.name}, in ${repository.folder}: read it, never change it.`
      : `Work on ${repository.name}, in ${copy.path}.`;
  }, Effect.mapError(refused));

  /** Where it would work; fails, with nothing started, when it can't be placed there. */
  const place = Effect.fn("Ccd.place")(function* (self: Shell, input: SubSessionBrief) {
    const worktree = input.use_worktree !== false;
    const several = yield* repositories.several(self.projectId).pipe(Effect.mapError(refused));
    if (!several && input.cwd !== undefined) yield* requireProjectItself(self, input.cwd);
    const copy = several && worktree ? yield* copyFor(self, input) : null;
    if (worktree && !several) {
      const refusal = yield* branchRefusal(run, yield* folderOf(self), {
        branch: input.branch_name,
        source: input.source_branch,
      });
      if (refusal !== null) return yield* invalidRequest(refusal);
    }
    const shared =
      several && !worktree && input.cwd !== undefined
        ? yield* sharedPlace(self, input.cwd)
        : undefined;
    return { worktree, copy, shared };
  });

  const start = Effect.fn("Ccd.start")(function* (
    scope: McpInvocationScope,
    self: Shell,
    input: SubSessionBrief,
    /** The owner's click, named by `key`: it needs no turn of `self`, and the same key starts one. */
    byOwner?: { readonly key: string },
  ) {
    const { worktree, copy, shared } = yield* place(self, input);
    const title = input.title ?? input.name;
    const result = yield* orchestrator
      .delegateTask(scope, {
        task: [shared, input.background, input.prompt]
          .filter((part) => part !== undefined)
          .join("\n\n"),
        ...(title === undefined ? {} : { title }),
        isolation: worktree ? "worktree" : "shared",
        mode: "async",
        ...(input.model === undefined ? {} : { target: { model: input.model } }),
        ...(byOwner === undefined ? {} : { clientRequestId: byOwner.key }),
      })
      .pipe(
        // Always given, so delegateTask knows start_session called and names it.
        Effect.provideService(OrchestratorMcpService.DelegatedWorktree, {
          ...(worktree ? { branch: input.branch_name, baseRef: input.source_branch, ...copy } : {}),
          ...(byOwner === undefined ? {} : { byOwner: true }),
        }),
      );
    if (result.childThreadId === null) {
      return yield* invalidRequest("The session did not start here.");
    }
    const chat = yield* threads
      .getThreadShell(result.childThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    return {
      threadId: result.childThreadId,
      status: result.status,
      // Its chat's: the second one of a name has a number.
      title: chat?.title ?? title ?? "",
      worktree,
    };
  });

  return { place, start, elsewhere };
});

/** Starts a chat's sub-session on the owner's word, whether or not the chat has a turn. */
export class SubSessions extends Context.Service<
  SubSessions,
  {
    readonly startForOwner: (input: {
      readonly parent: Shell;
      readonly title: string;
      readonly prompt: string;
      readonly repository: string | null;
      /** Starting again with the same key starts nothing new. */
      readonly key: string;
    }) => Effect.Effect<ThreadId, OrchestratorMcpFailure>;
  }
>()("t3/harness/ccd/startSession/SubSessions") {}

export const layer = Layer.effect(
  SubSessions,
  Effect.gen(function* () {
    const { start } = yield* makeStartSession;
    const threads = yield* ThreadManagementService;
    /**
     * The key to start with: `key`, or the next one after each start the engine refused, since it
     * answers a refused command the same way for ever. An accepted one is answered with its thread.
     */
    const openKey = Effect.fnUntraced(function* (scope: McpInvocationScope, key: string) {
      for (let again = 0; ; again++) {
        const requestKey = again === 0 ? key : `${key} again ${again}`;
        const commandId = OrchestratorMcpService.stableCommandId({
          scope,
          requestKey,
          operation: "delegate-task",
        });
        const refused =
          (yield* threads.hasReceipt(commandId)) && !(yield* threads.hasAcceptedReceipt(commandId));
        if (!refused) return requestKey;
      }
    });
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    return SubSessions.of({
      startForOwner: Effect.fn("SubSessions.startForOwner")(function* (input) {
        const { parent } = input;
        // Not the parent's name: a ticket whose chat changed must not start the same card twice.
        const source = "suggestion";
        const scope: McpInvocationScope = {
          environmentId,
          requestNamespace: source,
          thread: {
            threadId: parent.id,
            providerSessionId: `${source}:${parent.id}`,
            providerInstanceId: parent.providerInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };
        const { threadId } = yield* start(
          scope,
          parent,
          {
            title: input.title,
            prompt: input.prompt,
            ...(input.repository === null ? {} : { cwd: input.repository }),
          },
          { key: yield* openKey(scope, input.key) },
        );
        return threadId;
      }),
    });
  }),
);
