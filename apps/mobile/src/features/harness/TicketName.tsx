import { useAtomValue } from "@effect/atom-react";
import { ticketTitleIn } from "@t3tools/client-runtime/harness/ticket-code";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { ticketSessionsAtom } from "../../state/harness";
import { useLargeText } from "./CardText";
import { wholeText } from "./WholeText";

/** Null while none of the ticket's chats is known here. */
export const useTicketTitle = (environmentId: EnvironmentId, code: string | null): string | null =>
  useAtomValue(ticketSessionsAtom(environmentId, code), (sessions) =>
    code === null ? null : ticketTitleIn(sessions, code),
  );

/** "ABC-4 · Filter by colour", wherever the owner decides about a ticket. */
export const ticketName = (code: string, title: string | null): string =>
  wholeText(title === null ? code : `${code} · ${title}`);

/** The same in one line of a list, cut at its end; large text would leave nothing of the title. */
export function TicketName(props: {
  readonly code: string;
  readonly title: string | null;
  readonly className?: string;
}) {
  return (
    <AppText
      numberOfLines={useLargeText() ? 3 : 1}
      className={cn("min-w-0 text-xs text-foreground-secondary", props.className)}
    >
      <AppText className="font-mono text-xs text-primary-text">{wholeText(props.code)}</AppText>
      {props.title === null ? null : ` · ${wholeText(props.title)}`}
    </AppText>
  );
}
