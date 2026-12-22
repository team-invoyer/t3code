import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { HARNESS_GATE_WS_METHODS } from "@t3tools/contracts/harnessGate";

import { connectionAtomRuntime } from "../../../connection/runtime";

/** Read when the page opens and every minute while it is open. */
export const rulesReportQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:rules-report",
  tag: HARNESS_GATE_WS_METHODS.report,
  refreshIntervalMs: 60_000,
});
