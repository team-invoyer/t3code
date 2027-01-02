import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";

/**
 * An open question stands once: on the card under the conversation, or without one, like the second
 * of two, in its own row. The tool behind it says nothing that either of them does not.
 */
export function withoutOpenQuestion(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  onCard: RuntimeRequestId | null,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const isAsked =
    onCard !== null ||
    items.some(({ item }) => item.type === "user_input_request" && item.status === "waiting");
  if (!isAsked) return items;
  const isRepeated = ({ item }: OrchestrationV2ProjectedTurnItem) =>
    (item.type === "user_input_request" &&
      item.status === "waiting" &&
      item.requestId === onCard) ||
    (item.type === "dynamic_tool" &&
      item.toolName === "AskUserQuestion" &&
      item.status === "running");
  return items.some(isRepeated) ? items.filter((row) => !isRepeated(row)) : items;
}
