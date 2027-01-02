import type {
  GitRunStackedActionInput,
  GitStackedAction,
  VcsStatusResult,
} from "@t3tools/contracts/git";
import { type ChangeRequestTerminology, sourceControlClients } from "../sourceControlClients.ts";
import { mSource, msg, select, part } from "gt-i18n";
import type { M } from "gt-i18n";

export type GitActionIconName = "commit" | "push" | "pr";

export type GitDialogAction = "commit" | "push" | "create_pr";

export interface GitActionMenuItem {
  id: "commit" | "push" | "pr";
  label: string;
  disabled: boolean;
  icon: GitActionIconName;
  kind: "open_dialog" | "open_pr";
  dialogAction?: GitDialogAction;
}

export interface GitQuickAction {
  label: string;
  disabled: boolean;
  kind: "run_action" | "run_pull" | "open_pr" | "show_hint";
  action?: GitStackedAction;
  hint?: string;
}

export interface DefaultBranchActionDialogCopy {
  title: string;
  description: string;
  continueLabel: string;
}

export type DefaultBranchConfirmableAction =
  | "push"
  | "create_pr"
  | "commit_push"
  | "commit_push_pr";

export type GitActionRequestInput = Pick<
  GitRunStackedActionInput,
  "action" | "commitMessage" | "featureBranch" | "expectedBranch" | "filePaths"
>;

export function changeRequestTerminologyFor(
  gitStatus: VcsStatusResult | null,
): ChangeRequestTerminology {
  return sourceControlClients.get(gitStatus?.sourceControlProvider?.kind).changeRequest;
}

/**
 * A commit and a pull are offered, a push and a new pull request are not: the ticket's chat does
 * both, once its test is recorded.
 */
export function buildMenuItems(
  gitStatus: VcsStatusResult | null,
  isBusy: boolean,
  resolve: M = mSource,
): GitActionMenuItem[] {
  if (!gitStatus) return [];
  const commit: GitActionMenuItem = {
    id: "commit",
    label: resolve(msg({ context: "verb, git action" })`Commit`),
    disabled: isBusy || !gitStatus.hasWorkingTreeChanges,
    icon: "commit",
    kind: "open_dialog",
    dialogAction: "commit",
  };
  if (gitStatus.pr?.state !== "open") return [commit];
  const { shortLabel } = changeRequestTerminologyFor(gitStatus);
  const label = resolve(msg`View ${{ shortLabel }}`);
  return [commit, { id: "pr", label, disabled: isBusy, icon: "pr", kind: "open_pr" }];
}

export function resolveQuickAction(
  gitStatus: VcsStatusResult | null,
  isBusy: boolean,
  resolve: M = mSource,
): GitQuickAction {
  const commit = resolve(msg({ context: "verb, git action" })`Commit`);
  const hint = (text: string, label = commit): GitQuickAction => ({
    label,
    disabled: true,
    kind: "show_hint",
    hint: text,
  });
  if (isBusy) return hint(resolve(msg("Git action in progress.")));
  if (!gitStatus) return hint(resolve(msg("Git status is unavailable.")));
  if (gitStatus.refName === null) return hint(resolve(msg("Check out a branch first.")));
  if (gitStatus.hasWorkingTreeChanges) {
    return { label: commit, disabled: false, kind: "run_action", action: "commit" };
  }
  if (gitStatus.behindCount > 0) {
    return gitStatus.aheadCount > 0
      ? hint(
          resolve(msg("Branch has diverged from upstream. Rebase/merge first.")),
          resolve(msg("Sync branch")),
        )
      : {
          label: resolve(msg({ context: "verb, git action" })`Pull`),
          disabled: false,
          kind: "run_pull",
        };
  }
  if (gitStatus.pr?.state === "open") {
    const { shortLabel } = changeRequestTerminologyFor(gitStatus);
    return { label: resolve(msg`View ${{ shortLabel }}`), disabled: false, kind: "open_pr" };
  }
  return hint(resolve(msg("Worktree is clean. Make changes before committing.")));
}

export function getGitActionDisabledReason(
  input: {
    item: GitActionMenuItem;
    gitStatus: VcsStatusResult | null;
    isBusy: boolean;
    hasOriginRemote: boolean;
  },
  resolve: M = mSource,
): string | null {
  const { item, gitStatus, isBusy, hasOriginRemote } = input;
  if (!item.disabled) return null;
  if (isBusy) return resolve(msg("Git action in progress."));
  if (!gitStatus) return resolve(msg("Git status is unavailable."));

  const hasBranch = gitStatus.refName !== null;
  const hasChanges = gitStatus.hasWorkingTreeChanges;
  const hasOpenPr = gitStatus.pr?.state === "open";
  const isAhead = gitStatus.aheadCount > 0;
  const isBehind = gitStatus.behindCount > 0;
  const terminology = changeRequestTerminologyFor(gitStatus);

  if (item.id === "commit") {
    if (!hasChanges) {
      return resolve(msg("Worktree is clean. Make changes before committing."));
    }
    return resolve(msg("Commit is currently unavailable."));
  }

  if (item.id === "push") {
    if (!hasBranch) {
      return resolve(msg("Detached HEAD: checkout a branch before pushing."));
    }
    if (hasChanges) {
      return resolve(msg("Commit or stash local changes before pushing."));
    }
    if (isBehind) {
      return resolve(msg("Branch is behind upstream. Pull/rebase before pushing."));
    }
    if (!hasOriginRemote) {
      return resolve(msg('Add an "origin" remote before pushing.'));
    }
    if (!isAhead) {
      return resolve(msg("No local commits to push."));
    }
    return resolve(msg("Push is currently unavailable."));
  }

  if (hasOpenPr) {
    return resolve(msg`View ${{ shortLabel: terminology.shortLabel }} is currently unavailable.`);
  }
  if (!hasBranch) {
    return resolve(
      msg`${select(
        { kind: changeRequestKind(terminology) },
        {
          pr: "Detached HEAD: checkout a branch before creating a PR.",
          mr: "Detached HEAD: checkout a branch before creating an MR.",
          generic: "Detached HEAD: checkout a branch before creating a change request.",
          other: part`Detached HEAD: checkout a branch before creating ${{ changeRequest: terminology.shortLabelWithArticle }}.`,
        },
      )}`,
    );
  }
  if (!hasOriginRemote) {
    return resolve(
      msg`${select(
        { kind: changeRequestKind(terminology) },
        {
          pr: 'Add an "origin" remote before creating a PR.',
          mr: 'Add an "origin" remote before creating an MR.',
          generic: 'Add an "origin" remote before creating a change request.',
          other: part`Add an "origin" remote before creating ${{ changeRequest: terminology.shortLabelWithArticle }}.`,
        },
      )}`,
    );
  }
  if ((gitStatus.aheadOfDefaultCount ?? gitStatus.aheadCount) <= 0) {
    return resolve(
      msg`${select(
        { kind: changeRequestKind(terminology) },
        {
          pr: "No local commits to include in a PR.",
          mr: "No local commits to include in an MR.",
          generic: "No local commits to include in a change request.",
          other: part`No local commits to include in ${{ changeRequest: terminology.shortLabelWithArticle }}.`,
        },
      )}`,
    );
  }
  if (isBehind) {
    return resolve(
      msg`${select(
        { kind: changeRequestKind(terminology) },
        {
          pr: "Branch is behind upstream. Pull/rebase before creating a PR.",
          mr: "Branch is behind upstream. Pull/rebase before creating an MR.",
          generic: "Branch is behind upstream. Pull/rebase before creating a change request.",
          other: part`Branch is behind upstream. Pull/rebase before creating ${{ changeRequest: terminology.shortLabelWithArticle }}.`,
        },
      )}`,
    );
  }
  return resolve(msg`Create ${{ shortLabel: terminology.shortLabel }} is currently unavailable.`);
}

/** Picks the whole sentence for the provider's term; English keeps `shortLabelWithArticle`. */
function changeRequestKind(
  terminology: ChangeRequestTerminology,
): "pr" | "mr" | "generic" | "other" {
  switch (terminology.shortLabelWithArticle) {
    case "a PR":
      return "pr";
    case "an MR":
      return "mr";
    case "a change request":
      return "generic";
    default:
      return "other";
  }
}

export function requiresDefaultBranchConfirmation(
  action: GitStackedAction,
  isDefaultBranch: boolean,
): boolean {
  if (!isDefaultBranch) return false;
  return (
    action === "push" ||
    action === "create_pr" ||
    action === "commit_push" ||
    action === "commit_push_pr"
  );
}

export function resolveDefaultBranchActionDialogCopy(
  input: {
    action: DefaultBranchConfirmableAction;
    branchName: string;
    includesCommit: boolean;
    terminology: ChangeRequestTerminology;
  },
  resolve: M = mSource,
): DefaultBranchActionDialogCopy {
  const branchLabel = input.branchName;
  const { shortLabel, shortLabelWithArticle } = input.terminology;

  if (input.action === "push" || input.action === "commit_push") {
    if (input.includesCommit) {
      return {
        title: resolve(msg("Commit & push to default branch?")),
        description: resolve(
          msg`This action will commit and push changes on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
        ),
        continueLabel: resolve(msg`Commit & push to ${{ branch: branchLabel }}`),
      };
    }
    return {
      title: resolve(msg("Push to default branch?")),
      description: resolve(
        msg`This action will push local commits on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
      ),
      continueLabel: resolve(msg`Push to ${{ branch: branchLabel }}`),
    };
  }

  if (input.includesCommit) {
    return {
      title: resolve(msg`Commit, push & create ${{ shortLabel }} from default branch?`),
      description: resolve(
        msg`${select(
          { kind: changeRequestKind(input.terminology) },
          {
            pr: part`This action will commit, push, and create a PR on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
            mr: part`This action will commit, push, and create an MR on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
            generic: part`This action will commit, push, and create a change request on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
            other: part`This action will commit, push, and create ${{ changeRequest: shortLabelWithArticle }} on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
          },
        )}`,
      ),
      continueLabel: resolve(msg`Commit, push & create ${{ shortLabel }}`),
    };
  }
  return {
    title: resolve(msg`Push & create ${{ shortLabel }} from default branch?`),
    description: resolve(
      msg`${select(
        { kind: changeRequestKind(input.terminology) },
        {
          pr: part`This action will push local commits and create a PR on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
          mr: part`This action will push local commits and create an MR on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
          generic: part`This action will push local commits and create a change request on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
          other: part`This action will push local commits and create ${{ changeRequest: shortLabelWithArticle }} on "${{ branch: branchLabel }}". You can continue on this branch or create a feature branch and run the same action there.`,
        },
      )}`,
    ),
    continueLabel: resolve(msg`Push & create ${{ shortLabel }}`),
  };
}
