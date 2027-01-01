import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  mergeStage,
  ownPullRequest,
  TicketError,
  type TicketMergeResult,
  type TicketPullRequestHead,
} from "@t3tools/contracts/tickets";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { type PullRequestError, PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { leftTo, type LivePart } from "../tests/liveWay.ts";
import { LiveSteps } from "../tests/LiveSteps.ts";
import { contentHold } from "../tests/securityHold.ts";
import { named } from "../tests/spelledOut.ts";
import {
  answeredTestQuestions,
  ownersWord,
  wasAskedAbout,
  wasSecond,
} from "../tests/testQuestions.ts";
import { TestStore } from "../tests/TestStore.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { BaseChanges } from "./BaseChanges.ts";
import { chatToTell } from "./chatToTell.ts";
import { MergesTicket } from "./mergesTicket.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "./ownerConfirmation.ts";
import { type BaseHold, baseHold, knownPullRequests } from "./pullRequestBase.ts";
import { ticketCodeOf } from "./sessionRule.ts";
import { TicketService } from "./TicketService.ts";

const isProviderError = Schema.is(PullRequestProviderError);

const refuse = (detail: string, reason: TicketError["reason"] = "rejected") =>
  new TicketError({ operation: "mergePullRequest", reason, detail });
/** The same click changes nothing here: the ticket's chat has to act first. */
const refuseUntil = (ends: NonNullable<TicketError["ends"]>, detail: string) =>
  new TicketError({ operation: "mergePullRequest", reason: "rejected", detail, ends });

const changed = (number: number) =>
  refuseUntil("commit", `Pull request ${number} changed since you opened this. Look at it again.`);

/** What the host answered, as a sentence and without the name of our operation. */
const answerOf = (error: PullRequestError) =>
  (error._tag === "PullRequestOperationError" ? error.detail : error.message).replace(
    /[^.!?]$/u,
    "$&.",
  );

const READ_LIMIT = "20 seconds";
const MERGE_LIMIT = "1 minute";
/** Fetching a base that nobody fetched for a while takes longer than a read. */
const COMPARE_LIMIT = "1 minute";
const RETARGETED_AFTER = "15 seconds";

/** The pull requests being merged now, from any window: a second click is told so. */
const merging = new Set<string>();

interface Shown {
  readonly code: string;
  readonly threadId: string;
  readonly number: number;
}

/** What the owner's OK was given for, when they answered a question about a test. */
interface Tested {
  /** Its content's tree. */
  readonly tree: string;
  /** It was the second question, the one a risky change takes. */
  readonly secondOk: boolean;
  /** Commands on the live system belong to it: they run only with the second OK. */
  readonly commands: boolean;
  /** What another computer does of the live step in place of the chat. */
  readonly there: LivePart | null;
  /**
   * Asked right before the merge, which then fails with that sentence: `TAKEN_BACK` when the owner
   * said no to it meanwhile. Null: go on.
   */
  readonly stops: Effect.Effect<string | null>;
}
export const TAKEN_BACK = "You took it back. Nothing was merged.";

export const mergedNoteBegins = (number: number) => `The owner merged PR #${number} `;
/** The note about one merge is said once in a chat, whoever says it. */
export const mergedOnce = (threadId: string, number: number, commit: string) =>
  `${threadId}:${number}:${commit}`;

/** What the chat hears once its pull request is merged. The owner reads it there too. */
export const mergedNote = ({
  number,
  sha,
  tested,
  before = false,
}: {
  readonly number: number;
  readonly sha: string | null;
  /** Undefined for the Merge button. */
  readonly tested: Pick<Tested, "commands" | "there"> | undefined;
  /** Not by this answer: somebody merged it on its host. */
  readonly before?: boolean;
}) => {
  const { commands = false, there = null } = tested ?? {};
  const left = there === null ? "" : ` ${leftTo(there)}`;
  const next =
    there?.part === "all"
      ? `.${left}`
      : `, then ${commands ? "run the commands the owner allowed, then " : ""}check the live version.${left}`;
  const commit = sha === null ? "" : `(${sha.slice(0, 7)}) `;
  const merged = before
    ? `PR #${number} ${commit}was merged already when the owner answered about the test. Their answer approves it`
    : `${mergedNoteBegins(number)}${commit}with ${tested === undefined ? "the Merge button" : "their answer about the test"}. That is the owner's approval of this pull request`;
  const stages = commands
    ? "9 Accepted and 10 Ready for shipping as each one applies, and go on with shipping. 11 Shipped comes only after the last of its commands ran."
    : "9 Accepted, 10 Ready for shipping and 11 Shipped as each one applies, and go on with shipping.";
  return `${merged}, so don't ask for it again. Walk the ticket through ${stages} The merge can put it live: register it as deployed now, with the note “PR #${number}”${next}`;
};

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
  if (link === undefined) {
    return yield* new TicketError({
      operation: "mergePullRequest",
      reason: "not-found",
      detail: "This session has no pull request.",
      ends: "other",
    });
  }
  if (link.number !== input.number) return yield* changed(input.number);
  const { host, repository, number } = link;
  return { projectId: shell.projectId, host, repository, number };
});
type Ref = Effect.Success<ReturnType<typeof linkedPullRequest>>;

/** Which repository a pull request is in: two can have the same number, and the same commit. */
export type PullRequestPlace = Pick<TicketPullRequestHead, "host" | "repository">;
/** Where the chat's own pull request is; null when it has another one, or none. */
export const pullRequestPlace = (input: Shown) =>
  linkedPullRequest(input).pipe(
    Effect.map(({ host, repository }): PullRequestPlace => ({ host, repository })),
    Effect.catch((error) =>
      error.reason === "unexpected"
        ? Effect.fail(
            refuse(
              "The pull request could not be read. Nothing was done. Try again.",
              "unexpected",
            ),
          )
        : Effect.succeed(null),
    ),
  );

/** It says no, or nobody here may ask it: that does not pass by itself, as a lost connection does. */
const saidNo = (error: PullRequestError) =>
  error._tag !== "PullRequestOperationError" ||
  error.reason === "not-found" ||
  (isProviderError(error.cause) && error.cause.reason === "forbidden");

const fromHost = <A>(ref: Ref, read: Effect.Effect<A, PullRequestError>) =>
  read.pipe(
    Effect.mapError((error) => refuse(answerOf(error), saidNo(error) ? "rejected" : "unreachable")),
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

/** The same sentence as the chat's next step has for it. */
const held = ({ reason, on }: BaseHold) =>
  refuse(
    reason === "buildsOn"
      ? `It builds on pull request ${on}, which must be merged first.`
      : "Its base is a branch that is already merged.",
  );

/** The open pull request's commit, and what else its merge has to name or ends up moving. */
const readOpen = Effect.fn("HarnessTickets.readOpen")(function* (ref: Ref) {
  const { number, host } = ref;
  const { state, headSha, headBranch, baseBranch, checks } = yield* readNow(ref);
  if (state !== "open") {
    return yield* refuseUntil("other", `PR #${number} is ${state}, not open.`);
  }
  if (headSha === undefined) {
    return yield* refuse(
      `${host} did not say which commit pull request ${number} stands at. Merge it there.`,
    );
  }
  const checked = rollupCheckStatuses(checks.map(({ status }) => status));
  if (checked === "failing") return yield* refuseUntil("checks", "Its checks failed.");
  if (checked === "pending") {
    return yield* new TicketError({
      operation: "mergePullRequest",
      reason: "rejected",
      detail: "Its checks still run. Merge it once they are green.",
      checksRun: true,
    });
  }
  const pullRequests = yield* PullRequestService;
  const stack = yield* fromHost(
    ref,
    pullRequests.stack(ref, { includeDetails: false, bypassCache: true }),
  );
  const { threads } = yield* (yield* ThreadManagementService)
    .getShellSnapshot({ location: "active" })
    .pipe(Effect.mapError((error) => refuse(error.message, "unexpected")));
  const others = knownPullRequests(threads.flatMap((shell) => shell.pullRequests ?? []));
  const layers = stack?.layers ?? [];
  const hold = baseHold({ number, baseBranch }, layers, [...others(ref), ...layers]);
  if (hold !== null) return yield* held(hold);
  const at = layers.findIndex((layer) => layer.number === number);
  const now = { headSha, headBranch, baseBranch };
  if (stack === null || at < 0) return { ...now, layer: {}, above: [] };
  return {
    ...now,
    // GitHub's plain merge takes no pull request of a stack.
    layer: (yield* pullRequests.mergeLandsStack(ref))
      ? {}
      : { stackNumber: stack.number, expectedStackHeads: [{ number, headSha }] },
    above: layers.slice(at + 1).map((layer) => layer.number),
  };
});

/** What the owner's Merge would do, for the dialog that asks them. */
export const pullRequestHead = (input: Shown) =>
  linkedPullRequest(input).pipe(
    Effect.flatMap((ref) =>
      Effect.map(readOpen(ref), ({ headSha, baseBranch }): TicketPullRequestHead => ({
        host: ref.host,
        repository: ref.repository,
        baseBranch,
        headSha,
      })),
    ),
  );

/** How it stands on its host now. */
export const pullRequestNow = (input: Shown) =>
  linkedPullRequest(input).pipe(Effect.flatMap(readNow));

interface MergeResult extends TicketMergeResult {
  /** It was merged already: by an answer whose reply got lost, or on its host. */
  readonly before?: true;
}

/** What the owner approved: it goes from this repository's `headSha` into its `baseBranch`. */
interface MergeInput extends Shown, Pick<TicketPullRequestHead, "baseBranch" | "headSha"> {
  /** Null when the chat had no such pull request as the owner answered: then it has none now. */
  readonly in: PullRequestPlace | null;
  readonly tested?: Tested;
}

const secondOkFor = (risks: ReadonlyArray<string>, secondOk: boolean) =>
  secondOk || risks.length === 0
    ? Effect.void
    : Effect.fail(
        refuse(`It is risky, so it takes a second OK: ${risks.join("; ")}.`, "needs-go-live"),
      );

/** The base can have moved since the test: with the same files in it nobody tested the result. */
const stillAsTested = Effect.fn("HarnessTickets.stillAsTested")(function* (
  input: MergeInput,
  ref: Ref,
  open: Effect.Success<ReturnType<typeof readOpen>>,
) {
  const { threadId, headSha, tested, number } = input;
  const { baseBranch } = open;
  if (input.baseBranch !== baseBranch) {
    return yield* tested === undefined
      ? refuse("The pull request goes to another branch now. Look again.")
      : refuseUntil(
          "other",
          `Pull request ${number} goes into ${baseBranch} now, not into ${named(input.baseBranch)}.`,
        );
  }
  const { tree, onBoth, risks, isSameSince } = yield* (yield* BaseChanges)
    .compare({
      threadId: ThreadId.make(threadId),
      projectId: ref.projectId,
      host: ref.host,
      repository: ref.repository,
      baseBranch,
      headBranch: open.headBranch,
      headSha,
    })
    .pipe(
      Effect.tapError((error) => Effect.logWarning("A pull request's base is unread", { error })),
      Effect.mapError((error) =>
        refuse(
          error._tag === "SameRemoteError"
            ? error.message
            : `What changed on ${baseBranch} could not be read. Nothing was merged.`,
          "unreachable",
        ),
      ),
      Effect.timeoutOrElse({
        duration: COMPARE_LIMIT,
        orElse: () =>
          Effect.fail(
            refuse(
              `${ref.host} did not say in time what changed on ${baseBranch}. Nothing was merged.`,
              "unreachable",
            ),
          ),
      }),
    );
  if (tested !== undefined && tree !== tested.tree) return yield* changed(number);
  if (onBoth.length > 0) {
    return yield* refuse(
      `${baseBranch} changed the same files. It is tested again first.`,
      "base-changed",
    );
  }
  if (tested !== undefined) yield* secondOkFor(risks, tested.secondOk);
  return { tree, risks, isSameSince };
});

/** What the chat does once its base moved under a tested content. */
export const baseMoved = (branch: string) =>
  `${branch} changed the same files since the test, so nothing was merged. Take ${branch} in, test it again and ask again.`;

/**
 * A ticket with a test is merged by the owner's answer about it. The button repeats only such an
 * answer, their last one about exactly this commit and what it holds: an agent writes both into the
 * record, and can take it away: the server's own questions still say that there was one. False for a
 * ticket without a test: nobody can give a second OK to that one, so nothing risky of it is merged.
 */
const answered = Effect.fn("HarnessTickets.answered")(
  function* (ticket: string, commit: string, tree: string, risks: ReadonlyArray<string>) {
    const test = (yield* (yield* TestStore).refresh).find((entry) => entry.ticket === ticket);
    if (test === undefined && !(yield* wasAskedAbout(ticket))) {
      if (risks.length === 0) return false;
      return yield* refuseUntil(
        "other",
        `It is risky and has no test: ${risks.join("; ")}. Have its chat test it first.`,
      );
    }
    const record = test?.record ?? null;
    const notByItsAnswer = refuse(
      `${ticket} has a test: it is merged with your answer to its question.`,
    );
    if (record === null || record.commit !== commit || record.tree !== tree) {
      return yield* notByItsAnswer;
    }
    const steps = yield* (yield* LiveSteps).all;
    const questions = yield* answeredTestQuestions;
    if (ownersWord(questions, ticket, record, steps) !== "goesLive") return yield* notByItsAnswer;
    yield* secondOkFor(risks, wasSecond(questions, ticket, record));
    return true;
  },
  Effect.mapError((error) =>
    error._tag === "TicketError" ? error : refuse(error.message, "unexpected"),
  ),
);

const mergeOnce = Effect.fn("HarnessTickets.mergeOnce")(function* (input: MergeInput, ref: Ref) {
  const { code, threadId, headSha, tested } = input;
  const open = yield* readOpen(ref);
  if (open.headSha !== headSha) return yield* changed(ref.number);
  const engine = yield* HarnessEngine;
  const { tree, risks, isSameSince } = yield* stillAsTested(input, ref, open).pipe(
    // After an answer about its test the chat hears it as the end of that question.
    Effect.tapError(({ reason }) =>
      reason !== "base-changed" || tested !== undefined
        ? Effect.void
        : chatToTell(code, threadId).pipe(
            Effect.flatMap((to) =>
              engine.sendMessage({
                threadId: to,
                text: baseMoved(open.baseBranch),
                kind: "ownerMerged",
              }),
            ),
            Effect.catch((error) =>
              Effect.logWarning("The chat did not hear that its base moved", { code, error }),
            ),
          ),
    ),
  );
  const hasTest = tested !== undefined || (yield* answered(code, headSha, tree, risks));
  const content = {
    threadId: ThreadId.make(threadId),
    projectId: ref.projectId,
    repository: { host: ref.host, repository: ref.repository },
    tree,
    commit: headSha,
  };
  const held = yield* contentHold(code, content, isSameSince).pipe(
    Effect.mapError((error) => refuse(error.message, "unexpected")),
  );
  if (held !== null) {
    return yield* refuseUntil(
      "security",
      hasTest ? held : "It has no clear security review. Have its chat run one first.",
    );
  }
  const { host, repository, number } = ref;
  const pullRequests = yield* PullRequestService;
  // The last moment for the owner's no: from here on the host may merge it.
  const stop = tested === undefined ? null : yield* tested.stops;
  if (stop !== null) return yield* refuse(stop);
  const outcome = yield* pullRequests
    .runAction({
      ...ref,
      ...open.layer,
      action: "merge",
      mergeMethod: "merge",
      expectedHeadSha: headSha,
    })
    .pipe(
      Effect.provideService(MergesTicket, true),
      Effect.timeoutOption(MERGE_LIMIT),
      Effect.result,
    );
  const { requestSync } = yield* PullRequestSyncReactor;
  yield* requestSync({ host, repository, number });
  // GitHub points the next layer at the stack's base a few seconds after the merge.
  yield* Effect.forEach(open.above, (next) => requestSync({ host, repository, number: next })).pipe(
    Effect.delay(RETARGETED_AFTER),
    Effect.forkDetach,
  );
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
      if (now.value.headSha !== headSha) return yield* changed(number);
      return yield* now.value.mergeability === "conflicting"
        ? refuseUntil("other", `Pull request ${number} has conflicts.`)
        : refuse(
            `${reason} Pull request ${number} is still ${now.value.state}.`,
            Result.isFailure(outcome) ? "rejected" : "unreachable",
          );
    }
  }

  const sha = yield* pullRequests.detail(ref).pipe(
    Effect.map((detail) => detail.mergeCommitSha ?? headSha),
    Effect.timeout(READ_LIMIT),
    Effect.orElseSucceed(() => headSha),
  );
  const chat = yield* chatToTell(code, threadId);
  const told = yield* engine
    .sendMessage({
      threadId: chat,
      text: mergedNote({ number, sha, tested }),
      kind: "ownerMerged",
      once: mergedOnce(chat, number, headSha),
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
  return { number, sha, told } satisfies MergeResult;
});

/**
 * The owner's Merge click: a plain merge of the pull request and the commit its dialog showed, from
 * stage 8 to 10, and the owner's approval of it (owner, 2026-12-22). On success its chat gets a
 * server note, never stamped as the owner's turn, so it walks the stages and goes on with shipping.
 * No agent tool reaches this; only the owner RPC mints a confirmation.
 */
export const mergeTicketPullRequest = Effect.fn("HarnessTickets.mergePullRequest")(function* (
  confirmation: OwnerConfirmation,
  input: MergeInput,
) {
  if (!isOwnerConfirmation(confirmation)) {
    return yield* refuse(
      "Only the owner's paired device can merge.",
      "owner-confirmation-required",
    );
  }
  const ref = yield* linkedPullRequest(input);
  const { in: shown, tested, number } = input;
  if (shown?.host !== ref.host || shown.repository !== ref.repository) {
    return yield* tested === undefined
      ? refuse("The pull request is in another repository now. Look again.")
      : refuseUntil(
          "other",
          `Pull request ${number} is in ${ref.repository} now, not in ${shown?.repository ?? "the one that was tested"}.`,
        );
  }
  if (input.tested !== undefined) {
    // An answer can come again after its merge went through and only the reply got lost.
    const { state, headSha, mergeCommitSha } = yield* readNow(ref);
    if (state === "merged") {
      return headSha === input.headSha
        ? ({
            number: ref.number,
            sha: mergeCommitSha ?? headSha,
            told: true,
            before: true,
          } as MergeResult)
        : yield* changed(ref.number);
    }
  }
  const ticket = yield* (yield* TicketService).get(input.code);
  if (!mergeStage(ticket.stage)) {
    return yield* refuseUntil(
      "other",
      `${input.code} is at stage ${ticket.stage}. A pull request is merged from 8 In testing to 10 Ready for shipping.`,
    );
  }
  const key = `${ref.host}/${ref.repository}#${ref.number}`.toLowerCase();
  if (merging.has(key)) {
    return yield* refuse(`Pull request ${ref.number} is being merged already.`);
  }
  merging.add(key);
  // A window that closes now must not cost the chat its note.
  return yield* mergeOnce(input, ref).pipe(
    Effect.map((merged): MergeResult => merged),
    Effect.ensuring(Effect.sync(() => void merging.delete(key))),
    Effect.uninterruptible,
  );
});
