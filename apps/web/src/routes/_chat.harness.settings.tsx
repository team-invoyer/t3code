import { createFileRoute } from "@tanstack/react-router";

import { HarnessSettingsLiveProvider } from "../components/harness/settings/harnessSettingsClient";
import { HarnessSettingsPage } from "../components/harness/settings/HarnessSettingsPage";

export const Route = createFileRoute("/_chat/harness/settings")({
  component: HarnessSettingsRouteView,
});

function HarnessSettingsRouteView() {
  return (
    <HarnessSettingsLiveProvider>
      <HarnessSettingsPage />
    </HarnessSettingsLiveProvider>
  );
}
