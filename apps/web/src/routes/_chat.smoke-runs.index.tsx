import { createFileRoute } from "@tanstack/react-router";

import { SmokeRunsPage } from "../components/harness/smoke-runs/SmokeRunsPage";

export const Route = createFileRoute("/_chat/smoke-runs/")({
  component: SmokeRunsPage,
});
