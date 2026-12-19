import { createFileRoute } from "@tanstack/react-router";

import { TicketDetailPage } from "../components/harness/ticket/TicketDetailPage";

export const Route = createFileRoute("/_chat/tickets/$code")({
  component: TicketRouteView,
});

function TicketRouteView() {
  const { code } = Route.useParams();
  return <TicketDetailPage code={code.toUpperCase()} />;
}
