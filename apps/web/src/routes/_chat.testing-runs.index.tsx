import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { TestsPage } from "../components/harness/tests/TestsPage";

export const Route = createFileRoute("/_chat/testing-runs/")({
  // A test whose ticket has no chat here opens on the page itself.
  validateSearch: ({
    computer,
    ticket,
  }: Record<string, unknown>): { computer?: EnvironmentId; ticket?: string } =>
    typeof computer === "string" && computer !== "" && typeof ticket === "string"
      ? { computer: EnvironmentId.make(computer), ticket }
      : {},
  component: TestsPage,
});
