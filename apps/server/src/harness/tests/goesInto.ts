import type { HarnessTestLiveNeed, HarnessTestRecord } from "@t3tools/contracts/harnessTests";
import * as Effect from "effect/Effect";

import { type PullRequestPlace, pullRequestPlace } from "../tickets/mergePullRequest.ts";
import { named } from "./spelledOut.ts";

/**
 * What an answer about a test would put live and where, and what else it takes: whether a second
 * question follows hangs on `risky` and `liveJob`.
 */
export interface GoesInto extends Pick<
  HarnessTestRecord,
  "base" | "pullRequest" | "commit" | "risky" | "liveJob" | "title" | "repo" | "goesLive"
> {
  readonly place: PullRequestPlace | null;
  /** By the record, as long as the chat has not named its pull request. */
  readonly repository: string | null;
}

export const goesInto = Effect.fn("HarnessTests.goesInto")(function* (
  code: string,
  threadId: string,
  record: HarnessTestRecord,
): Effect.fn.Return<
  GoesInto,
  Effect.Error<ReturnType<typeof pullRequestPlace>>,
  Effect.Services<ReturnType<typeof pullRequestPlace>>
> {
  const { base, pullRequest, commit, risky, liveJob, title, repo, goesLive } = record;
  const place =
    pullRequest === null
      ? null
      : yield* pullRequestPlace({ code, threadId, number: pullRequest.number });
  const repository = place?.repository ?? repo;
  return {
    base,
    pullRequest,
    commit,
    risky,
    liveJob,
    title,
    repo,
    goesLive,
    place,
    repository,
  };
});

const isNow = (says: string, now: string, was: string | null | undefined) =>
  `${says} ${named(now)} now${was == null ? "" : `, not ${named(was)}`}.`;

/** What a live job can need, and what the owner reads when it does now, or no longer. */
const NEEDS: ReadonlyArray<readonly [typeof HarnessTestLiveNeed.Type, string, string]> = [
  [
    "serverAccess",
    "Only a computer with access to the server can do it now.",
    "Any computer can do it now.",
  ],
  ["signIn", "Its live check needs your sign-in now.", "Its live check needs no sign-in now."],
];

/** All that is another than the owner was shown, as it is now; null when nothing is. */
export const otherThan = (shown: GoesInto, now: GoesInto): string | null => {
  const says: Array<string> = [];
  const [number, was] = [now.pullRequest?.number, shown.pullRequest?.number];
  if (number !== was) {
    says.push(
      number === undefined
        ? "It has no pull request now."
        : isNow("It is pull request", `${number}`, was?.toString()),
    );
  }
  const isOtherHost =
    shown.place !== null && now.place !== null && shown.place.host !== now.place.host;
  if (isOtherHost || shown.repository?.toLowerCase() !== now.repository?.toLowerCase()) {
    const full = ({ place, repository }: GoesInto) =>
      isOtherHost ? `${place?.host}/${repository}` : repository;
    says.push(isNow("It goes into", full(now) ?? "no named repository", full(shown)));
  }
  if (shown.base !== now.base) {
    says.push(isNow("It goes into", now.base ?? "no named branch", shown.base));
  }
  if (shown.commit !== now.commit) says.push("It has another commit now.");
  if (shown.risky !== now.risky) {
    says.push(now.risky ? "It is marked as risky now." : "It is not marked as risky now.");
  }
  const [before, steps] = [shown.liveJob?.steps ?? [], now.liveJob?.steps ?? []];
  if (before.length !== steps.length || before.some((step, at) => step !== steps[at])) {
    const which =
      steps.length === 0 ? "No commands" : before.length === 0 ? "Commands" : "Other commands";
    says.push(`${which} on the live system follow now.`);
  }
  for (const [need, takesIt, takesNone] of NEEDS) {
    const takes = ({ liveJob }: GoesInto) => liveJob?.needs.includes(need) === true;
    if (takes(shown) !== takes(now)) says.push(takes(now) ? takesIt : takesNone);
  }
  return says.length === 0 ? null : says.join(" ");
};
