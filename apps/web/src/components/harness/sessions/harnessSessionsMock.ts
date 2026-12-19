// oxlint-disable t3code/no-untranslated-copy -- mock server data until the U12 RPCs are wired; real text comes from the server
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import type { HarnessSessionAccounts } from "@t3tools/contracts/harnessSessions";

/**
 * Stand-in for `harnessSessions.accounts` (handler exists, wiring parked) and for the unit
 * board's merged-and-idle units (no RPC yet). Same shape the wired atoms will return.
 */
export const MOCK_SESSION_ACCOUNTS: HarnessSessionAccounts = {
  accounts: [
    { id: "main", label: "Main", reservedFor: null, fill: 0.88, status: "low" },
    { id: "acct-spare", label: "Spare", reservedFor: null, fill: 0.24, status: "usable" },
  ],
  placements: [],
};

export interface ReadyToArchive {
  readonly label: string;
  readonly threads: ReadonlyArray<ScopedThreadRef>;
}

const mockThread = (id: string): ScopedThreadRef => ({
  environmentId: EnvironmentId.make("mock-environment"),
  threadId: ThreadId.make(id),
});

export const MOCK_READY_TO_ARCHIVE: ReadonlyArray<ReadyToArchive> = [
  {
    label: "KAS-042 U0, U1, U2, U6",
    threads: ["u0", "u1", "u2", "u6"].map((unit) => mockThread(`mock-kas-042-${unit}`)),
  },
];
