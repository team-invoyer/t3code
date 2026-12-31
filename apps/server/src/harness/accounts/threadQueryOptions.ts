import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { HarnessGate, HarnessGateError } from "../gate/HarnessGate.ts";
import { HarnessSessionRule, sessionCodeOf } from "../tickets/sessionRule.ts";
import { isLiveThread, liveThreadHasChrome } from "../tests/liveThread.ts";
import { AccountRefused, AccountRouter } from "./AccountRouter.ts";
import { withPlanReminder } from "./planReminder.ts";
import {
  harnessQueryOptions,
  type HarnessQueryFields,
  parksForOwner,
  T3_MCP_SERVER,
  withGitData,
} from "./queryOptions.ts";
import type { SessionNeeds } from "./router.ts";
import { HarnessEngine, pushNoticeTopic } from "../units/HarnessEngine.ts";
import { onQueryPlaced } from "../units/Supervisor.ts";

type ThreadFacts = Pick<
  OrchestrationV2AppThread,
  "id" | "issues" | "lineage" | "delegatedFrom" | "workflowRun" | "branch"
>;

/** The thread's own Invoyer task code, from its linked Invoyer issue. */
export const threadTicketCode = (thread: Pick<ThreadFacts, "issues">): string | null =>
  sessionCodeOf(thread);

/** A ticket's main session: not a unit, subagent, side chat, fork or workflow step. */
export const isMainSession = (thread: Omit<ThreadFacts, "issues" | "branch">): boolean =>
  !isLiveThread(thread) &&
  thread.lineage.parentThreadId === null &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true &&
  // MCP-launched threads store `delegatedFrom: null` at runtime.
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/** Started by another chat, also on another computer, which reads its report. */
const isDelegated = (thread: Pick<ThreadFacts, "id" | "lineage" | "delegatedFrom">): boolean =>
  isLiveThread(thread) ||
  thread.lineage.relationshipToParent === "subagent" ||
  thread.delegatedFrom != null;

/** Whether this session's questions stay with its coordinator. T3's own threads always ask. */
export const asksNobody = (thread: Pick<ThreadFacts, "id" | "lineage" | "delegatedFrom">) =>
  Effect.map(
    Effect.serviceOption(HarnessSessionRule),
    (rule) => Option.isSome(rule) && isDelegated(thread),
  );

/** Whether the thread's chat shows its plan: a side chat's or workflow step's panel does not. */
const pinsPlan = (thread: Pick<ThreadFacts, "lineage" | "workflowRun">): boolean =>
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true &&
  thread.workflowRun == null;

/** What the thread's shell says; the router fills in the inherited ticket and unattended runs. */
export const threadNeeds = (thread: ThreadFacts): SessionNeeds => ({
  ticketCode: threadTicketCode(thread),
  chrome: isMainSession(thread) || liveThreadHasChrome(thread),
});

/** The threads whose ticket a unit or fork without its own runs under, nearest first. */
const threadParents = (thread: ThreadFacts): ReadonlyArray<string | null> => [
  thread.lineage.parentThreadId,
  thread.delegatedFrom?.threadId ?? null,
];

/** The owner's own message makes an unattended thread attended: it gets Chrome again. */
export const harnessOwnerMessage = Effect.fn("HarnessAccounts.ownerMessage")(function* (
  threadId: string,
  message: { readonly createdBy: string; readonly creationSource: string },
) {
  if (message.createdBy !== "user") return;
  const router = yield* Effect.serviceOption(AccountRouter);
  if (Option.isSome(router)) yield* router.value.markAttended(threadId);
  // The owner's turn in the thread answers its PushNotification, as it answers other waits.
  const engine = yield* Effect.serviceOption(HarnessEngine);
  if (
    Option.isSome(engine) &&
    (message.creationSource === "web" || message.creationSource === "mobile")
  ) {
    yield* engine.value.withdrawOwnerNotice(pushNoticeTopic(threadId));
  }
});

/** Unreadable, it counts as none: a project with one repository must start all the same. */
export const ticketFolderOf = Effect.fn("HarnessAccounts.ticketFolderOf")(function* (
  threadId: string,
) {
  const engine = yield* Effect.serviceOption(HarnessEngine);
  if (Option.isNone(engine)) return null;
  return yield* engine.value
    .ticketFolder(threadId)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Resolver: a chat's ticket folder could not be read", { error }).pipe(
          Effect.as(null),
        ),
      ),
    );
});

/** The same for the main repositories a chat works among, in the project's own folder. */
const mainRepositoriesOf = Effect.fn("HarnessAccounts.mainRepositoriesOf")(function* (
  threadId: string,
) {
  const engine = yield* Effect.serviceOption(HarnessEngine);
  if (Option.isNone(engine)) return [];
  return yield* engine.value
    .mainRepositories(threadId)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Resolver: a project's repositories could not be read", { error }).pipe(
          Effect.as([]),
        ),
      ),
    );
});

/** What a live step's chat may put live, for the owner's own hooks; the gate knows it. */
const liveFileOf = Effect.fn("HarnessAccounts.liveFileOf")(function* (threadId: string) {
  const gate = yield* Effect.serviceOption(HarnessGate);
  return Option.isNone(gate) ? null : yield* gate.value.liveFile(threadId);
});

/**
 * Places the thread on an account and applies the Harness launch rules; T3 alone when Harness
 * is off. In Harness mode a missing router refuses the session instead of running it unplaced.
 */
export const harnessThreadQueryOptions = Effect.fn("HarnessAccounts.threadQueryOptions")(function* <
  O extends Parameters<typeof harnessQueryOptions>[0],
>(base: O, thread: ThreadFacts, hostEnvironment: Record<string, string | undefined>) {
  const router = yield* Effect.serviceOption(AccountRouter);
  if (Option.isNone(router)) {
    if (Option.isNone(yield* Effect.serviceOption(HarnessSessionRule))) return base;
    return yield* new AccountRefused({ detail: "the Resolver account router is not running" });
  }
  const placement = yield* router.value.placeThread({
    threadId: thread.id,
    needs: threadNeeds(thread),
    parents: threadParents(thread),
  });
  yield* onQueryPlaced({ threadId: thread.id, accountId: placement.accountId });
  const onMain = placement.login === null && placement.token === null;
  // Main and every login, by account id: with Main alone there is no other Chrome to mix up.
  const signedInAs = onMain && placement.needs.chrome ? yield* router.value.signedInAs() : {};
  const mainEmail =
    Object.keys(signedInAs).length > 1 ? (signedInAs[placement.accountId] ?? null) : null;
  const options = yield* harnessQueryOptions(base, {
    token: placement.token,
    mainSession: isMainSession(thread),
    subSession: isDelegated(thread),
    chrome: placement.needs.chrome,
    shell: router.value.agentShell,
    hostEnvironment,
    login: placement.login,
    mainEmail,
    ticketFolder: yield* ticketFolderOf(thread.id),
    mainRepositories: yield* mainRepositoriesOf(thread.id),
    branch: thread.branch,
    liveStep: isLiveThread(thread) ? { file: yield* liveFileOf(thread.id) } : null,
  });
  if (isDelegated(thread)) {
    const before = options.hooks?.PreToolUse ?? [];
    options.hooks = { ...options.hooks, PreToolUse: [...before, parksForOwner] };
  }
  return pinsPlan(thread) ? withPlanReminder(options) : options;
});

/** The tool a ticket's chat takes a repository in with, as the CLI names it. */
export const ADD_REPOSITORY_TOOL = `mcp__${T3_MCP_SERVER}__add_repository`;

/**
 * What a running chat's settings become once it has taken a repository in: they were made when it
 * had no copy of it. `null` when there is nothing to give, or when its settings say something of
 * the sandbox themselves, which this would replace.
 */
export const harnessTakenIn = Effect.fn("HarnessAccounts.takenIn")(function* (
  threadId: string,
  options: Pick<HarnessQueryFields, "sandbox" | "settings">,
) {
  const { settings } = options;
  if (typeof settings === "string" || settings?.sandbox !== undefined) return null;
  const folder = yield* ticketFolderOf(threadId);
  if (folder === null || folder.gitData.length === 0) return null;
  // The SDK sends the option as this very setting; the two types differ in `undefined` only.
  return { sandbox: withGitData(options.sandbox, folder.gitData) as Settings["sandbox"] & {} };
});

/** Whether a thread's live session may take another turn on the account it was started on. */
export const harnessSessionHolds = Effect.fn("HarnessAccounts.sessionHolds")(function* (
  threadId: string,
) {
  const router = yield* Effect.serviceOption(AccountRouter);
  return Option.isNone(router) || (yield* router.value.mayGoOn(threadId));
});

/** The gate; in Harness mode a session without it is refused instead of running ungated. */
export const harnessGateOrRefuse = Effect.fn("HarnessAccounts.gateOrRefuse")(function* () {
  const gate = yield* Effect.serviceOption(HarnessGate);
  if (Option.isNone(gate) && Option.isSome(yield* Effect.serviceOption(HarnessSessionRule))) {
    return yield* new HarnessGateError({
      detail: "The Resolver gate is not running, so this session may not start.",
    });
  }
  return gate;
});
