import {
  canPerformPullRequestAction,
  type PullRequestActionSubject,
} from "@t3tools/client-runtime/pull-request-actions";
import {
  sourceControlClients,
  type ChangeRequestTerminology,
} from "@t3tools/client-runtime/source-control-clients";
import type { PullRequestAction } from "@t3tools/contracts/pullRequest";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { mSource, msg, select } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { MenuProps } from "../../components/ui/Menu.types";
import type { MessageResolver } from "../../i18n/messages";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";
import { PullRequestGlyph } from "./pullRequestGlyphs";

export function pullRequestActionLabel(
  action: PullRequestAction,
  terminology: ChangeRequestTerminology,
  resolve: MessageResolver = mSource,
): string {
  const term = changeRequestTermKind(terminology);
  switch (action) {
    case "merge":
      return resolve(
        msg`Merge ${select(
          { term },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )}`,
      );
    case "ready":
      return resolve(msg("Mark ready for review"));
    case "draft":
      return resolve(msg("Convert to draft"));
    case "close":
      return resolve(
        msg`Close ${select(
          { term },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )}`,
      );
    case "reopen":
      return resolve(
        msg`Reopen ${select(
          { term },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )}`,
      );
    case "update-branch":
      return resolve(msg("Update branch"));
    case "enable-auto-merge":
      return resolve(msg("Enable auto-merge"));
    case "disable-auto-merge":
      return resolve(msg("Disable auto-merge"));
    case "revert":
      return resolve(
        msg`Create revert ${select(
          { term },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )}`,
      );
    case "delete-branch":
      return resolve(msg("Delete branch"));
    case "approve-workflows":
      return resolve(msg("Approve workflows"));
  }
}

export const PR_ACTION_ICONS = {
  merge: PullRequestGlyph.merged,
  ready: "checkmark.circle",
  draft: "pencil",
  close: "xmark",
  reopen: "arrow.clockwise",
  "update-branch": "arrow.up.circle",
  "enable-auto-merge": "clock",
  "disable-auto-merge": "xmark",
  revert: "arrow.uturn.backward",
  "delete-branch": "trash",
  "approve-workflows": "checkmark",
} as const satisfies Record<PullRequestAction, AppSymbolName>;

/**
 * The one action the pull request screen offers beside its rows. Never a merge: T3's would skip
 * the ticket's checks, so Resolver merges from the ticket.
 */
export function pullRequestNextAction(pr: PullRequestActionSubject): "ready" | "reopen" | null {
  return (
    (["ready", "reopen"] as const).find((action) => canPerformPullRequestAction(pr, action)) ?? null
  );
}

export const openOnProviderLabel = (
  provider: SourceControlProviderKind,
  resolve: MessageResolver = mSource,
) => resolve(msg`Open on ${{ provider: sourceControlClients.get(provider).label }}`);

/** Only to open and to share: its ticket's chat changes a pull request. */
export const pullRequestRowMenu = (
  entry: { readonly provider: SourceControlProviderKind },
  resolve: MessageResolver = mSource,
): MenuProps["actions"] => [
  {
    id: "open",
    title: resolve(
      msg`Open ${select(
        { term: changeRequestTermKind(sourceControlClients.get(entry.provider).changeRequest) },
        {
          mr: "merge request",
          cr: "change request",
          other: "pull request",
        },
      )}`,
    ),
    image: "arrow.up.right",
  },
  { id: "share", title: resolve(msg("Share…")), image: "square.and.arrow.up" },
  { id: "copy", title: resolve(msg("Copy link")), image: "link" },
  { id: "provider", title: openOnProviderLabel(entry.provider, resolve), image: "safari" },
];
