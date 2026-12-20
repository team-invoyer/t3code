import { createFileRoute, notFound } from "@tanstack/react-router";

import { SmokeRunPage } from "../components/harness/smoke/SmokeRunPage";
import { smokeRunFixture } from "../components/harness/smoke/smokeData";

export const Route = createFileRoute("/_chat/smoke-runs/$runId")({
  loader: ({ params }) => {
    const run = smokeRunFixture(params.runId);
    if (run === null) throw notFound();
    return { run };
  },
  component: SmokeRunRouteView,
});

function SmokeRunRouteView() {
  const { run } = Route.useLoaderData();
  return <SmokeRunPage run={run} />;
}
