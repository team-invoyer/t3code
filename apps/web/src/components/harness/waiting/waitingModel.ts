import type { ScopedThreadRef } from "@t3tools/contracts";
import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";

/** Ordered by what each item holds up: idle sessions first, setup last and outside the badge. */
const WAITING_GROUPS = ["coding", "shipping", "bookkeeping", "setup"] as const;
export type WaitingGroup = (typeof WAITING_GROUPS)[number];

export const WAITING_FILTERS = ["all", "gates", "questions", "hours", "setup"] as const;
export type WaitingFilter = (typeof WAITING_FILTERS)[number];

export type WaitingIcon =
  | "question"
  | "play"
  | "shield"
  | "pullRequest"
  | "clock"
  | "draft"
  | "task"
  | "lock"
  | "folder"
  | "branch";

/** Each item has one action; the owner's click is the only thing that runs it. */
export type WaitingAction =
  | { readonly type: "thread"; readonly label: string; readonly thread: ScopedThreadRef }
  | { readonly type: "route"; readonly label: string; readonly to: string }
  | { readonly type: "book"; readonly label: string; readonly card: HarnessOwnerCard }
  | { readonly type: "card"; readonly label: string; readonly card: HarnessOwnerCard }
  | { readonly type: "settings"; readonly label: string; readonly card: HarnessSettingsCard }
  /** Dismisses an owner notice. */
  | { readonly type: "notice"; readonly label: string; readonly id: string };

export interface WaitingItem {
  readonly id: string;
  readonly group: WaitingGroup;
  readonly filter: Exclude<WaitingFilter, "all"> | null;
  readonly icon: WaitingIcon;
  readonly ticket: string | null;
  readonly title: string;
  readonly detail: string | null;
  /** ISO time it started waiting; null when the source does not say. */
  readonly since: string | null;
  /** Sessions idle behind it: the age shows in warning colour. */
  readonly urgent: boolean;
  readonly action: WaitingAction;
  /** A notice whose main action opens its chat: its own Dismiss button removes it. */
  readonly dismissNotice?: string;
}

export function visibleWaitingItems(
  items: ReadonlyArray<WaitingItem>,
  filter: WaitingFilter,
): ReadonlyArray<WaitingItem> {
  const sorted = WAITING_GROUPS.flatMap((group) => items.filter((item) => item.group === group));
  return filter === "all" ? sorted : sorted.filter((item) => item.filter === filter);
}

export function waitingCounts(items: ReadonlyArray<WaitingItem>) {
  const counts: Record<WaitingFilter, number> = {
    all: items.length,
    gates: 0,
    questions: 0,
    hours: 0,
    setup: 0,
  };
  for (const item of items) if (item.filter !== null) counts[item.filter] += 1;
  const setup = items.filter((item) => item.group === "setup").length;
  const oldest = items.reduce<string | null>(
    (min, item) => (item.since !== null && (min === null || item.since < min) ? item.since : min),
    null,
  );
  return { counts, decisions: items.length - setup, setup, oldest };
}

/** What the server holds for this screen; thread requests and pull requests come from shells. */
export interface HarnessWaitingServerData {
  readonly cards: ReadonlyArray<HarnessOwnerCard>;
  readonly settings: ReadonlyArray<HarnessSettingsCard>;
  readonly items: ReadonlyArray<HarnessWaitingServerItem>;
  readonly actOnCard: (card: HarnessOwnerCard, action: HarnessCardAction) => Promise<void>;
  readonly approveSettings: (card: HarnessSettingsCard) => Promise<void>;
  readonly dismissNotice: (id: string) => Promise<void>;
}
