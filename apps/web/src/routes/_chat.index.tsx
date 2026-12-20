import { createFileRoute, Navigate } from "@tanstack/react-router";

import { HostedEmptyState } from "../components/HostedEmptyState";
import { useEnvironments } from "../state/environments";

// The first-run gate renders this route only after it decided against the wizard.
function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <Navigate to="/today" replace />;
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
