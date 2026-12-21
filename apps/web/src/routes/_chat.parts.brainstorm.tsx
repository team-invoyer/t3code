import { createFileRoute } from "@tanstack/react-router";

import { PartsPage } from "../components/harness/parts/PartsScreen";

export const Route = createFileRoute("/_chat/parts/brainstorm")({
  component: () => <PartsPage part="brainstorm" />,
});
