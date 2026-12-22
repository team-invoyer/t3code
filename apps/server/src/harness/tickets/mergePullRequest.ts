import { ThreadId } from "@t3tools/contracts";
import {
  mergeStage,
  ownPullRequest,
  TicketError,
  type TicketMergeResult,
  type TicketPullRequestHead,
} from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { type PullRequestError, PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "./ownerConfirmation.ts";
import { ticketCodeOf } from "./sessionRule.ts";
import { TicketService } from "./TicketService.ts";

const refuse = (detail: string, reason: TicketError["reason"] = "rejected") =>
  new TicketError({ operation: "mergePullRequest", reason, detail });

const changed = (number: number) =>
  refuse(`Pull request ${number} changed since you opened this. Look at it again.`);

/** What the host answered, as a sentence and without the name of our operation. */
const answerOf = (error: PullRequestError) =>
  (error._tag === "PullRequestOperationError" ? error.detail : error.message).replace(
    /[^.!?]$/u,
    "$&.",
  );

const READ_LIMIT = "20 seconds";
const MERGE_LIMIT = "1 minute";

/** The pull requests being merged now, from any window: a second click is told so. */
const merging = new Set<string>();

interface Shown {
  readonly code: string;
  readonly threadId: string;
  readonly number: number;
}

/** The chat's own pull request, when it still is the one the chat showed. */
const linkedPullRequest = Effect.fn("HarnessTickets.linkedPullRequest")(function* (input: Shown) {
  const threads = yield* ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(ThreadId.make(input.threadId))
    .pipe(Effect.mapError((error) => refuse(error.message, "unexpected")));
  if (shell === null || ticketCodeOf(shell) !== input.code) {
    return yield* refuse(`This session is not on ${input.code}.`, "not-found");
  }
  const link = ownPullRequest(shell.pullRequests ?? []);
  if (link === undefined) return yield* refuse("This session has no pull request.", "not-found");
  if (link.number !== input.number) return yield* changed(input.number);
  const { host, repository, number } = link;
  return { projectId: shell.projectId, host, repository, number };
});
type Ref = Effect.Success<ReturnType<typeof linkedPullRequest>>;

const fromHost = <A>(ref: Ref, read: Effect.Effect<A, PullRequestError>) =>
  read.pipe(
    Effect.mapError((error) => refuse(answerOf(error))),
    Effect.timeoutOrElse({
      duration: READ_LIMIT,
      orElse: () => Effect.fail(refuse(`${ref.host} did not answer in time.`, "unreachable")),
    }),
  );

/**
 * As its host has it now. GitHub's `summary` names no commit; `detail` does, and keeps its last
 * answer for a minute.
 */
const readNow = Effect.fn("HarnessTickets.readPullRequest")(function* (ref: Ref) {
  const pullRequests = yield* PullRequestService;
  return yield* fromHost(
    ref,
    pullRequests
      .invalidate({ reference: ref })
      .pipe(Effect.andThen(pullRequests.detail({ ...ref, allowStale: false }))),
  );
});

/**
 * What a merge has to name for a pull request that its host stacks: GitHub's plain merge takes
 * none. Merging a layer lands every open one below it, which nobody asked the owner about.
 */
const readStack = Effect.fn("HarnessTickets.readStack")(function* (ref: Ref, headSha: string) {
  const pullRequests = yield* PullRequestService;
  const stack = yield* fromHost(
    ref,
    pullRequests.stack(ref, { includeDetails: false, bypassCache: true }),
  );
  const at = stack?.layers.findIndex(({ number }) => number === ref.number) ?? -1;
  if (stack === null || at < 0) return {};
  const below = stack.layers.slice(0, at).findLast(({ state }) => state !== "merged");
  if (below !== undefined) {
    return yield* refuse(
      `Pull request ${ref.number} stands on pull request ${below.number}, which is not merged yet. Merge that one first.`,
    );
  }
  return (yield* pullRequests.mergeLandsStack(ref))
    ? {}
    : { stackNumber: stack.number, expectedStackHeads: [{ number: ref.number, headSha }] };
});

/** The open pull request's commit, and how its merge names its stack. */
const readOpen = Effect.fn("HarnessTickets.readOpen")(function* (ref: Ref) {
  const { state, headSha } = yield* readNow(ref);
  if (state !== "open") return yield* refuse(`PR #${ref.number} is ${state}, not open.`);
  if (headSha === undefined) {
    return yield* refuse(
      `${ref.host} did not say which commit pull request ${ref.number} stands at. Merge it there.`,
    );
  }
  return { headSha, stack: yield* readStack(ref, headSha) };
});

/** The commit the owner's Merge would take, for the dialog that asks them. */
export const pullRequestHead = (input: Shown) =>
  linkedPullRequest(input).pipe(
    Effect.flatMap(readOpen),
    Effect.map(({ headSha }): TicketPullRequestHead => ({ headSha })),
  );

/** The chat whose pull request it is; once that one is gone, the ticket's newest coordinator. */
const chatToTell = Effect.fn("HarnessTickets.chatToTell")(function* (
  code: string,
  threadId: string,
) {
  const open = yield* (yield* ThreadManagementService).getThreadShell(ThreadId.make(threadId)).pipe(
    Effect.map((shell) => shell !== null && shell.archivedAt === null && shell.deletedAt == null),
    Effect.orElseSucceed(() => true),
  );
  if (open) return threadId;
  const coordinators = yield* (yield* HarnessEngine)
    .ticketCoordinators()
    .pipe(Effect.orElseSucceed(() => []));
  return coordinators.find((entry) => entry.code === code)?.threadId ?? threadId;
});

const mergeOnce = Effect.fn("HarnessTickets.mergeOnce")(function* (
  { code, threadId, headSha }: Shown & TicketPullRequestHead,
  ref: Ref,
) {
  const open = yield* readOpen(ref);
  if (open.headSha !== headSha) return yield* changed(ref.number);
  const { host, repository, number } = ref;
  const pullRequests = yield* PullRequestService;
  const outcome = yield* pullRequests
    .runAction({
      ...ref,
      ...open.stack,
      action: "merge",
      mergeMethod: "merge",
      expectedHeadSha: headSha,
    })
    .pipe(Effect.timeoutOption(MERGE_LIMIT), Effect.result);
  yield* (yield* PullRequestSyncReactor).requestSync({ host, repository, number });
  if (Result.isFailure(outcome) || Option.isNone(outcome.success)) {
    // The merge can have gone through without its answer: only the pull request itself tells.
    const reason = Result.isFailure(outcome)
      ? answerOf(outcome.failure)
      : `${host} did not answer in time.`;
    const now = yield* Effect.option(readNow(ref));
    if (Option.isNone(now)) {
      return yield* refuse(
        `${reason} It isn't known whether pull request ${number} was merged: look at it on ${host}.`,
      );
    }
    if (now.value.state !== "merged") {
      return yield* now.value.headSha === headSha
        ? refuse(`${reason} Pull request ${number} is still ${now.value.state}.`)
        : changed(number);
    }
  }

  const sha = yield* pullRequests.detail(ref).pipe(
    Effect.map((detail) => detail.mergeCommitSha ?? headSha),
    Effect.timeout(READ_LIMIT),
    Effect.orElseSucceed(() => headSha),
  );
  const engine = yield* HarnessEngine;
  const told = yield* engine
    .sendMessage({
      threadId: yield* chatToTell(code, threadId),
      text: `The owner merged PR #${number} (${sha}) with the Merge button. That is the owner's approval of this pull request, so don't ask for it again. Walk the ticket through 9 Accepted, 10 Ready for shipping and 11 Shipped as each one applies, and go on with shipping.`,
      kind: "ownerMerged",
    })
    .pipe(
      Effect.retry({ times: 1 }),
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Merged, but the note to its chat did not send", {
          code,
          detail: error.message,
        }).pipe(Effect.as(false)),
      ),
    );
  return { number, sha, told } satisfies TicketMergeResult;
});

/**
 * The owner's Merge click: a plain merge of the pull request and the commit its dialog showed, from
 * stage 8 to 10, and the owner's approval of it (owner, 2026-12-22). On success its chat gets a
 * server note, never stamped as the owner's turn, so it walks the stages and goes on with shipping.
 * No agent tool reaches this; only the owner RPC mints a confirmation.
 */
export const mergeTicketPullRequest = Effect.fn("HarnessTickets.mergePullRequest")(function* (
  confirmation: OwnerConfirmation,
  input: Shown & TicketPullRequestHead,
) {
  if (!isOwnerConfirmation(confirmation)) {
    return yield* refuse(
      "Only the owner's paired device can merge.",
      "owner-confirmation-required",
    );
  }
  const ticket = yield* (yield* TicketService).get(input.code);
  if (!mergeStage(ticket.stage)) {
    return yield* refuse(
      `${input.code} is at stage ${ticket.stage}. A pull request is merged from 8 In testing to 10 Ready for shipping.`,
    );
  }
  const ref = yield* linkedPullRequest(input);
  const key = `${ref.host}/${ref.repository}#${ref.number}`.toLowerCase();
  if (merging.has(key)) {
    return yield* refuse(`Pull request ${ref.number} is being merged already.`);
  }
  merging.add(key);
  // A window that closes now must not cost the chat its note.
  return yield* mergeOnce(input, ref).pipe(
    Effect.ensuring(Effect.sync(() => void merging.delete(key))),
    Effect.uninterruptible,
  );
});
