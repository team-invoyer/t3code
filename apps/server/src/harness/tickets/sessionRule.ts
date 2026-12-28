import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueKey, ThreadIssueLink } from "@t3tools/contracts/issue";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  INVOYER_HOST,
  INVOYER_KIND,
  INVOYER_ORIGIN,
  taskCode,
  TODAY_SCOPE,
} from "@t3tools/issue-tracker-invoyer/shared/issueUrl";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/**
 * The Harness session rules: Invoyer task code on every session, Claude only. The Harness server
 * always provides this; there is no setting that removes it. T3's own tests run without it.
 */
export class HarnessSessionRule extends Context.Service<HarnessSessionRule, {}>()(
  "t3/harness/tickets/sessionRule/HarnessSessionRule",
) {}

export const layer = Layer.succeed(HarnessSessionRule, {});

export const HarnessSessionRuleReason = Schema.Literals([
  "ticket_code_required",
  "ticket_code_invalid",
  "provider_not_allowed",
  "owner_only",
]);
export type HarnessSessionRuleReason = typeof HarnessSessionRuleReason.Type;

const MESSAGES: Record<HarnessSessionRuleReason, string> = {
  ticket_code_required: "A Resolver session needs an Invoyer task code.",
  ticket_code_invalid: "That is not an Invoyer task code, such as INVR-595.",
  provider_not_allowed: "Resolver sessions run on Claude only.",
  owner_only: "Only the owner can do that in Resolver.",
};

/** Why the server refused a Harness session. `reason` is the code clients show copy for. */
export class HarnessSessionRuleError extends Schema.TaggedError<HarnessSessionRuleError>()(
  "HarnessSessionRuleError",
  { reason: HarnessSessionRuleReason },
) {
  override get message(): string {
    return MESSAGES[this.reason];
  }
}

const isHarnessSessionRuleError = Schema.is(HarnessSessionRuleError);

/** What a client shows for a failed launch: a Harness refusal anywhere in the cause chain. */
export const launchErrorMessage = (cause: unknown): string => {
  let at = cause;
  for (let depth = 0; depth < 8 && typeof at === "object" && at !== null; depth++) {
    if (isHarnessSessionRuleError(at)) return at.message;
    at = (at as { readonly cause?: unknown }).cause;
  }
  return "Failed to launch thread";
};

export const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A default instance's id is its driver's name; a custom one names its driver in settings. */
export const instanceDriver = (
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): string => settings.providerInstances[instanceId]?.driver ?? instanceId;

/** An Invoyer link carries a session's task code, which only the owner changes. */
export const isInvoyerLink = (link: ThreadIssueKey): boolean => link.tracker === INVOYER_KIND;

/** The thread's Invoyer task code, or null when it has none. */
export const ticketCodeOf = (thread: {
  readonly issues?: ReadonlyArray<ThreadIssueKey> | undefined;
}): string | null => {
  for (const link of thread.issues ?? []) {
    const code = isInvoyerLink(link) ? taskCode(link.key) : null;
    if (code !== null) return code;
  }
  return null;
};

/**
 * The code a new session runs under: the one asked for, else the one its sender runs under.
 * Free sessions are refused; there is no setting that allows them.
 */
export const sessionTicketCode = (input: {
  readonly ticketCode: string | undefined;
  readonly senderCode: string | null;
}): string | HarnessSessionRuleError => {
  if (input.ticketCode === undefined || input.ticketCode.trim() === "") {
    return input.senderCode ?? new HarnessSessionRuleError({ reason: "ticket_code_required" });
  }
  return (
    taskCode(input.ticketCode) ?? new HarnessSessionRuleError({ reason: "ticket_code_invalid" })
  );
};

/** The Invoyer link a new session starts with, so the router and the tracker read its code. */
export const invoyerIssueLink = (input: {
  readonly code: string;
  readonly projectId: ProjectId;
  readonly createdBy: string;
  readonly linkedAt: string;
}): ThreadIssueLink => ({
  tracker: INVOYER_KIND,
  host: INVOYER_HOST,
  // The tracker reads a task by its code in any scope; `today` names no project.
  scope: TODAY_SCOPE,
  key: input.code,
  projectId: input.projectId,
  // Invoyer gives no stable task path, so the link carries the origin (U2 ruling).
  url: `${INVOYER_ORIGIN}/`,
  source: input.createdBy === "agent" ? "agent" : "manual",
  linkedAt: input.linkedAt,
  displayKey: input.code,
  title: input.code,
});

/**
 * A fork or child session runs under its source's code: adds the source's Invoyer link when the
 * new thread has none.
 */
export const inheritTicketLink = <
  T extends { readonly issues?: ReadonlyArray<ThreadIssueLink> | undefined },
>(
  thread: T,
  source: { readonly issues?: ReadonlyArray<ThreadIssueLink> | undefined },
): T => {
  if (ticketCodeOf(thread) !== null) return thread;
  const link = (source.issues ?? []).find(
    (candidate) => ticketCodeOf({ issues: [candidate] }) !== null,
  );
  return link === undefined ? thread : { ...thread, issues: [...(thread.issues ?? []), link] };
};

/** Whether unlinking `key` leaves a root session without any task code. */
export const unlinkDropsTicketCode = (
  thread: {
    readonly issues?: ReadonlyArray<ThreadIssueKey> | undefined;
    readonly lineage: { readonly parentThreadId: unknown };
  },
  key: ThreadIssueKey,
  sameKey: (a: ThreadIssueKey, b: ThreadIssueKey) => boolean,
): boolean => {
  if (thread.lineage.parentThreadId !== null || ticketCodeOf(thread) === null) return false;
  return (
    ticketCodeOf({ issues: (thread.issues ?? []).filter((link) => !sameKey(link, key)) }) === null
  );
};
