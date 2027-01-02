import { useAtomValue } from "@effect/atom-react";
import {
  createTicketSessionsAtom,
  sessionCodeOf,
  ticketTitleIn,
} from "@t3tools/client-runtime/harness/ticket-code";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { useQuietThreadShellSelector } from "~/state/entities";
import { environmentThreadShells } from "~/state/threads";

import { NamedText } from "./NamedText";

export const ticketSessionsAtom = createTicketSessionsAtom(
  environmentThreadShells.quietThreadShellsAtom,
);

const NO_SESSIONS = Atom.make((): ReadonlyArray<EnvironmentThreadShell> => []);
/** Null while none of the ticket's chats is known here. */
export const useTicketTitle = (
  environmentId: EnvironmentId | undefined,
  code: string | null,
): string | null =>
  useAtomValue(
    environmentId === undefined ? NO_SESSIONS : ticketSessionsAtom(environmentId, code),
    (sessions) => (code === null ? null : ticketTitleIn(sessions, code)),
  );

/** The ticket a chat works on, also as its sub-session; nothing for a chat without one. */
export function ChatTicketName({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const code = useQuietThreadShellSelector(threadRef, (shell) => shell && sessionCodeOf(shell));
  const title = useTicketTitle(threadRef.environmentId, code);
  return code === null ? null : <TicketName code={code} title={title} />;
}

/** "ABC-4 · Filter by colour" in one line, wherever the owner decides about a ticket. */
export function TicketName({
  code,
  title,
  className,
}: {
  readonly code: string;
  /** Null while it is not known. */
  readonly title: string | null;
  readonly className?: string;
}) {
  const name = (
    <>
      <span className="font-mono font-medium text-accent-text">{code}</span>
      {title === null ? null : (
        <>
          {" · "}
          <NamedText text={title} />
        </>
      )}
    </>
  );
  const line = cn("min-w-0 truncate text-xs text-label-secondary", className);
  if (title === null) return <p className={line}>{name}</p>;
  return (
    <SharedTooltipTrigger
      render={<p className={line} data-harness-ticket-name={code} />}
      label={title}
    >
      {name}
    </SharedTooltipTrigger>
  );
}
