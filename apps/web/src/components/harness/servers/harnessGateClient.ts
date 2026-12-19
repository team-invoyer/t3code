import type { HarnessGateHost, HarnessGateSnapshot } from "@t3tools/contracts/harnessGate";
import { createContext, useContext } from "react";

import type { HarnessDataState } from "../accounts/harnessAccountsClient";

export interface HarnessGateClient {
  readonly snapshot: HarnessDataState<HarnessGateSnapshot>;
  readonly distrust: (host: HarnessGateHost) => Promise<void>;
  readonly revokeSession: (threadId: string) => Promise<void>;
  /** The session's title for a log row, or null when the thread is gone. */
  readonly sessionTitle: (threadId: string) => string | null;
}

const notWired = () => Promise.reject(new Error("The gate is not served by this server yet."));

export const UNWIRED_GATE_CLIENT: HarnessGateClient = {
  snapshot: { kind: "unwired" },
  distrust: notWired,
  revokeSession: notWired,
  sessionTitle: () => null,
};

export const HarnessGateClientContext = createContext<HarnessGateClient>(UNWIRED_GATE_CLIENT);

export function useHarnessGateClient(): HarnessGateClient {
  return useContext(HarnessGateClientContext);
}
