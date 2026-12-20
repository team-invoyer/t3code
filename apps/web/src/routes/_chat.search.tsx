import { createFileRoute } from "@tanstack/react-router";

import { SearchScreen } from "../components/harness/tools/SearchScreen";

export const Route = createFileRoute("/_chat/search")({
  component: SearchScreen,
});
