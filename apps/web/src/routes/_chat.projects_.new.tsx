import { createFileRoute } from "@tanstack/react-router";

import { NewProjectScreen } from "../components/harness/projects/NewProjectScreen";

export const Route = createFileRoute("/_chat/projects_/new")({
  component: NewProjectScreen,
});
