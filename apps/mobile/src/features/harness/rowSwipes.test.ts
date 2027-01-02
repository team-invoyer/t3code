import { expect, it } from "vite-plus/test";

import { makeRowSwipes } from "./rowSwipes";

const row = () => {
  const closes: true[] = [];
  return { closes, close: () => void closes.push(true) };
};

it("does not press what a swipe began on", () => {
  const swipes = makeRowSwipes();
  const pressed: string[] = [];
  swipes.touch();
  swipes.willOpen(row());
  swipes.press(() => pressed.push("after a swipe"));
  expect(pressed).toEqual([]);

  swipes.touch();
  swipes.press(() => pressed.push("a tap"));
  expect(pressed).toEqual(["a tap"]);
});

it("takes a press that comes without a touch, after a swipe that pressed nothing", () => {
  const swipes = makeRowSwipes();
  const pressed: string[] = [];
  swipes.touch();
  swipes.willOpen(row());
  swipes.press(() => pressed.push("the swipe's own"));
  swipes.press(() => pressed.push("a screen reader's"));
  expect(pressed).toEqual(["a screen reader's"]);
});

it("closes the open row when another one opens", () => {
  const swipes = makeRowSwipes();
  const [first, second] = [row(), row()];
  swipes.willOpen(first);
  // It says so again when it snaps open.
  swipes.willOpen(first);
  expect(first.closes).toHaveLength(0);
  swipes.willOpen(second);
  expect([first.closes.length, second.closes.length]).toEqual([1, 0]);

  swipes.closed(second);
  swipes.willOpen(first);
  expect(second.closes).toHaveLength(0);
});
