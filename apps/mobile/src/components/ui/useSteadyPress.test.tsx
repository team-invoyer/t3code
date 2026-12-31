import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { useSteadyPress } from "./useSteadyPress";

afterEach(() => vi.useRealTimers());

function setup(first: string, { isCovered = false, count = 1 } = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const heard: Record<string, (state: string) => void> = {};
  const listen = (event: string, tell: (state: string) => void) => {
    heard[event] = tell;
    return () => delete heard[event];
  };
  const navigation = { isFocused: () => !isCovered, addListener: listen };
  const app = {
    currentState: "active",
    addEventListener: (event: string, tell: (state: string) => void) => ({
      remove: listen(event, tell),
    }),
  };
  let y = 700;
  let pressed = 0;
  let now = 0;
  let looks = 0;
  let button: ReturnType<typeof useSteadyPress>;
  function Probe({ answers }: { readonly answers: string }) {
    button = useSteadyPress(answers, () => (pressed += 1), { navigation, app });
    return (
      <i
        ref={(drawn) => {
          button.ref.current = drawn && {
            getBoundingClientRect: () => {
              looks += 1;
              return { x: 20, y, width: 300, height: 44 };
            },
          };
        }}
      />
    );
  }
  const begin = (agoMs = 0) => button.begin({ nativeEvent: { timestamp: now - agoMs } });
  const root = createRoot(document.createElement("div"));
  const draw = (answers: string) =>
    act(() =>
      root.render(
        Array.from({ length: count }, (_, place) => <Probe key={place} answers={answers} />),
      ),
    );
  draw(first);
  return {
    draw,
    pressed: () => pressed,
    /** How often a button was measured since the last time this was asked. */
    looks: () => {
      const since = looks;
      looks = 0;
      return since;
    },
    forget: () => button.forget(),
    /** The app comes to it so long after the finger did. */
    begin,
    end: () => button.press(),
    tap: () => {
      begin();
      button.press();
    },
    moveTo: (next: number) => {
      y = next;
    },
    wait: (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    },
    hear: (event: "focus" | "blur" | "change", state = "") => heard[event]?.(state),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("answers no tap that was meant for what stood there before", () => {
  using button = setup("question 1");
  button.wait(230);
  button.tap();
  // It began too early, however long the finger stays.
  button.wait(300);
  button.begin();
  button.wait(2_000);
  button.end();
  expect(button.pressed()).toBe(0);
  button.tap();
  expect(button.pressed()).toBe(1);
});

it("answers a while after it moved, not at once", () => {
  using button = setup("question 1");
  button.wait(1_000);
  button.moveTo(500);
  button.wait(200);
  button.tap();
  expect(button.pressed()).toBe(0);
  button.wait(700);
  button.tap();
  expect(button.pressed()).toBe(1);
});

it("starts anew with another question, and lets no press go over to it", () => {
  using button = setup("question 1");
  button.wait(1_000);
  button.begin();
  button.draw("question 2");
  button.end();
  button.tap();
  expect(button.pressed()).toBe(0);
  button.wait(800);
  button.tap();
  expect(button.pressed()).toBe(1);
});

it("starts anew when a sheet over it goes, and when the app comes back", () => {
  using button = setup("question 1");
  button.wait(1_000);
  button.hear("blur");
  button.wait(5_000);
  button.hear("focus");
  button.tap();
  button.wait(1_000);
  button.hear("change", "background");
  button.wait(5_000);
  button.hear("change", "active");
  button.tap();
  expect(button.pressed()).toBe(0);
  button.wait(800);
  button.tap();
  expect(button.pressed()).toBe(1);
});

it("answers a screen reader once it was in sight, also when it has just moved", () => {
  using button = setup("question 1");
  button.end();
  expect(button.pressed()).toBe(0);
  button.wait(900);
  button.moveTo(500);
  button.end();
  expect(button.pressed()).toBe(1);
});

it("forgets a finger that slid off, so a screen reader's press goes by itself", () => {
  using button = setup("question 1");
  button.wait(1_000);
  button.begin();
  button.forget();
  button.draw("question 2");
  button.wait(1_000);
  button.end();
  expect(button.pressed()).toBe(1);
});

it("measures nothing while no button is in sight", () => {
  using button = setup("question 1", { isCovered: true });
  button.wait(5_000);
  expect(button.looks()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  button.hear("focus");
  button.wait(1_000);
  expect(button.looks()).toBeGreaterThan(5);
  button.hear("blur");
  button.wait(5_000);
  expect(button.looks()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("looks at all buttons together, and seldom once they stand still", () => {
  using buttons = setup("question 1", { count: 30 });
  expect(vi.getTimerCount()).toBe(1);
  buttons.wait(2_000);
  buttons.looks();
  buttons.wait(10_000);
  expect(buttons.looks()).toBeLessThanOrEqual(30 * 4 * 10);
  // Found moving, they are looked at often again: they answer soon after they stop.
  for (let y = 700; y > 0; y -= 10) {
    buttons.moveTo(y);
    buttons.wait(16);
  }
  buttons.wait(900);
  buttons.tap();
  expect(buttons.pressed()).toBe(1);
});

it("goes by when the finger came down, not by when the app came to it", () => {
  using button = setup("question 1");
  button.wait(900);
  button.begin(300);
  button.end();
  expect(button.pressed()).toBe(0);
  button.begin();
  button.end();
  expect(button.pressed()).toBe(1);
});
