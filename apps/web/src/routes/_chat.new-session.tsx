import { createFileRoute } from "@tanstack/react-router";

import { NewSessionScreen } from "../components/harness/new-session/NewSessionScreen";

export const Route = createFileRoute("/_chat/new-session")({
  validateSearch: (search: Record<string, unknown>): { code?: string } =>
    typeof search.code === "string" ? { code: search.code } : {},
  component: NewSessionRoute,
});

function NewSessionRoute() {
  const { code } = Route.useSearch();
  return <NewSessionScreen initialCode={code} />;
}
