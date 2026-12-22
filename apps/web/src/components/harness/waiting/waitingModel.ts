import type { ScopedThreadRef } from "@t3tools/contracts";
import type {
  HarnessCardAction,
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";

/** What waits beside the chats; none of it holds a chat up, so none is in the badge. */
export const WAITING_GROUPS = ["bookkeeping", "setup"] as const;
export type WaitingGroup = (typeof WAITING_GROUPS)[number];

export const WAITING_FILTERS = ["all", "chats", "bookkeeping", "setup"] as const;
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
  readonly icon: WaitingIcon;
  readonly ticket: string | null;
  readonly title: string;
  readonly detail: string | null;
  /** ISO time it started waiting; null when the source does not say. */
  readonly since: string | null;
  readonly action: WaitingAction;
  /** A notice whose main action opens its chat: its own Dismiss button removes it. */
  readonly dismissNotice?: string;
}

/** What the server holds for this screen beside the chats' next steps. */
export interface HarnessWaitingServerData {
  readonly cards: ReadonlyArray<HarnessOwnerCard>;
  readonly settings: ReadonlyArray<HarnessSettingsCard>;
  readonly items: ReadonlyArray<HarnessWaitingServerItem>;
  readonly actOnCard: (card: HarnessOwnerCard, action: HarnessCardAction) => Promise<void>;
  readonly approveSettings: (card: HarnessSettingsCard) => Promise<void>;
  readonly dismissNotice: (id: string) => Promise<void>;
}
