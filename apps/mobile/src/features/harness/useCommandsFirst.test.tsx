import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useCommandsFirst } from "./useCommandsFirst";

async function setup(count: number) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let now = 0;
  let answered = 0;
  let scrolled = 0;
  let current: ReturnType<typeof useCommandsFirst>;
  function Probe() {
    current = useCommandsFirst(count, { now: () => now, toEnd: () => (scrolled += 1) });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return {
    /** Presses "Put it live" this long after what happened before; true when it went out. */
    press: (after = 2_000) => {
      now += after;
      const before = answered;
      act(() => current.press(() => (answered += 1)));
      return answered > before;
    },
    show: () => act(() => current.show()),
    draw: (size: Parameters<typeof current.drawn>[0]) => act(() => current.drawn(size)),
    now: () => ({ open: current.open, scrolled }),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("answers at once without commands, or when all of them are in sight", async () => {
  await using none = await setup(0);
  expect(none.press()).toBe(true);
  await using three = await setup(3);
  three.draw({ height: 90, content: 90 });
  expect(three.now().open).toBe(true);
  expect(three.press()).toBe(true);
});

it("shows folded commands first, and a double tap is no answer to them", async () => {
  await using screen = await setup(5);
  screen.draw({ height: 90, content: 90 });
  expect(screen.now().open).toBe(false);
  expect(screen.press()).toBe(false);
  expect(screen.now().open).toBe(true);
  screen.draw({ content: 150 });
  screen.draw({ height: 150 });
  expect(screen.press(200)).toBe(false);
  expect(screen.press()).toBe(true);
  expect(screen.now().scrolled).toBe(0);
});

it("goes to the end of a list that is higher than its place before it answers", async () => {
  await using screen = await setup(12);
  screen.draw({ height: 90, content: 90 });
  screen.show();
  // The folded list was in sight to its end. The open one is not, also while only its place is known.
  screen.draw({ height: 300 });
  expect(screen.press()).toBe(false);
  await using long = await setup(12);
  long.show();
  long.draw({ height: 300, content: 700 });
  expect(long.press()).toBe(false);
  expect(long.now().scrolled).toBe(1);
  expect(long.press(200)).toBe(false);
  expect(long.press()).toBe(true);
});

it("knows that the owner scrolled there without help", async () => {
  await using screen = await setup(12);
  screen.show();
  screen.draw({ height: 300, content: 700 });
  screen.draw({ offset: 200 });
  screen.draw({ offset: 399.6 });
  screen.draw({ offset: 0 });
  expect(screen.press()).toBe(true);
  expect(screen.now().scrolled).toBe(0);
});
