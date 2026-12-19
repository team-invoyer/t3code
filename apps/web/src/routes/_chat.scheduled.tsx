import { createFileRoute } from "@tanstack/react-router";

import { ScheduledScreen } from "../components/harness/tools/ScheduledScreen";

export const Route = createFileRoute("/_chat/scheduled")({
  component: ScheduledScreen,
});
