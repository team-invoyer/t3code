import type { PullRequestState } from "@t3tools/contracts/pullRequest";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";

/** What another pull request says about the branch this one goes into. */
export interface OtherPullRequest {
  readonly number: number;
  readonly headBranch: string;
  readonly state: PullRequestState;
}

/**
 * Why merging a pull request now would not bring it where it belongs: it goes into the branch of
 * `on`, which has to be merged first, or into one that was merged and is done with.
 */
export type BaseHold =
  | { readonly reason: "buildsOn"; readonly on: number }
  | { readonly reason: "mergedBase"; readonly on: null };

const repositoryOf = ({ host, repository }: Pick<ThreadPullRequestKey, "host" | "repository">) =>
  `${host}/${repository}`.toLowerCase();

/** The pull requests that chats have, by repository and as last synced, the newest copy last. */
export function knownPullRequests(links: ReadonlyArray<ThreadPullRequestLink>) {
  const known = Map.groupBy(
    links
      .flatMap(({ host, repository, number, snapshot }) =>
        // A fork's own main goes into main: nothing builds on that.
        snapshot === null || snapshot.headBranch === snapshot.baseBranch
          ? []
          : [{ ...snapshot, host, repository, number }],
      )
      .toSorted((left, right) => left.syncedAt.localeCompare(right.syncedAt)),
    repositoryOf,
  );
  return (of: Pick<ThreadPullRequestKey, "host" | "repository">): ReadonlyArray<OtherPullRequest> =>
    known.get(repositoryOf(of)) ?? [];
}

export function baseHold(
  { number, baseBranch }: { readonly number: number; readonly baseBranch: string },
  /** The layers its host stacks it with, bottom first. */
  stack: ReadonlyArray<{ readonly number: number }>,
  /** Of several about the same pull request the last one counts. */
  others: ReadonlyArray<OtherPullRequest>,
): BaseHold | null {
  const known = new Map(others.map((other) => [other.number, other]));
  known.delete(number);
  const at = stack.findIndex((layer) => layer.number === number);
  // Merging a layer lands every open one below it as well, which nobody asked the owner about.
  const below = stack
    .slice(0, Math.max(at, 0))
    .findLast((layer) => known.get(layer.number)?.state !== "merged");
  if (below !== undefined) return { reason: "buildsOn", on: below.number };
  const onBase = [...known.values()].filter(({ headBranch }) => headBranch === baseBranch);
  const open = onBase.find(({ state }) => state === "open");
  if (open !== undefined) return { reason: "buildsOn", on: open.number };
  return onBase.some(({ state }) => state === "merged") ? { reason: "mergedBase", on: null } : null;
}
