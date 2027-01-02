import type { HarnessOpenAiAccount } from "@t3tools/contracts/harnessAccounts";
import { expect, it } from "vite-plus/test";

import { openAiStanding } from "./accounts.ts";

const NOW = 1_000;
const account = (
  windows: HarnessOpenAiAccount["windows"],
  state: HarnessOpenAiAccount["state"] = "signedIn",
): HarnessOpenAiAccount => ({ state, email: null, plan: null, windows });
const session = (utilization: number, resetsAt: number | null) =>
  ({ kind: "session", utilization, resetsAt }) as const;
const weekly = (utilization: number, resetsAt: number | null) =>
  ({ kind: "weekly", utilization, resetsAt }) as const;

it.each([
  ["signed out", account(null, "signedOut"), { state: "signedOut" }],
  ["both have room", account([session(0.4, 2_000), weekly(0.89, 9_000)]), { state: "room" }],
  ["one is nearly full", account([session(0.4, 2_000), weekly(0.9, 9_000)]), { state: "near" }],
  [
    "one is full",
    account([session(1, 2_000), weekly(0.2, 9_000)]),
    { state: "noRoom", until: 2_000 },
  ],
  // The week still holds it back when the 5 hours are over.
  [
    "both are full",
    account([session(1, 2_000), weekly(1, 9_000)]),
    { state: "noRoom", until: 9_000 },
  ],
  ["a full one has reset since", account([session(1, 900), weekly(0.2, 9_000)]), { state: "room" }],
  [
    "nobody says when",
    account([session(1, 2_000), weekly(1, null)]),
    { state: "noRoom", until: null },
  ],
  ["the limits are not known", account(null), { state: "room" }],
] as const)("the OpenAI account: %s", (_, shown, standing) => {
  expect(openAiStanding(shown, NOW)).toEqual(standing);
});
