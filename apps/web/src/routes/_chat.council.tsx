import { createFileRoute } from "@tanstack/react-router";

import { CouncilPage } from "../components/harness/council/CouncilPage";

export const Route = createFileRoute("/_chat/council")({
  component: CouncilPage,
});
