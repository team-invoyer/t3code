import type { ChatAtStep } from "@t3tools/client-runtime/harness/next-steps";
import {
  type WaitingItem,
  waitingItems,
  type WaitingSource,
} from "@t3tools/client-runtime/harness/waiting-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

type Held = Pick<WaitingSource, "items" | "cards" | "settings"> &
  Partial<Pick<WaitingSource, "computer">>;

/** What waits beside the chats' own next steps, on this computer and on the `others`. */
export function useWaitingItems(
  { items, cards, settings, computer = "" }: Held,
  waiting: ReadonlyArray<ChatAtStep>,
  environmentId: EnvironmentId | null,
  others: ReadonlyArray<WaitingSource> = [],
): ReadonlyArray<WaitingItem> {
  const m = useMessages();
  const shells = useQuietThreadShells();
  const here = environmentId === null ? [] : [{ environmentId, computer, items, cards, settings }];
  const sources = [...here, ...others];
  return waitingItems({ sources, waiting, shells }, m);
}
