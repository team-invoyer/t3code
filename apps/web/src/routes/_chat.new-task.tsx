import { createFileRoute } from "@tanstack/react-router";

import { NewTaskScreen } from "../components/harness/new-session/NewTaskScreen";

export const Route = createFileRoute("/_chat/new-task")({
  component: NewTaskScreen,
});
