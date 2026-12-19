import { createFileRoute } from "@tanstack/react-router";

import { TicketsPage } from "../components/harness/tickets/TicketsPage";

export const Route = createFileRoute("/_chat/tickets/")({
  component: TicketsPage,
});
