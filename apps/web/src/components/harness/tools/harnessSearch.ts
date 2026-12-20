import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { OrchestrationThreadSearchMatch } from "@t3tools/contracts";

import type { HarnessArchivedThread, HarnessSearchHit } from "./harnessSource";

type Shell = Pick<EnvironmentThreadShell, "id" | "title" | "archivedAt"> & {
  readonly issues?: ReadonlyArray<{ readonly displayKey: string; readonly title: string }>;
};

const ticketOf = (shell: Shell) => shell.issues?.[0] ?? null;

export function archivedThreads(shells: ReadonlyArray<Shell>): Array<HarnessArchivedThread> {
  return shells.flatMap((shell) =>
    shell.archivedAt === null
      ? []
      : [
          {
            threadId: shell.id,
            title: shell.title,
            ticketCode: ticketOf(shell)?.displayKey ?? null,
            ticketTitle: ticketOf(shell)?.title ?? null,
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
 * Message matches first, then sessions whose task matches by code or Invoyer title. `ticketCodes`
 * are the codes Invoyer matched; a session matches when its linked task carries one of them, or
 * its code or task title contains the query.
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
    const shell = byId.get(match.threadId);
    if (shell === undefined || hits.has(match.threadId)) continue;
    hits.set(match.threadId, {
      threadId: match.threadId,
      title: shell.title,
      ticketCode: ticketOf(shell)?.displayKey ?? "",
      archived: shell.archivedAt !== null,
      matches: match.hits ?? 1,
      excerpt: excerptOf(match.snippet, query),
    });
  }
  const codes = new Set(input.ticketCodes);
  for (const shell of input.shells) {
    const ticket = ticketOf(shell);
    if (ticket === null || hits.has(shell.id)) continue;
    if (
      codes.has(ticket.displayKey) ||
      ticket.displayKey.toLowerCase().includes(lower) ||
      ticket.title.toLowerCase().includes(lower)
    ) {
      hits.set(shell.id, {
        threadId: shell.id,
        title: shell.title,
        ticketCode: ticket.displayKey,
        archived: shell.archivedAt !== null,
        matches: 1,
        excerpt: null,
      });
    }
  }
  return [...hits.values()];
}
