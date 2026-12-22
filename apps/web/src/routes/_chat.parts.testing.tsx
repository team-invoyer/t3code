import { createFileRoute } from "@tanstack/react-router";

import { PartsPage } from "../components/harness/parts/PartsScreen";

export const Route = createFileRoute("/_chat/parts/testing")({
  component: () => <PartsPage part="testing" />,
});
