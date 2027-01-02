import { createFileRoute, redirect } from "@tanstack/react-router";

/** The address Usage had before. */
export const Route = createFileRoute("/_chat/harness/usage")({
  beforeLoad: () => {
    throw redirect({ to: "/usage", replace: true });
  },
});
