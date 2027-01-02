import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type HarnessTestRecord, HarnessTestsError } from "@t3tools/contracts/harnessTests";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { BaseChanges } from "../tickets/BaseChanges.ts";
import { saidNoHole } from "./testQuestions.ts";

export const OPEN = "A serious finding is open.";
const NOT_FINISHED = "The security review is not finished.";
const OF_ANOTHER = "The security review looked at another commit than the tested one.";
const ANOTHER_BASE =
  "The security review compared it with something else than what it goes into now.";

/** The same in a few words, for the buttons it takes away. */
export const holdInShort = (
  hold: string,
  { security }: Pick<HarnessTestRecord, "security">,
): string => {
  if (hold === OF_ANOTHER) return "Security review of another commit";
  if (hold !== OPEN) return "Security review not finished";
  const count = Math.max(security?.open.length ?? 0, 1);
  return `${count} serious finding${count === 1 ? "" : "s"} open`;
};

const unexpected = Effect.mapError(
  (error: { readonly message: string }) =>
    new HarnessTestsError({ reason: "unexpected", detail: error.message }),
);

/**
 * Why the security review keeps this content from going live; null when nothing is open. The gate's
 * own mark of exactly this content says it, and the owner themself that a finding which was put
 * aside is none.
 */
export const contentHold = Effect.fn("HarnessTests.contentHold")(function* (
  ticket: string,
  content: Parameters<BaseChanges["Service"]["review"]>[0],
  /** Whether what it goes into is still what `seen` was, once that was read for the merge. */
  isSameSince?: (seen: string) => Effect.Effect<boolean>,
) {
  const mark = yield* (yield* BaseChanges)
    .review(content)
    .pipe(Effect.catch((error) => Effect.succeed(error.message)));
  if (typeof mark === "string") return mark;
  if (mark === null || mark.state === "notRun") return NOT_FINISHED;
  if (mark.state === "open") return OPEN;
  if (isSameSince !== undefined && !(yield* isSameSince(mark.base))) return ANOTHER_BASE;
  return (yield* saidNoHole(ticket, mark).pipe(unexpected)) ? null : OPEN;
});

/** The same for a test. An agent writes its record, so that alone never lets it through. */
export const securityHold = Effect.fn("HarnessTests.securityHold")(function* (
  ticket: string,
  /** The chat that asked. */
  threadId: string,
  {
    security,
    tree,
    commit,
    pullRequest,
  }: Pick<HarnessTestRecord, "security" | "tree" | "commit" | "pullRequest">,
) {
  if (security?.state === "open") return OPEN;
  if (security?.state !== "clear" || tree === null || commit === null) return NOT_FINISHED;
  if (security.commit !== undefined && security.commit !== commit) return OF_ANOTHER;
  const chat = ThreadId.make(threadId);
  const shell = yield* (yield* ThreadManagementService).getThreadShell(chat).pipe(unexpected);
  if (shell === null) return NOT_FINISHED;
  const link = pullRequest === null ? undefined : ownPullRequest(shell.pullRequests ?? []);
  const repository = link === undefined ? null : { host: link.host, repository: link.repository };
  return yield* contentHold(ticket, {
    threadId: chat,
    projectId: shell.projectId,
    repository,
    tree,
    commit,
  });
});
