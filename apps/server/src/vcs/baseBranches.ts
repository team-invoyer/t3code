/** Names of branches that others build on or that put something live: nothing here deletes one. */
const BASE_NAME =
  /^(?:main|master|trunk|production|prod|live|develop|development|staging|stable|gh-pages)$|^(?:release|deploy)/iu;

/** What `for-each-ref --format=%(symref)` says of these: each remote's own default branch. */
export const REMOTE_HEADS = "refs/remotes/*/HEAD";

export const isBaseBranch = (branch: string, remoteHeads: string): boolean =>
  BASE_NAME.test(branch) ||
  remoteHeads
    .split("\n")
    .some((ref) => ref.replace(/^refs\/remotes\/[^/]+\//u, "").trim() === branch);
