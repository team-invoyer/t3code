import type { TicketSummary } from "@t3tools/contracts/tickets";

import { useHarnessRead } from "../tools/harnessSource";
import { partNeedsHandoff } from "../today/todayModel";

const NONE: ReadonlySet<string> = new Set();

/**
 * Codes whose handoff records the coding-start confirmation. Only stages 5–8 route by it, so only
 * those tickets' details are read; until they answer (or if one fails) a ticket counts as unconfirmed.
 */
export function useConfirmedCodes(
  tickets: ReadonlyArray<TicketSummary> | null,
): ReadonlySet<string> {
  const codes = (tickets ?? [])
    .filter((ticket) => partNeedsHandoff(ticket.stage))
    .map((ticket) => ticket.code)
    .toSorted();
  const [loaded] = useHarnessRead(`confirmed:${codes.join(",")}`, async (source) => {
    const confirmed = await Promise.all(
      codes.map((code) =>
        source.ticket(code).then(
          (detail) => detail.handoff.authorizationConfirmed === true,
          () => false,
        ),
      ),
    );
    return new Set(codes.filter((_, index) => confirmed[index]));
  });
  return loaded.status === "ready" ? loaded.data : NONE;
}
