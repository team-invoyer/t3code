import { createFileRoute } from "@tanstack/react-router";

import { TodayPage } from "../components/harness/today/TodayPage";

export const Route = createFileRoute("/_chat/today")({
  component: TodayPage,
});
