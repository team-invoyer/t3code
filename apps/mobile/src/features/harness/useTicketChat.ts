import { useAtomValue } from "@effect/atom-react";
import { ticketChat } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { environmentThreadShells } from "../../state/threads";

/** The chat of a ticket on one computer; null without one. */
export const useTicketChat = (environmentId: EnvironmentId, ticket: string): ThreadId | null =>
  useAtomValue(
    environmentThreadShells.quietThreadShellsAtom,
    (shells) =>
      ticketChat(
        ticket,
        shells.filter((shell) => shell.environmentId === environmentId),
      )?.id ?? null,
  );
