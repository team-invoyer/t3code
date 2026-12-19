import { createFileRoute } from "@tanstack/react-router";

import { ProjectsScreen } from "../components/harness/projects/ProjectsScreen";

export const Route = createFileRoute("/_chat/projects")({
  component: ProjectsScreen,
});
