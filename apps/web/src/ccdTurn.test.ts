import { CCD_TOOL_NAMES, CCD_WRAP_UP_MESSAGE_ID_PREFIX } from "@t3tools/contracts/harnessCcd";
import { describe, expect, it } from "vite-plus/test";

import { ccdTurnEventOf, deriveCcdTurnState, wrapUpReplyMessageId } from "./ccdTurn";

const tool = (ordinal: number, toolName: string, output: unknown) => ({
  item: { id: `item-${ordinal}`, type: "dynamic_tool", ordinal, toolName, output },
});
const user = (ordinal: number) => ({
  item: { id: `user-${ordinal}`, type: "user_message", ordinal },
});
const result = (event: object) => ({ ok: true, event });
const plan = (status: "pending" | "completed") =>
  result({ type: "turn.plan", items: [{ content: "Write tests", status }] });
const wrapUp = (recap: string, blocked?: boolean) =>
  result({ type: "turn.wrapUp", recap, ask: "Merge it?", actions: [{ label: "Merge" }], blocked });

describe("ccdTurnEventOf", () => {
  it("reads the event from each shape a tool result arrives in", () => {
    const chapter = result({ type: "turn.chapter", title: "Testing" });
    const text = JSON.stringify(chapter);
    for (const output of [
      chapter,
      text,
      [{ type: "text", text }],
      { content: [{ type: "text", text }] },
      { structuredContent: chapter, content: [{ type: "text", text: "ignored" }] },
    ]) {
      expect(ccdTurnEventOf(tool(1, CCD_TOOL_NAMES.markChapter, output).item)).toEqual({
        type: "turn.chapter",
        title: "Testing",
      });
    }
  });

  it("ignores other tools, refusals and unknown shapes", () => {
    const chapter = result({ type: "turn.chapter", title: "Testing" });
    expect(ccdTurnEventOf(tool(1, "mcp__t3__send_to_user", chapter).item)).toBeUndefined();
    expect(
      ccdTurnEventOf(tool(1, CCD_TOOL_NAMES.markChapter, { ...chapter, ok: false }).item),
    ).toBeUndefined();
    expect(ccdTurnEventOf(tool(1, CCD_TOOL_NAMES.markChapter, "not json").item)).toBeUndefined();
  });
});

describe("deriveCcdTurnState", () => {
  it("pins the latest plan and shows the latest wrap-up until the owner replies", () => {
    const rows = [
      tool(1, CCD_TOOL_NAMES.updatePlan, plan("pending")),
      tool(3, CCD_TOOL_NAMES.wrapUp, wrapUp("new")),
      tool(2, CCD_TOOL_NAMES.wrapUp, wrapUp("old")),
      tool(4, CCD_TOOL_NAMES.pushNotification, result({ type: "owner.notify", message: "Done" })),
    ];
    const state = deriveCcdTurnState(rows);
    expect(state.plan?.items).toHaveLength(1);
    expect(state.wrapUp).toMatchObject({ recap: "new", itemId: "item-3" });
    expect(deriveCcdTurnState([...rows, user(5)]).wrapUp).toBeNull();

    // An unfinished plan stays pinned after the reply; a finished one goes.
    expect(
      deriveCcdTurnState([tool(1, CCD_TOOL_NAMES.updatePlan, plan("pending")), user(2)]).plan,
    ).not.toBeNull();
    expect(
      deriveCcdTurnState([tool(1, CCD_TOOL_NAMES.updatePlan, plan("completed")), user(2)]).plan,
    ).toBeNull();
  });

  it("finishes the plan with the wrap-up that closes its exchange", () => {
    const planned = (ordinal: number) => tool(ordinal, CCD_TOOL_NAMES.updatePlan, plan("pending"));
    const wrapped = (ordinal: number, blocked?: boolean) =>
      tool(ordinal, CCD_TOOL_NAMES.wrapUp, wrapUp("recap", blocked));
    const status = (...rows: Parameters<typeof deriveCcdTurnState>[0][number][]) =>
      deriveCcdTurnState(rows).plan?.items[0]?.status ?? null;

    expect(status(planned(1), wrapped(2))).toBe("completed");
    expect(status(planned(1), wrapped(2), user(3))).toBeNull();
    // What a later exchange ends with does not reopen it.
    expect(status(planned(1), wrapped(2), user(3), wrapped(4, true))).toBeNull();

    // Work that waits on the owner is not finished; the exchange's last wrap-up decides.
    expect(status(planned(1), wrapped(2, true))).toBe("pending");
    expect(status(planned(1), wrapped(2, true), user(3))).toBe("pending");
    expect(status(planned(1), wrapped(2), wrapped(3, true))).toBe("pending");
    expect(status(planned(1), wrapped(2, true), wrapped(3))).toBe("completed");

    // A plan sent after the wrap-up is a new one, and another exchange's wrap-up is not this plan's.
    expect(status(planned(1), wrapped(2), planned(3))).toBe("pending");
    expect(status(planned(1), user(2), wrapped(3))).toBe("pending");
  });
});

it("marks a wrap-up click's message id with the server's prefix", () => {
  expect(wrapUpReplyMessageId("abc")).toBe(`${CCD_WRAP_UP_MESSAGE_ID_PREFIX}abc`);
});
