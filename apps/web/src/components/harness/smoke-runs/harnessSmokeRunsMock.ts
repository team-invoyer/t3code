import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { SmokeRun } from "./smokeRunsModel";

const thread = (id: string) => ({
  environmentId: EnvironmentId.make("mock-environment"),
  threadId: ThreadId.make(id),
});

/** Paper 13 Smoke runs, until smoke-gate records have a server source (parked). */
export const MOCK_SMOKE_RUNS: ReadonlyArray<SmokeRun> = [
  {
    run: "7c2e91a4",
    ticket: "INVOYER-021",
    note: "Workspaces, roles and companies",
    kind: "local",
    passed: 7,
    steps: 14,
    state: "waitsOnYou",
    stateNote: "Step 8",
    tree: "3f9a1c0e",
    thread: thread("mock-invoyer-021"),
  },
  {
    run: "d19f3b22",
    ticket: "ISM-071",
    note: "Typesense lesson search · deployed 14:02",
    kind: "production",
    passed: 6,
    steps: 6,
    state: "needsProdPass",
    stateNote: null,
    tree: "9b04c1aa",
    thread: thread("mock-ism-071"),
  },
  {
    run: "5f7a2c3d",
    ticket: "KAS-041",
    note: "Seller onboarding · code changed after step 4",
    kind: "local",
    passed: 4,
    steps: 11,
    state: "staleTree",
    stateNote: null,
    tree: "2e81f09d",
    thread: thread("mock-kas-041"),
  },
  {
    run: "c3b9e8a1",
    ticket: "NORD-120",
    note: "Module release matrix · paused at admin login",
    kind: "operational",
    passed: 2,
    steps: 6,
    state: "blocked",
    stateNote: "sign-in",
    tree: "e07a3b5c",
    thread: thread("mock-nord-120"),
  },
  {
    run: "a0c5e1f9",
    ticket: "ISM-130",
    note: "Sortable lesson table",
    kind: "local",
    passed: 9,
    steps: 9,
    state: "confirmed",
    stateNote: null,
    tree: "51d2e8b0",
    thread: thread("mock-ism-130"),
  },
  {
    run: "8e2d4f60",
    ticket: "BRC-2497",
    note: "Loreta chat widget · after deploy",
    kind: "production",
    passed: 5,
    steps: 5,
    state: "confirmed",
    stateNote: null,
    tree: "c4d0a719",
    thread: thread("mock-brc-2497"),
  },
];
