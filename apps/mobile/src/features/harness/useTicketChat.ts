import { useAtomValue } from "@effect/atom-react";
import { ticketChat } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { ticketSessionsAtom } from "../../state/harness";

/** The chat of a ticket on one computer; null without one. */
export const useTicketChat = (environmentId: EnvironmentId, ticket: string): ThreadId | null =>
  useAtomValue(
    ticketSessionsAtom(environmentId, ticket),
    (sessions) => ticketChat(ticket, sessions)?.id ?? null,
  );
