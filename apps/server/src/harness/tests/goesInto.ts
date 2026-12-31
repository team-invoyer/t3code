import type { HarnessTestRecord } from "@t3tools/contracts/harnessTests";
import * as Effect from "effect/Effect";

import { type PullRequestPlace, pullRequestPlace } from "../tickets/mergePullRequest.ts";
import { cutTo, spelledOut } from "./spelledOut.ts";

/** What an answer about a test would put live, and where. */
export interface GoesInto extends Pick<HarnessTestRecord, "base" | "pullRequest" | "commit"> {
  readonly place: PullRequestPlace | null;
  /** By the record, as long as the chat has not named its pull request. */
  readonly repository: string | null;
}

export const goesInto = Effect.fn("HarnessTests.goesInto")(function* (
  code: string,
  threadId: string,
  { base, pullRequest, commit, repo }: HarnessTestRecord,
): Effect.fn.Return<
  GoesInto,
  Effect.Error<ReturnType<typeof pullRequestPlace>>,
  Effect.Services<ReturnType<typeof pullRequestPlace>>
> {
  const place =
    pullRequest === null
      ? null
      : yield* pullRequestPlace({ code, threadId, number: pullRequest.number });
  return { base, pullRequest, commit, place, repository: place?.repository ?? repo };
});

/** An agent wrote it, so it stays one line that reads as it is. */
const named = (name: string) => cutTo(spelledOut(name), 100);
const isNow = (says: string, now: string, was: string | null | undefined) =>
  `${says} ${named(now)} now${was == null ? "" : `, not ${named(was)}`}.`;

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
  return says.length === 0 ? null : says.join(" ");
};
