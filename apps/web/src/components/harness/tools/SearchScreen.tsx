import { useGT } from "gt-react";
import { useDeferredValue, useState } from "react";

import { ErrorLine, HarnessPage, ListBox, Muted, Pill } from "./HarnessPage";
import { useHarnessRead, useHarnessSource } from "./harnessSource";

/** T7: every session by ticket, title or text, archived ones included. */
export function SearchScreen() {
  const gt = useGT();
  const source = useHarnessSource();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const [hits] = useHarnessRead(`search:${deferred}`, (read) =>
    deferred.length < 2 ? Promise.resolve([]) : read.search(deferred),
  );
  const results = hits.status === "ready" ? hits.data : [];

  return (
    <HarnessPage title={gt`Search`} subtitle={gt`All sessions, archived included`}>
      <p className="text-xs text-label-secondary">
        {gt`Find any session by ticket, title or text. Archived sessions are included.`}
      </p>
      <div className="flex h-8 shrink-0 items-center gap-2 rounded-lg border border-input px-2.5 focus-within:border-primary focus-within:ring-3 focus-within:ring-accent-subtle focus-within:ring-inset">
        <svg
          aria-hidden="true"
          viewBox="0 0 18 18"
          className="size-3.5 shrink-0 text-label-secondary"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <circle cx="8" cy="8" r="5.5" />
          <path d="M12.2 12.2L16 16" />
        </svg>
        <input
          type="search"
          aria-label={gt`Search sessions`}
          className="min-w-0 grow bg-transparent text-harness-nav text-label-primary outline-none"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {deferred.length >= 2 && hits.status === "ready" ? (
          <span className="text-xs text-label-tertiary">{gt`${{ count: results.length }} sessions`}</span>
        ) : null}
      </div>
      {hits.status === "failed" ? <ErrorLine>{hits.error.message}</ErrorLine> : null}
      {results.length > 0 ? (
        <ListBox>
          {results.map((hit) => (
            <button
              key={hit.threadId}
              type="button"
              className="flex min-h-9 shrink-0 cursor-pointer flex-col justify-center gap-0.5 border-b border-border py-1.5 text-left last:border-b-0"
              onClick={() => source.openSession(hit.threadId)}
            >
              <span className="flex items-center gap-2">
                <span className="text-harness-nav font-medium text-label-primary">{hit.title}</span>
                {hit.archived ? (
                  <Pill tone="muted">{gt({ context: "session state" })`archived`}</Pill>
                ) : null}
                <span className="grow font-mono text-2xs leading-3.5 text-accent-text">
                  {hit.ticketCode}
                </span>
                <span className="text-2xs leading-3.5 text-label-tertiary">
                  {hit.excerpt === null
                    ? gt`title or ticket`
                    : gt`${{ count: hit.matches }} matches`}
                </span>
              </span>
              {hit.excerpt ? (
                <span className="truncate text-xs text-label-secondary">
                  {hit.excerpt.before}
                  <span className="font-semibold text-label-primary">{hit.excerpt.match}</span>
                  {hit.excerpt.after}
                </span>
              ) : null}
            </button>
          ))}
        </ListBox>
      ) : null}
      {deferred.length >= 2 && hits.status === "ready" && results.length === 0 ? (
        <Muted>{gt`No session matches.`}</Muted>
      ) : null}
      <Muted>{gt`Opening a result jumps to that session. Type at least two characters.`}</Muted>
    </HarnessPage>
  );
}
