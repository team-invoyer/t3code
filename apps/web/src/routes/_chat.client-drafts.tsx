import { createFileRoute } from "@tanstack/react-router";

import { ClientDraftsScreen } from "../components/harness/tools/ClientDraftsScreen";

export const Route = createFileRoute("/_chat/client-drafts")({
  component: ClientDraftsScreen,
});
