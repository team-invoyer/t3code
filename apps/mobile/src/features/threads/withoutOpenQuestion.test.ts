import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "vite-plus/test";

import { withoutOpenQuestion } from "./withoutOpenQuestion";

const row = (type: string, status: string, rest: object = {}) =>
  ({ item: { type, status, ...rest } }) as unknown as OrchestrationV2ProjectedTurnItem;
const question = (requestId: string, status = "waiting") =>
  row("user_input_request", status, { requestId });
const asking = row("dynamic_tool", "running", { toolName: "AskUserQuestion" });
const onCard = RuntimeRequestId.make("first");

it("leaves out the question that has the card, and shows it again once it is answered", () => {
  const command = row("command_execution", "waiting");
  const answered = question("before", "completed");
  const other = row("dynamic_tool", "running", { toolName: "WebFetch" });
  expect(
    withoutOpenQuestion([command, answered, other, asking, question("first")], onCard),
  ).toEqual([command, answered, other]);
  // The feed is built anew only for another list.
  const settled = [command, answered];
  expect(withoutOpenQuestion(settled, onCard)).toBe(settled);
});

it("keeps the row of an open question that has no card", () => {
  const second = question("second");
  expect(withoutOpenQuestion([question("first"), second], onCard)).toEqual([second]);
  // Once: the tool behind it has a row of its own.
  expect(withoutOpenQuestion([asking, second], null)).toEqual([second]);
  const notAskedYet = [asking];
  expect(withoutOpenQuestion(notAskedYet, null)).toBe(notAskedYet);
});
