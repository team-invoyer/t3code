import { createFileRoute } from "@tanstack/react-router";

import { AccountsPage } from "../components/harness/accounts/AccountsPage";

export const Route = createFileRoute("/_chat/accounts")({
  component: AccountsPage,
});
