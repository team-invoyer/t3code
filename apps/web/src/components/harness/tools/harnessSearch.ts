import { ownerText } from "@t3tools/shared/ownerText";
import { isSession } from "@t3tools/client-runtime/harness/ticket-groups";
import { ticketCodeOf, ticketLinkOf } from "@t3tools/client-runtime/harness/ticket-code";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { OrchestrationThreadSearchMatch } from "@t3tools/contracts/threadSearch";

import type { HarnessArchivedThread, HarnessSearchHit } from "./harnessSource";

type Shell = Pick<EnvironmentThreadShell, "id" | "title" | "archivedAt" | "issues" | "lineage">;

/** Without a ticket only sessions count: a side chat comes back with the session it belongs to. */
export function archivedThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
): Array<HarnessArchivedThread> {
  return shells.flatMap((shell) =>
    shell.archivedAt === null || (ticketCodeOf(shell) === null && !isSession(shell))
      ? []
      : [
          {
            threadId: shell.id,
            title: shell.title,
            ticketCode: ticketCodeOf(shell),
            ticketTitle: ticketLinkOf(shell)?.title ?? null,
            archivedAt: shell.archivedAt,
          },
        ],
  );
}

/** The snippet split around the first case-insensitive match; the whole snippet when none. */
export function excerptOf(
  snippet: string,
  query: string,
): NonNullable<HarnessSearchHit["excerpt"]> {
  const at = snippet.toLowerCase().indexOf(query.toLowerCase());
  if (at === -1) return { before: snippet, match: "", after: "" };
  return {
    before: snippet.slice(0, at),
    match: snippet.slice(at, at + query.length),
    after: snippet.slice(at + query.length),
  };
}

/**
 * Message matches first, then sessions whose linked issues match. `ticketCodes` are the codes
 * Invoyer matched; a session matches when its task carries one of them, or when the key or title
 * of any issue linked to it, also another tracker's, contains the query.
 */
export function searchHits(input: {
  readonly query: string;
  readonly matches: ReadonlyArray<OrchestrationThreadSearchMatch>;
  readonly shells: ReadonlyArray<Shell>;
  readonly ticketCodes: ReadonlyArray<string>;
}): Array<HarnessSearchHit> {
  const query = input.query.trim();
  const lower = query.toLowerCase();
  const byId = new Map(input.shells.map((shell) => [shell.id as string, shell]));
  const hits = new Map<string, HarnessSearchHit>();
  for (const match of input.matches) {
    // What the owner typed stays as they typed it.
    const shown = (text: string) => (match.source === "user" ? text : ownerText(text));
    const shell = byId.get(match.threadId);
    if (shell === undefined || hits.has(match.threadId)) continue;
    hits.set(match.threadId, {
      threadId: match.threadId,
      title: shell.title,
      ticketCode: ticketCodeOf(shell) ?? "",
      archived: shell.archivedAt !== null,
      matches: match.hits ?? 1,
      excerpt: excerptOf(shown(match.snippet), shown(query)),
    });
  }
  const codes = new Set(input.ticketCodes);
  for (const shell of input.shells) {
    if (hits.has(shell.id)) continue;
    const code = ticketCodeOf(shell);
    if (
      (code !== null && codes.has(code)) ||
      shell.issues?.some(
        (issue) =>
          issue.displayKey.toLowerCase().includes(lower) ||
          issue.title.toLowerCase().includes(lower),
      ) === true
    ) {
      hits.set(shell.id, {
        threadId: shell.id,
        title: shell.title,
        ticketCode: code ?? "",
        archived: shell.archivedAt !== null,
        matches: 1,
        excerpt: null,
      });
    }
  }
  return [...hits.values()];
}
