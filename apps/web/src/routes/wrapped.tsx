import { createFileRoute, redirect } from "@tanstack/react-router";

import { WrappedPage } from "../components/wrapped/WrappedPage";
import { markWrappedOpened } from "../state/wrappedNotice";

export const Route = createFileRoute("/wrapped")({
  // Resolver does not offer T3 Code's yearly recap.
  beforeLoad: () => {
    throw redirect({ to: "/today", replace: true });
  },
  onEnter: markWrappedOpened,
  component: WrappedPage,
});
