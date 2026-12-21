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
  /** The latest plan, while it belongs to the current exchange or still has open items. */
  readonly plan: Of<"turn.plan"> | null;
  /** The latest wrap-up card, until the owner sends anything after it. */
  readonly wrapUp: (Of<"turn.wrapUp"> & { readonly itemId: string }) | null;
  readonly notices: ReadonlyArray<{ readonly itemId: string; readonly message: string }>;
}

export function deriveCcdTurnState(
  rows: ReadonlyArray<{ readonly item: TurnItemLike }>,
): CcdTurnState {
  let lastUser = Number.NEGATIVE_INFINITY;
  let plan: { event: Of<"turn.plan">; ordinal: number } | null = null;
  let wrapUp: { event: Of<"turn.wrapUp">; ordinal: number; itemId: string } | null = null;
  const notices: Array<{ itemId: string; message: string }> = [];
  for (const { item } of rows) {
    if (item.type === "user_message") {
      lastUser = Math.max(lastUser, item.ordinal);
      continue;
    }
    const event = ccdTurnEventOf(item);
    if (event?.type === "turn.plan" && (plan === null || item.ordinal > plan.ordinal)) {
      plan = { event, ordinal: item.ordinal };
    } else if (
      event?.type === "turn.wrapUp" &&
      (wrapUp === null || item.ordinal > wrapUp.ordinal)
    ) {
      wrapUp = { event, ordinal: item.ordinal, itemId: item.id };
    } else if (event?.type === "owner.notify") {
      notices.push({ itemId: item.id, message: event.message });
    }
  }
  const planOpen =
    plan !== null &&
    (plan.ordinal > lastUser || plan.event.items.some((entry) => entry.status !== "completed"));
  return {
    plan: planOpen && plan !== null ? plan.event : null,
    wrapUp:
      wrapUp !== null && wrapUp.ordinal > lastUser
        ? { ...wrapUp.event, itemId: wrapUp.itemId }
        : null,
    notices,
  };
}
