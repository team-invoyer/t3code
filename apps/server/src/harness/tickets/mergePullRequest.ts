import { ThreadId } from "@t3tools/contracts";
import { mergeStage, TicketError, type TicketMergeResult } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { visibleThreadPullRequests } from "../../sourceControl/threadPullRequests.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "./ownerConfirmation.ts";
import { ticketCodeOf } from "./sessionRule.ts";
import { TicketService } from "./TicketService.ts";

const refuse = (detail: string, reason: TicketError["reason"] = "rejected") =>
  new TicketError({ operation: "mergePullRequest", reason, detail });

/** One merge at a time: a second click, from another window too, finds the pull request merged. */
const merges = Semaphore.makeUnsafe(1);

/**
 * The owner's Merge click: a plain merge of the session's open PR, from stage 8 to 10, and the
 * owner's approval of it (owner, 2026-12-22). On success the coordinator gets a server note, never
 * stamped as the owner's turn, so it walks the stages and goes on with shipping. No agent tool
 * reaches this; only the owner RPC mints a confirmation.
 */
export const mergeTicketPullRequest = Effect.fn("HarnessTickets.mergePullRequest")(function* (
  confirmation: OwnerConfirmation,
  input: { readonly code: string; readonly threadId: string },
) {
  if (!isOwnerConfirmation(confirmation)) {
    return yield* refuse(
      "Only the owner's paired device can merge.",
      "owner-confirmation-required",
    );
  }
  const threads = yield* ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(ThreadId.make(input.threadId))
    .pipe(Effect.mapError((error) => refuse(error.message, "unexpected")));
  if (shell === null || ticketCodeOf(shell) !== input.code) {
    return yield* refuse(`This session is not on ${input.code}.`, "not-found");
  }
  const ticket = yield* (yield* TicketService).get(input.code);
  if (!mergeStage(ticket.stage)) {
    return yield* refuse(
      `${input.code} is at stage ${ticket.stage}. A pull request is merged from 8 In testing to 10 Ready for shipping.`,
    );
  }
  const link = visibleThreadPullRequests(shell.pullRequests ?? []).at(-1);
  if (link === undefined) return yield* refuse("This session has no pull request.", "not-found");

  const pullRequests = yield* PullRequestService;
  const ref = {
    projectId: shell.projectId,
    host: link.host,
    repository: link.repository,
    number: link.number,
  };
  const failed = (error: { readonly message: string }) => refuse(error.message);
  const summary = yield* pullRequests
    .summary(ref, { bypassCache: true })
    .pipe(Effect.mapError(failed));
  if (summary.state !== "open") {
    return yield* refuse(`PR #${link.number} is ${summary.state}, not open.`);
  }
  yield* pullRequests
    .runAction({
      ...ref,
      action: "merge",
      mergeMethod: "merge",
      ...(summary.headSha === undefined ? {} : { expectedHeadSha: summary.headSha }),
    })
    .pipe(Effect.mapError(failed));
  yield* (yield* PullRequestSyncReactor).requestSync({
    host: link.host,
    repository: link.repository,
    number: link.number,
  });

  const sha = yield* pullRequests.detail(ref).pipe(
    Effect.map((detail) => detail.mergeCommitSha ?? summary.headSha ?? null),
    Effect.orElseSucceed(() => summary.headSha ?? null),
  );
  const engine = yield* HarnessEngine;
  const coordinator = (yield* engine
    .ticketCoordinators()
    .pipe(Effect.orElseSucceed(() => []))).find((entry) => entry.code === input.code);
  yield* engine
    .sendMessage({
      threadId: coordinator?.threadId ?? input.threadId,
      text: `The owner merged PR #${link.number}${sha === null ? "" : ` (${sha})`} with the Merge button. That is the owner's approval of this pull request, so don't ask for it again. Walk the ticket through 9 Accepted, 10 Ready for shipping and 11 Shipped as each one applies, and go on with shipping.`,
      kind: "ownerMerged",
    })
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Merged, but the coordinator note did not send", {
          code: input.code,
          detail: error.message,
        }),
      ),
    );
  return { number: link.number, sha } satisfies TicketMergeResult;
}, merges.withPermits(1));
