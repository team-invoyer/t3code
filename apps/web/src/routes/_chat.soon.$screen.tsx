import { createFileRoute, notFound } from "@tanstack/react-router";

import { HarnessComingSoonPage } from "../components/harness/shell/HarnessComingSoonPage";
import { isHarnessPlaceholderScreen } from "../components/harness/shell/harnessNav";

export const Route = createFileRoute("/_chat/soon/$screen")({
  loader: ({ params }) => {
    if (!isHarnessPlaceholderScreen(params.screen)) throw notFound();
    return { screen: params.screen };
  },
  component: SoonRouteView,
});

function SoonRouteView() {
  const { screen } = Route.useLoaderData();
  return <HarnessComingSoonPage screen={screen} />;
}
