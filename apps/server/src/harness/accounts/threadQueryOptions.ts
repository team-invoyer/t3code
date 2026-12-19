import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AccountRouter } from "./AccountRouter.ts";
import { harnessQueryOptions } from "./queryOptions.ts";
import type { SessionNeeds } from "./router.ts";
import { onQueryPlaced } from "../units/Supervisor.ts";

type ThreadFacts = Pick<
  OrchestrationV2AppThread,
  "id" | "issues" | "lineage" | "delegatedFrom" | "workflowRun"
>;

/** The thread's Invoyer task code, from its linked Invoyer issue. */
export const threadTicketCode = (thread: Pick<ThreadFacts, "issues">): string | null =>
  thread.issues
    ?.find((issue) => issue.tracker === "invoyer")
    ?.key.trim()
    .toUpperCase() ?? null;

/** A ticket's main session: not a unit, subagent, side chat, fork or workflow step. */
export const isMainSession = (thread: Omit<ThreadFacts, "id" | "issues">): boolean =>
  thread.lineage.parentThreadId === null &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true &&
  // MCP-launched threads store `delegatedFrom: null` at runtime.
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

export const threadNeeds = (thread: ThreadFacts): SessionNeeds => ({
  ticketCode: threadTicketCode(thread),
  chrome: isMainSession(thread),
});

/** Places the thread on an account and applies the Harness launch rules; T3 alone when no router runs. */
export const harnessThreadQueryOptions = Effect.fn("HarnessAccounts.threadQueryOptions")(function* <
  O extends Parameters<typeof harnessQueryOptions>[0],
>(base: O, thread: ThreadFacts, hostEnvironment: Record<string, string | undefined>) {
  const router = yield* Effect.serviceOption(AccountRouter);
  if (Option.isNone(router)) return base;
  const needs = threadNeeds(thread);
  const placement = yield* router.value.placeThread({ threadId: thread.id, needs });
  yield* onQueryPlaced({ threadId: thread.id, accountId: placement.accountId });
  return yield* harnessQueryOptions(base, {
    token: placement.token,
    mainSession: needs.chrome,
    shell: router.value.agentShell,
    hostEnvironment,
  });
});
