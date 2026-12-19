import { createFileRoute } from "@tanstack/react-router";

import { UnitsBoardScreen } from "../components/harness/tools/UnitsBoardScreen";

export const Route = createFileRoute("/_chat/units")({
  component: UnitsBoardScreen,
});
