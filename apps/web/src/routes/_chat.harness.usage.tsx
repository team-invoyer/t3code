import { createFileRoute } from "@tanstack/react-router";

import { HarnessUsagePage } from "../components/harness/usage/HarnessUsagePage";

export const Route = createFileRoute("/_chat/harness/usage")({
  component: HarnessUsagePage,
});
