import { MessageId } from "@t3tools/contracts/baseSchemas";
import { CCD_WRAP_UP_MESSAGE_ID_PREFIX, type CcdTurnEvent } from "@t3tools/contracts/harnessCcd";
import { ccdTurnEventOf } from "@t3tools/shared/ccdTurnEvent";

/** A wrap-up click's message id: the prefix tells the server it was a click, not typed text. */
export function wrapUpReplyMessageId(unique: string): MessageId {
  return MessageId.make(`${CCD_WRAP_UP_MESSAGE_ID_PREFIX}${unique}`);
}

type Plan = Extract<CcdTurnEvent, { readonly type: "turn.plan" }>;
type WrapUp = Extract<CcdTurnEvent, { readonly type: "turn.wrapUp" }>;

interface TurnItemLike {
  readonly type: string;
  readonly ordinal: number;
  readonly toolName?: string | null;
  readonly output?: unknown;
}

/** The latest plan, while it belongs to the current exchange or has items its wrap-up left open. */
export function pinnedPlan(rows: ReadonlyArray<{ readonly item: TurnItemLike }>): Plan | null {
  const users: Array<number> = [];
  const wrapUps: Array<{ event: WrapUp; ordinal: number }> = [];
  let plan: { event: Plan; ordinal: number } | null = null;
  for (const { item } of rows) {
    if (item.type === "user_message") {
      users.push(item.ordinal);
      continue;
    }
    const event = ccdTurnEventOf(item);
    if (event?.type === "turn.plan" && (plan === null || item.ordinal > plan.ordinal)) {
      plan = { event, ordinal: item.ordinal };
    } else if (event?.type === "turn.wrapUp") {
      wrapUps.push({ event, ordinal: item.ordinal });
    }
  }
  if (plan === null) return null;
  const { event, ordinal: planned } = plan;
  const nextUser = Math.min(...users.filter((ordinal) => ordinal > planned));
  const wrapUp = wrapUps
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .findLast(({ ordinal }) => ordinal > planned && ordinal < nextUser);
  // A wrap-up finishes the plan, as in Claude Code desktop, unless the work waits on the owner.
  const items =
    wrapUp === undefined || wrapUp.event.blocked === true
      ? event.items
      : event.items.map((item) => ({ ...item, status: "completed" as const }));
  return planned > Math.max(...users) || items.some((item) => item.status !== "completed")
    ? { ...event, items }
    : null;
}
