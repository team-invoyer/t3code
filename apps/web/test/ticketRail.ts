import { TICKET_RAIL_KEY } from "~/components/harness/session/HarnessSessionFrame";

/** The owner left the ticket rail of their chats open. */
export function openTicketRail(): Disposable {
  localStorage.setItem(TICKET_RAIL_KEY, "true");
  return { [Symbol.dispose]: () => localStorage.removeItem(TICKET_RAIL_KEY) };
}
