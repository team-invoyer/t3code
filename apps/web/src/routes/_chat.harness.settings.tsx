import { createFileRoute } from "@tanstack/react-router";

import { HarnessSettingsPage } from "../components/harness/settings/HarnessSettingsPage";

export const Route = createFileRoute("/_chat/harness/settings")({
  component: HarnessSettingsPage,
});
