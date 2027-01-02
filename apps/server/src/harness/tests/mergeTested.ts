import {
  type HarnessTestInput,
  type HarnessTestRecord,
  HarnessTestsError,
} from "@t3tools/contracts/harnessTests";
import { splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Effect from "effect/Effect";

import { mergeTicketPullRequest, type PullRequestPlace } from "../tickets/mergePullRequest.ts";
import type { OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { hasCommands, type LivePart } from "./liveWay.ts";
import { securityHold } from "./securityHold.ts";
import { named } from "./spelledOut.ts";
import { acceptedWith, type TestQuestion } from "./testQuestions.ts";

const refuse = (reason: HarnessTestsError["reason"], detail: string) =>
  new HarnessTestsError({ reason, detail });

const unexpected = Effect.mapError((error: { readonly message: string }) =>
  refuse("unexpected", error.message),
);
const accepted = (...about: Parameters<typeof acceptedWith>) =>
  acceptedWith(...about).pipe(unexpected);

/**
 * Why a second question puts nothing live: its branch stands in a token that no app shows, and the
 * card names the one of the record.
 */
export const otherBranch = (
  token: TestQuestion["token"],
  { base }: Pick<HarnessTestRecord, "base">,
): string | null =>
  token.kind !== "go-live" || token.branch === base
    ? null
    : `The question is about ${named(token.branch)}, and its test about ${base === null ? "no branch" : named(base)}.`;

/**
 * Merges what the owner's answer was given for: their question says what that is, not the record.
 * Null when the project has no pull request, and its chat pushes.
 */
export const mergeTested = Effect.fn("HarnessTests.mergeTested")(function* (
  confirmation: OwnerConfirmation,
  { ticket }: Pick<HarnessTestInput, "ticket">,
  { asked, question, token }: TestQuestion,
  record: HarnessTestRecord,
  there: LivePart | null,
  /** The repository of the pull request as the owner answered. */
  place: PullRequestPlace | null,
  stops: Effect.Effect<string | null>,
) {
  const { commit, tree, base, pullRequest } = record;
  const held = yield* securityHold(ticket, asked.threadId, record);
  if (held !== null) return yield* refuse("needs-security", held);
  if (token.kind === "go-live" && (yield* accepted(ticket, record)) === null) {
    return yield* refuse("needs-test-ok", "You have not said yet that this test is right.");
  }
  const other = otherBranch(token, record);
  if (other !== null) return yield* refuse("merge-refused", other);
  if (commit === null || tree === null || base === null) {
    return yield* refuse("merge-refused", "The test does not say which commit it is about.");
  }
  if (pullRequest === null) return null;
  const { number, sha, before } = yield* mergeTicketPullRequest(confirmation, {
    code: ticket,
    threadId: asked.threadId,
    number: pullRequest.number,
    headSha: commit,
    baseBranch: base,
    in: place,
    tested: {
      tree,
      secondOk: token.kind === "go-live",
      commands: hasCommands(splitLiveCommands(question.question), record),
      there,
      stops,
    },
  });
  return { number, sha, before: before === true };
});
