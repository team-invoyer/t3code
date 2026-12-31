import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { PreviewToolkit } from "../../mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../mcp/toolkits/previewControls/tools.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { isLiveThread } from "../tests/liveThread.ts";
import { HarnessSessionRule } from "../tickets/sessionRule.ts";

// The tools a chat does not get, by what kind of chat it is. The CLI is told not to offer them,
// and the server refuses them too: whatever reaches it passes no hook of the CLI.

export const T3_MCP_SERVER = "t3-code";

type Kind = Pick<OrchestrationV2AppThread, "id" | "lineage" | "delegatedFrom" | "workflowRun">;

/** A ticket's main session: not a unit, subagent, side chat, fork or workflow step. */
export const isMainSession = (thread: Kind): boolean =>
  !isLiveThread(thread) &&
  thread.lineage.parentThreadId === null &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true &&
  // MCP-launched threads store `delegatedFrom: null` at runtime.
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/** Started by another chat, also on another computer, which reads its report. */
export const isDelegated = (thread: Pick<Kind, "id" | "lineage" | "delegatedFrom">): boolean =>
  isLiveThread(thread) ||
  thread.lineage.relationshipToParent === "subagent" ||
  thread.delegatedFrom != null;

/** What a sub-session gets when it wants to ask the owner, who works in the ticket's chat only. */
export const PARK_IT =
  'A sub-session does not ask the owner. Park it: finish the rest, and list it in your final message under the line "Parked:", one list item for each, with what, why, the options and your recommendation.';
const BY_COMMAND = "Use git and gh for this in Resolver.";
/** Which projects there are and where, says what Resolver lets go live: see `KnownRepositories`. */
const OWNERS_PROJECTS = "Only the owner changes projects in Resolver.";

const ofT3 = (names: ReadonlyArray<string>) =>
  names.map((name) => `mcp__${T3_MCP_SERVER}__${name}`);

const DISALLOWED: ReadonlyMap<string, string> = new Map([
  // A worktree only through start_session, which the units board tracks.
  [
    "t3_worktree_handoff",
    "A chat in Resolver works in the folder it has. Start a session for another one.",
  ],
  // Merging may deploy production: only the owner's Merge click merges.
  ["pull_request_merge", "Only the owner merges in Resolver. Ask the user to press Merge."],
  // These pass no hook: git and gh do the same and are judged.
  ["pull_request_create", BY_COMMAND],
  ["pull_request_update", BY_COMMAND],
  ["ci_rerun", BY_COMMAND],
  ["t3_project_create", OWNERS_PROJECTS],
  ["t3_project_update", OWNERS_PROJECTS],
  ["t3_project_delete", OWNERS_PROJECTS],
  ["t3_project_clone", OWNERS_PROJECTS],
  // Claude starts its command itself, outside the sandbox and in every chat it is saved for.
  ["t3_mcp_server_update", "Only the owner changes MCP servers in Resolver."],
]);
const DISALLOWED_TOOLS = ["EnterWorktree", "ExitWorktree", ...ofT3([...DISALLOWED.keys()])];
/** Owner ruling 2026-12-23: a main session does not test in the app's own browser panel. */
export const MAIN_SESSION_DISALLOWED_TOOLS = ofT3([
  ...Object.keys(PreviewToolkit.tools),
  ...Object.keys(PreviewControlsToolkit.tools),
]);
/** Whatever asks or alerts the owner: only the ticket's chat does (owner, 2026-12-29). */
export const SUB_SESSION_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "AskUserQuestion",
  CCD_TOOL_NAMES.wrapUp,
  CCD_TOOL_NAMES.pushNotification,
  ...ofT3([
    "notify_user",
    "harness_credentials_fill",
    "request_secret",
    "t3_environment_link",
    "t3_thread_handoff",
    "t3_feedback",
  ]),
];
/** Another session would ask in a live step's chat, which nobody reads. */
const LIVE_STEP_DISALLOWED_TOOLS = [
  "mcp__ccd_session__start_session",
  ...ofT3(["delegate_task", "create_threads", "t3_thread_launch", "schedule_task"]),
];

/** The names the CLI is not to offer, as it spells them. */
export const disallowedTools = (chat: {
  readonly mainSession: boolean;
  readonly subSession: boolean;
  readonly liveStep: boolean;
}): ReadonlyArray<string> => [
  ...DISALLOWED_TOOLS,
  ...(chat.mainSession ? MAIN_SESSION_DISALLOWED_TOOLS : []),
  ...(chat.subSession ? SUB_SESSION_DISALLOWED_TOOLS : []),
  ...(chat.liveStep ? LIVE_STEP_DISALLOWED_TOOLS : []),
];

const OWN_PROJECT = "A chat in Resolver starts work in its own project only.";

/** A server knows its tools without the prefix the CLI gives them. */
const bare = (names: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(names.map((name) => name.split("__").at(-1)!));
const OF_MAIN = bare(MAIN_SESSION_DISALLOWED_TOOLS);
const OF_SUB = bare(SUB_SESSION_DISALLOWED_TOOLS);
const OF_LIVE = bare(LIVE_STEP_DISALLOWED_TOOLS);

/** Of the background waits, only one for the owner's step is refused. */
export const waitsForOwner = (name: string, params: unknown): boolean =>
  name === "t3_background_wait" &&
  (params as { readonly needsUserAction?: unknown } | null)?.needsUserAction === true;
interface Placed {
  readonly projectId?: unknown;
  /** A new folder of T3's own, in no project. */
  readonly scratch?: unknown;
  readonly target?: { readonly projectId?: unknown };
  readonly threads?: ReadonlyArray<Placed>;
}
/** Every project that a call names, `null` for the scratch folder. */
const placesOf = ({ projectId, scratch, target, threads = [] }: Placed): ReadonlyArray<unknown> => [
  ...[projectId, target?.projectId].filter((id) => id !== undefined),
  ...(scratch === true ? [null] : []),
  ...threads.flatMap(placesOf),
];

/** Refuses a tool the calling chat does not get in Resolver; `caller` is null for no chat. */
export const refuseTool = Effect.fn("HarnessAccounts.refuseTool")(function* (
  { name, isReadonly }: { readonly name: string; readonly isReadonly: boolean },
  params: unknown,
  caller: ThreadId | null,
) {
  if (Option.isNone(yield* Effect.serviceOption(HarnessSessionRule))) return;
  const refuse = (message: string) =>
    Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));
  const never = DISALLOWED.get(name);
  if (never !== undefined) return yield* refuse(never);
  // The other computer's server moves a chat here with it, on the owner's word there.
  const places =
    isReadonly || name === "t3_thread_import" ? [] : placesOf((params ?? {}) as Placed);
  const asks = OF_SUB.has(name) || waitsForOwner(name, params);
  if (caller === null) return yield* places.length > 0 ? refuse(OWN_PROJECT) : Effect.void;
  if (!(places.length > 0 || asks || OF_MAIN.has(name) || OF_LIVE.has(name))) return;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const chat = Option.isNone(threads)
    ? null
    : yield* threads.value.getThreadShell(caller).pipe(Effect.orElseSucceed(() => null));
  if (chat === null) return yield* refuse("Resolver could not read this chat. Try again.");
  if (places.some((id) => id !== chat.projectId)) return yield* refuse(OWN_PROJECT);
  if (asks && isDelegated(chat)) return yield* refuse(PARK_IT);
  if (OF_MAIN.has(name) && isMainSession(chat))
    return yield* refuse("Test in the background with headless Playwright.");
  if (OF_LIVE.has(name) && isLiveThread(chat))
    return yield* refuse("A live step starts no other session.");
});
