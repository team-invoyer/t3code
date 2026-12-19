import { createFileRoute } from "@tanstack/react-router";

import { ServersPage } from "../components/harness/servers/ServersPage";

export const Route = createFileRoute("/_chat/servers")({
  component: ServersPage,
});
