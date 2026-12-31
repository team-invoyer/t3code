import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { commandsAsked, useCommandsFirst } from "./useCommandsFirst";

const LINE = 16;
const PAD = 8;
const LOOK = 500;

/** A list of commands, each wrapped to so many lines, in a place that shows `height` of it. */
async function setup(
  lines: ReadonlyArray<number>,
  height: number,
  { command = "bin/reload", inCard = false, startsFolded = false, startsCovered = false } = {},
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let now = 0;
  let answered = 0;
  const scrolls: number[] = [];
  let current: ReturnType<typeof useCommandsFirst>;
  const commands = lines.map(() => command);
  const heard: Record<string, (state: string) => void> = {};
  const listen = (event: string, tell: (state: string) => void) => {
    heard[event] = tell;
    return () => delete heard[event];
  };
  const screen = {
    navigation: { addListener: listen, isFocused: () => !startsCovered },
    app: {
      currentState: "active",
      addEventListener: (event: string, tell: (state: string) => void) => ({
        remove: listen(event, tell),
      }),
    },
  };
  function Probe({ isFolded }: { readonly isFolded: boolean }) {
    current = useCommandsFirst(commands, {
      now: () => now,
      scrollTo: (y) => scrolls.push(y),
      inCard,
      isFolded,
      screen,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const fold = (isFolded: boolean) => act(async () => root.render(<Probe isFolded={isFolded} />));
  await fold(startsFolded);
  const draw = (wrapped: ReadonlyArray<number>) =>
    act(() => {
      let top = 0;
      for (const [place, count] of wrapped.entries()) {
        current.row(place, { top, textTop: PAD });
        current.row(place, {
          lines: Array.from({ length: count }, (_, line) => ({ y: line * LINE, height: LINE })),
        });
        top += count * LINE + 2 * PAD;
      }
      current.list({ height });
    });
  return {
    draw,
    fold,
    hear: (event: "focus" | "blur" | "change", state = "") => act(() => heard[event]!(state)),
    /** Where the list starts in a card that scrolls as a whole. */
    place: (top: number) =>
      act(() => {
        current.list({ blockTop: top - 5 });
        current.list({ listTop: 5 });
      }),
    now: () => current,
    scrolls,
    scroll: (offset: number) => act(() => current.list({ offset })),
    more: () => act(() => current.more!()),
    /** Presses "Put it live" this long after what happened before; true when it went out. */
    press: (after = 0) => {
      now += after;
      const before = answered;
      act(() => current.press(() => (answered += 1)));
      return answered > before;
    },
    wait: (ms: number) => {
      now += ms;
    },
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("answers at once without commands, or when every line of them is in sight", async () => {
  await using none = await setup([], 0);
  expect(none.press()).toBe(true);
  await using three = await setup([1, 1, 1], 3 * 32);
  expect(three.press()).toBe(false);
  three.draw([1, 1, 1]);
  expect(three.now().more).toBeNull();
  expect(three.press()).toBe(true);
});

it("leads to the next line that was not on screen, until all of them were", async () => {
  await using screen = await setup([1, 1, 1, 1, 1, 1], 2 * 32);
  screen.draw([1, 1, 1, 1, 1, 1]);
  expect(screen.press(60_000)).toBe(false);
  // To the third command, with a little of what stands above it.
  expect(screen.scrolls).toEqual([2 * 32 + PAD - 20]);
  // Asked to scroll there is not there yet.
  expect(screen.press(60_000)).toBe(false);
  screen.scroll(2 * 32);
  // A double tap is no answer to what its first tap has just shown.
  expect(screen.press(100)).toBe(false);
  expect(screen.press(LOOK)).toBe(false);
  screen.scroll(4 * 32);
  expect(screen.press(LOOK)).toBe(true);
});

it("says that more stands below, and goes there a page at a time", async () => {
  await using screen = await setup([1, 1, 1, 1, 1, 1], 2 * 32);
  screen.draw([1, 1, 1, 1, 1, 1]);
  screen.more();
  expect(screen.scrolls).toEqual([2 * 32 - 20]);
  screen.scroll(4 * 32);
  expect(screen.now().more).toBeNull();
  // Going there is not looking at it.
  expect(screen.press(LOOK)).toBe(false);
  screen.scroll(0);
  expect(screen.now().more).not.toBeNull();
});

it("knows that the middle was skipped on the way to the end", async () => {
  await using screen = await setup([1, 1, 1, 1, 1, 1], 2 * 32);
  screen.draw([1, 1, 1, 1, 1, 1]);
  screen.scroll(2 * 32);
  screen.wait(100);
  screen.scroll(4 * 32);
  expect(screen.press(60_000)).toBe(false);
  expect(screen.scrolls).toEqual([2 * 32 + PAD - 20]);
});

it("counts each line of a long command, and lines that are wrapped anew", async () => {
  await using screen = await setup([8], 4 * LINE + PAD);
  screen.draw([8]);
  expect(screen.press(60_000)).toBe(false);
  screen.scroll(4 * LINE + PAD);
  expect(screen.press(LOOK)).toBe(true);
  // Larger text: other lines, and most of them were never seen like this.
  screen.draw([16]);
  expect(screen.press(60_000)).toBe(false);
});

it("goes by the card's own scrolling where the list stands in it", async () => {
  await using screen = await setup([1, 1], 100, { inCard: true });
  screen.draw([1, 1]);
  // Where it starts is not known yet, so nothing of it counts as seen.
  expect(screen.press(60_000)).toBe(false);
  screen.place(90);
  expect(screen.press(60_000)).toBe(false);
  expect(screen.scrolls.at(-1)).toBe(90 + PAD - 20);
  screen.scroll(80);
  expect(screen.press(LOOK)).toBe(true);
});

it("counts no line while its card is folded, the app is away or a sheet lies over it", async () => {
  await using screen = await setup([1, 1], 32);
  screen.draw([1, 1]);
  const away = [
    [() => screen.fold(true), () => screen.fold(false)],
    [() => screen.hear("blur"), () => screen.hear("focus")],
    [() => screen.hear("change", "background"), () => screen.hear("change", "active")],
  ] as const;
  for (const [goes, comes] of away) {
    screen.scroll(0);
    screen.wait(10 * LOOK);
    screen.scroll(32);
    // The second line stood there for a moment only.
    screen.wait(100);
    await goes();
    screen.wait(60_000);
    await comes();
    expect(screen.press(100)).toBe(false);
  }
  expect(screen.press(LOOK)).toBe(true);
});

it("counts no line of a card that comes folded or covered before it shows", async () => {
  await using folded = await setup([1], 32, { startsFolded: true });
  folded.draw([1]);
  folded.wait(60_000);
  await folded.fold(false);
  expect(folded.press(100)).toBe(false);
  expect(folded.press(LOOK)).toBe(true);
  await using covered = await setup([1], 32, { startsCovered: true });
  covered.draw([1]);
  covered.wait(60_000);
  // Nothing told that it is in sight, and the finger on its button does.
  expect(covered.press()).toBe(false);
  expect(covered.press(LOOK)).toBe(true);
});

it("knows nothing of a list whose text is not laid out yet", async () => {
  await using screen = await setup([1, 1], 2 * 32);
  screen.draw([1, 0]);
  expect(screen.press(60_000)).toBe(false);
  screen.draw([1, 1]);
  expect(screen.press(LOOK)).toBe(true);
});

it("lets nothing go that can't be shown whole", async () => {
  await using screen = await setup([1], 32, { command: "ssh web\u200Bdeploy" });
  screen.draw([1]);
  expect(screen.now().isWhole).toBe(false);
  expect(screen.press(60_000)).toBe(false);
});

it("finds the commands in a chat's question, and which answer lets them run", () => {
  const option = (label: string) => ({ label, description: "" });
  const questions = [
    { id: "color", question: "Which colour?", options: [option("Put it live"), option("Red")] },
    {
      id: "live",
      question:
        "Put it live now?\nCommands on the live system:\n  ssh web bin/reload\nUndo: revert.",
      options: [option("Works"), option("Put it live"), { ...option("Later"), value: "Not yet" }],
    },
  ];
  const letsRun = (answers: Parameters<typeof commandsAsked>[1]) =>
    commandsAsked(questions, answers).letsRun;
  expect(commandsAsked(questions, null)).toMatchObject({
    commands: ["ssh web bin/reload"],
    letsRun: false,
  });
  // The button's place in the list says nothing, and neither does another question's answer.
  expect(letsRun({ live: "Works" })).toBe(true);
  expect(letsRun({ live: "Put it live" })).toBe(true);
  expect(letsRun({ live: ["Not yet", "Put it live"] })).toBe(true);
  expect(letsRun({ live: "put it live " })).toBe(true);
  expect(letsRun({ live: "Not yet", color: "Put it live" })).toBe(false);
  expect(letsRun({ live: "" })).toBe(false);
  // The chat reads typed words as it likes, so the commands are read before any of them goes.
  for (const typed of ["Put it live.", "yes", "What does it do?"]) {
    expect(letsRun({ live: typed })).toBe(true);
  }
});
