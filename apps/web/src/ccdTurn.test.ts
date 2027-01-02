import { wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import { CCD_TOOL_NAMES, CCD_WRAP_UP_MESSAGE_ID_PREFIX } from "@t3tools/contracts/harnessCcd";
import { ccdTurnEventOf } from "@t3tools/shared/ccdTurnEvent";
import { describe, expect, it } from "vite-plus/test";

import { pinnedPlan } from "./ccdTurn";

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

describe("pinnedPlan", () => {
  it("pins the latest plan; a finished one goes with the owner's next message", () => {
    const planned = tool(1, CCD_TOOL_NAMES.updatePlan, plan("pending"));
    const notified = result({ type: "owner.notify", message: "Done" });
    expect(
      pinnedPlan([planned, tool(4, CCD_TOOL_NAMES.pushNotification, notified)])?.items,
    ).toHaveLength(1);
    expect(pinnedPlan([planned, user(2)])).not.toBeNull();
    expect(pinnedPlan([tool(1, CCD_TOOL_NAMES.updatePlan, plan("completed")), user(2)])).toBeNull();
    expect(pinnedPlan([user(1)])).toBeNull();
  });

  it("a wrap-up checks off the last step, and none the agent did not begin", () => {
    const planned = (
      ordinal: number,
      ...statuses: Array<"pending" | "in_progress" | "completed">
    ) =>
      tool(
        ordinal,
        CCD_TOOL_NAMES.updatePlan,
        result({
          type: "turn.plan",
          items: statuses.map((status) => ({ content: "Write tests", status })),
        }),
      );
    const last = planned(1, "completed", "in_progress");
    const wrapped = (ordinal: number, blocked?: boolean) =>
      tool(ordinal, CCD_TOOL_NAMES.wrapUp, wrapUp("recap", blocked));
    const done = (goesOn: boolean, ...rows: Parameters<typeof pinnedPlan>[0][number][]) =>
      pinnedPlan(rows, goesOn)?.items.filter(({ status }) => status === "completed").length ?? null;

    expect(done(false, last, wrapped(2))).toBe(2);
    expect(done(false, last, wrapped(2), user(3))).toBeNull();
    // What a later exchange ends with does not reopen it.
    expect(done(false, last, wrapped(2), user(3), wrapped(4, true))).toBeNull();
    // Its own work, or a sub-session's, goes on.
    expect(done(true, last, wrapped(2))).toBe(1);

    const states = ["completed", "completed", "in_progress"] as const;
    const early = planned(1, ...states, ...Array<"pending">(5).fill("pending"));
    expect(done(false, early, wrapped(2))).toBe(2);
    expect(done(false, early, wrapped(2), user(3))).toBe(2);

    // Work that waits on the owner is not finished; the exchange's last wrap-up decides.
    expect(done(false, last, wrapped(2, true), user(3))).toBe(1);
    expect(done(false, last, wrapped(2), wrapped(3, true))).toBe(1);
    expect(done(false, last, wrapped(2, true), wrapped(3))).toBe(2);

    // A plan sent after the wrap-up is a new one, and another exchange's wrap-up is not this plan's.
    expect(done(false, last, wrapped(2), planned(3, "in_progress"))).toBe(0);
    expect(done(false, last, user(2), wrapped(3))).toBe(1);
  });
});

it("marks a wrap-up click's message id with the server's prefix", () => {
  expect(wrapUpReplyMessageId("abc")).toBe(`${CCD_WRAP_UP_MESSAGE_ID_PREFIX}abc`);
});
