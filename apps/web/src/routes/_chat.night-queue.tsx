import { createFileRoute } from "@tanstack/react-router";

import { NightQueueScreen } from "../components/harness/tools/NightQueueScreen";

export const Route = createFileRoute("/_chat/night-queue")({
  component: NightQueueScreen,
});
