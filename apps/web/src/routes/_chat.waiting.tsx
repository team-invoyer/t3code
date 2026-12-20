import { createFileRoute } from "@tanstack/react-router";

import { WaitingPage } from "../components/harness/waiting/WaitingPage";

export const Route = createFileRoute("/_chat/waiting")({
  component: WaitingPage,
});
