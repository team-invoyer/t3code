// oxlint-disable t3code/no-untranslated-copy -- mock server data until the U12 RPCs are wired; real text comes from the server
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";

/**
 * Stand-in for the unit board's merged-and-idle units: board units carry no thread id yet,
 * so the ready-to-archive strip cannot name real threads.
 */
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
