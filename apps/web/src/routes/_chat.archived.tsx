import { createFileRoute } from "@tanstack/react-router";

import { ArchivedScreen } from "../components/harness/tools/ArchivedScreen";

export const Route = createFileRoute("/_chat/archived")({
  component: ArchivedScreen,
});
