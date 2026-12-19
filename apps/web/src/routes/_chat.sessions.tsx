import { createFileRoute } from "@tanstack/react-router";

import { SessionsPage } from "../components/harness/sessions/SessionsPage";

export const Route = createFileRoute("/_chat/sessions")({
  component: SessionsPage,
});
