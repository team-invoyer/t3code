import { createFileRoute, redirect } from "@tanstack/react-router";

/** The address Testing runs had before. */
export const Route = createFileRoute("/_chat/smoke-runs/")({
  beforeLoad: () => {
    throw redirect({ to: "/testing-runs", replace: true });
  },
});
