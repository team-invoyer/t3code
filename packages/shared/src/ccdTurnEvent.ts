import {
  CCD_TOOL_NAMES,
  CcdTurnEventResult,
  type CcdTurnEvent,
} from "@t3tools/contracts/harnessCcd";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const CCD_NAMES: ReadonlySet<string> = new Set(Object.values(CCD_TOOL_NAMES));
const decodeResult = Schema.decodeUnknownOption(CcdTurnEventResult);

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

interface ToolItemLike {
  readonly type: string;
  readonly toolName?: string | null;
  readonly output?: unknown;
}

/** The `ccd_*` event of a completed tool item, or undefined for any other item. */
export function ccdTurnEventOf(item: ToolItemLike): CcdTurnEvent | undefined {
  if (item.type !== "dynamic_tool" || item.toolName == null || !CCD_NAMES.has(item.toolName)) {
    return undefined;
  }
  return eventOf(item.output);
}
