import { createFileRoute } from "@tanstack/react-router";

import { RunPreviewScreen } from "../components/harness/tools/RunPreviewScreen";

export const Route = createFileRoute("/_chat/run-preview")({
  component: RunPreviewScreen,
});
