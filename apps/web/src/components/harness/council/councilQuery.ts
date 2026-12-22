import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { HARNESS_COUNCIL_WS_METHODS } from "@t3tools/contracts/harnessCouncil";

import { connectionAtomRuntime } from "../../../connection/runtime";

/** Read when the page opens, then rarely: a ticket gets a few reviews, and the answer can be large. */
export const councilReviewsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:council",
  tag: HARNESS_COUNCIL_WS_METHODS.list,
  refreshIntervalMs: 300_000,
});
