import { MessageId } from "@t3tools/contracts";
import {
  CCD_TOOL_NAMES,
  CCD_WRAP_UP_MESSAGE_ID_PREFIX,
  CcdTurnEventResult,
  type CcdTurnEvent,
} from "@t3tools/contracts/harnessCcd";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** A wrap-up click's message id: the prefix tells the server it was a click, not typed text. */
export function wrapUpReplyMessageId(unique: string): MessageId {
  return MessageId.make(`${CCD_WRAP_UP_MESSAGE_ID_PREFIX}${unique}`);
}

const CCD_NAMES: ReadonlySet<string> = new Set(Object.values(CCD_TOOL_NAMES));
const decodeResult = Schema.decodeUnknownOption(CcdTurnEventResult);

type Of<T extends CcdTurnEvent["type"]> = Extract<CcdTurnEvent, { readonly type: T }>;

/** The event a `ccd_*` display tool answered, wherever the provider put it in the result. */
function eventOf(value: unknown, depth = 0): CcdTurnEvent | undefined {
  if (depth > 4 || value == null) return undefined;
  if (typeof value === "string") {
    try {
      return eventOf(JSON.parse(value), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(value)) {
    for (const block of value) {
      const text = typeof block === "object" && block !== null ? Reflect.get(block, "text") : block;
      const found = eventOf(text, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value !== "object") return undefined;
  const decoded = decodeResult(value);
  if (Option.isSome(decoded)) return decoded.value.ok ? decoded.value.event : undefined;
  return (
    eventOf(Reflect.get(value, "structuredContent"), depth + 1) ??
    eventOf(Reflect.get(value, "content"), depth + 1)
  );
}

interface TurnItemLike {
  readonly id: string;
  readonly type: string;
  readonly ordinal: number;
  readonly toolName?: string | null;
  readonly output?: unknown;
}

/** The `ccd_*` event of a completed tool item, or undefined for any other item. */
export function ccdTurnEventOf(item: TurnItemLike): CcdTurnEvent | undefined {
  if (item.type !== "dynamic_tool" || item.toolName == null || !CCD_NAMES.has(item.toolName)) {
    return undefined;
  }
  return eventOf(item.output);
}

export interface CcdTurnState {
  /** The latest plan, while it belongs to the current exchange or has items its wrap-up left open. */
  readonly plan: Of<"turn.plan"> | null;
  /** The latest wrap-up card, until the owner sends anything after it. */
  readonly wrapUp: (Of<"turn.wrapUp"> & { readonly itemId: string }) | null;
}

export function deriveCcdTurnState(
  rows: ReadonlyArray<{ readonly item: TurnItemLike }>,
): CcdTurnState {
  const users: Array<number> = [];
  const wrapUps: Array<{ event: Of<"turn.wrapUp">; ordinal: number; itemId: string }> = [];
  let plan: { event: Of<"turn.plan">; ordinal: number } | null = null;
  for (const { item } of rows) {
    if (item.type === "user_message") {
      users.push(item.ordinal);
      continue;
    }
    const event = ccdTurnEventOf(item);
    if (event?.type === "turn.plan" && (plan === null || item.ordinal > plan.ordinal)) {
      plan = { event, ordinal: item.ordinal };
    } else if (event?.type === "turn.wrapUp") {
      wrapUps.push({ event, ordinal: item.ordinal, itemId: item.id });
    }
  }
  wrapUps.sort((a, b) => a.ordinal - b.ordinal);
  /** The last wrap-up after `start`, before the owner's next message. */
  const wrapUpAfter = (start: number) => {
    const end = Math.min(...users.filter((ordinal) => ordinal > start));
    return wrapUps.findLast(({ ordinal }) => ordinal > start && ordinal < end);
  };
  const lastUser = Math.max(...users);
  const wrapUp = wrapUpAfter(lastUser);
  return {
    plan: plan === null ? null : shownPlan(plan, lastUser, wrapUpAfter(plan.ordinal)?.event),
    wrapUp: wrapUp === undefined ? null : { ...wrapUp.event, itemId: wrapUp.itemId },
  };
}

/** A wrap-up finishes the plan, as in Claude Code desktop, unless the work waits on the owner. */
function shownPlan(
  plan: { readonly event: Of<"turn.plan">; readonly ordinal: number },
  lastUser: number,
  wrapUp: Of<"turn.wrapUp"> | undefined,
): Of<"turn.plan"> | null {
  const items =
    wrapUp === undefined || wrapUp.blocked === true
      ? plan.event.items
      : plan.event.items.map((item) => ({ ...item, status: "completed" as const }));
  return plan.ordinal > lastUser || items.some((item) => item.status !== "completed")
    ? { ...plan.event, items }
    : null;
}
