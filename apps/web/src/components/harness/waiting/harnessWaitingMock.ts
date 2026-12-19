// oxlint-disable t3code/no-untranslated-copy -- mock server data until the U12 RPCs are wired; real text comes from the server
import type { ScopedThreadRef } from "@t3tools/contracts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
} from "@t3tools/contracts/harnessWaiting";
import { useGT } from "gt-react";
import { useState } from "react";

import type { WaitingItem } from "./waitingModel";

/**
 * Stand-in for the `harnessWaiting.*` RPCs until the coordinator wires them (U12 plan): owner
 * cards and settings cards have handlers already; parked batches, smoke sign-offs, PR reviews and
 * setup chores have no server source yet. Same shape the wired atoms will return.
 */
export interface HarnessWaitingServerData {
  readonly cards: ReadonlyArray<HarnessOwnerCard>;
  readonly settings: ReadonlyArray<HarnessSettingsCard>;
  /** Items with no server source yet (parked batches, sign-offs, setup chores). */
  readonly items: ReadonlyArray<WaitingItem>;
  readonly actOnCard: (id: string, action: HarnessCardAction) => Promise<void>;
  readonly approveSettings: (card: HarnessSettingsCard) => Promise<void>;
}

const minutesAgo = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString();

const mockThread = (id: string): ScopedThreadRef => ({
  environmentId: EnvironmentId.make("mock-environment"),
  threadId: ThreadId.make(id),
});

export const MOCK_WAITING_CARDS: ReadonlyArray<HarnessOwnerCard> = [
  {
    id: "card-brc-2497-time",
    threadId: "mock-thread-brc-2497",
    ticketCode: "BRC-2497",
    createdAt: "2026-12-18T15:10:00.000Z",
    proposal: {
      kind: "timeEntry",
      hours: 1.5,
      description: "Verified the chat widget end to end after the deploy.",
      chain: "expert 2.8h × 0.54 = 1.5h",
      runningTotal: "2.5 of 3.0h quoted",
    },
  },
];

export const MOCK_SETTINGS_CARDS: ReadonlyArray<HarnessSettingsCard> = [
  {
    folder: "~/Code/akm-mobile",
    sources: [
      {
        path: "~/Code/akm-mobile/.claude/settings.json",
        text: '{\n  "permissions": { "allow": ["Bash(pnpm test:*)"] }\n}',
      },
    ],
    seen: "mock-seen",
    threadIds: ["mock-thread-akm-u3"],
  },
];

function mockItems(now: number, gt: ReturnType<typeof useGT>): ReadonlyArray<WaitingItem> {
  return [
    {
      id: "mock:parked:KAS-042",
      group: "coding",
      filter: "questions",
      icon: "question",
      ticket: "KAS-042",
      title: "7 parked questions",
      detail: "U3 checkout, U5 account · each has a pick",
      since: minutesAgo(now, 42),
      urgent: true,
      action: { type: "thread", label: gt`Open in chat`, thread: mockThread("mock-kas-042") },
    },
    {
      id: "mock:start:NORD-121",
      group: "coding",
      filter: "gates",
      icon: "play",
      ticket: "NORD-121",
      title: "Start coding · 3 units ready",
      detail: "plan approved · U1–U3",
      since: minutesAgo(now, 5),
      urgent: false,
      action: { type: "thread", label: gt`Open to start`, thread: mockThread("mock-nord-121") },
    },
    {
      id: "mock:smoke:INVOYER-021",
      group: "shipping",
      filter: "gates",
      icon: "shield",
      ticket: "INVOYER-021",
      title: "Smoke passed 14 of 14 · confirm to unlock push",
      detail: "tree 3f9a1c0e · 2 fixes logged",
      since: minutesAgo(now, 12),
      urgent: false,
      action: { type: "route", label: gt`Open packet`, to: "/smoke-runs" },
    },
    {
      id: "mock:pr:ISM-130",
      group: "shipping",
      filter: "gates",
      icon: "pullRequest",
      ticket: "ISM-130",
      title: "Pull request waits for your review",
      detail: "#48 · CI green · merge deploys production",
      since: minutesAgo(now, 180),
      urgent: false,
      action: { type: "thread", label: gt`Review PR`, thread: mockThread("mock-ism-130") },
    },
    {
      id: "mock:signin:NORD-120",
      group: "setup",
      filter: "setup",
      icon: "lock",
      ticket: "NORD-120",
      title: "Sign in to megashop9 admin",
      detail: "1Password has no match · e2e paused at step 3",
      since: minutesAgo(now, 8),
      urgent: false,
      action: { type: "thread", label: gt`Open Chrome`, thread: mockThread("mock-nord-120") },
    },
  ];
}

export function useHarnessWaitingServerData(): HarnessWaitingServerData {
  const gt = useGT();
  const [now] = useState(() => Date.now());
  const [cards, setCards] = useState(MOCK_WAITING_CARDS);
  const [settings, setSettings] = useState(MOCK_SETTINGS_CARDS);
  return {
    cards,
    settings,
    items: mockItems(now, gt),
    actOnCard: async (id) => setCards((list) => list.filter((card) => card.id !== id)),
    approveSettings: async (card) =>
      setSettings((list) => list.filter((entry) => entry.folder !== card.folder)),
  };
}
