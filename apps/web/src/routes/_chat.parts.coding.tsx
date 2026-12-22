import { createFileRoute } from "@tanstack/react-router";

import { PartsPage } from "../components/harness/parts/PartsScreen";

export const Route = createFileRoute("/_chat/parts/coding")({
  component: () => <PartsPage part="coding" />,
});
