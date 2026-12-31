import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../components/ui/select";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { HarnessPillButton } from "../components/harness/session/HarnessPillButton";
import { PillButton } from "../components/harness/tools/HarnessPage";
import { lookAtButtons, pressCounts, steady, steadyPresses } from "./steadyPresses";

/** As the app has it, with a time that passes only as the test says; other tests press at once. */
function asInTheApp({ isOwnTime = true } = {}) {
  const before = { ...steadyPresses };
  let time = 1_000;
  Object.assign(
    steadyPresses,
    { isWaiting: true },
    isOwnTime ? { now: () => time, madeAt: () => time } : {},
  );
  return {
    pass: (ms: number) => {
      for (const end = time + ms; time < end;) {
        time += 100;
        lookAtButtons(document);
      }
    },
    [Symbol.dispose]: () => void Object.assign(steadyPresses, before),
  };
}
/** Surely too early, and surely late enough, whenever the first look came. */
const EARLY_MS = 500;
const STEADY_MS = 1_000;
const PLACE = { position: "absolute", left: 200, top: 200, width: 160, height: 40 } as const;
const answer = page.getByRole("button", { name: "Put it live" });

/** A row that opens a page which has its answer in the very same place. */
function RowThenAnswer({ onAnswer }: { readonly onAnswer: () => void }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <button
      key="answer"
      type="button"
      autoFocus
      style={PLACE}
      onClick={onAnswer}
      {...steady("question")}
    >
      Put it live
    </button>
  ) : (
    <button key="row" type="button" style={PLACE} onClick={() => setOpen(true)}>
      Look
    </button>
  );
}

it("takes the second click of a double click for no answer, and a later press for one", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using _screen = await render(<RowThenAnswer onAnswer={onAnswer} />);
  await userEvent.dblClick(page.getByRole("button", { name: "Look" }), { delay: 60 });
  await expect.element(answer).toBeVisible();
  expect(onAnswer).not.toHaveBeenCalled();
  // One click right after it, too, was meant for the row.
  time.pass(EARLY_MS);
  await userEvent.click(answer);
  expect(onAnswer).not.toHaveBeenCalled();
  time.pass(STEADY_MS);
  await userEvent.click(answer);
  expect(onAnswer).toHaveBeenCalledOnce();
});

/** One click as the browser tells it; `count` goes up within a quick series. */
function clickOn(element: Element, count: number, letGoOn: Element | null = element) {
  const box = element.getBoundingClientRect();
  const told = {
    bubbles: true,
    cancelable: true,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
    detail: count,
  };
  element.dispatchEvent(new PointerEvent("pointerdown", { ...told, detail: 0 }));
  element.dispatchEvent(new MouseEvent("mousedown", told));
  return () => {
    (letGoOn ?? document.body).dispatchEvent(new PointerEvent("pointerup", { ...told, detail: 0 }));
    if (letGoOn === element) element.dispatchEvent(new MouseEvent("click", told));
  };
}

it("goes by what a quick series of clicks was begun on, however long it lasts", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using _screen = await render(<RowThenAnswer onAnswer={onAnswer} />);
  await act(() => clickOn(page.getByRole("button", { name: "Look" }).element(), 1)());
  // Whoever goes on clicking on the row still means the row.
  for (const count of [2, 3, 4]) {
    time.pass(STEADY_MS);
    clickOn(answer.element(), count)();
  }
  expect(onAnswer).not.toHaveBeenCalled();
  // Two quick ones on the answer itself, and only the first came too early.
  await using screen = await render(<Answer question="another" onAnswer={onAnswer} />);
  const another = screen.getByRole("button", { name: "Another" }).element();
  clickOn(another, 1)();
  expect(onAnswer).not.toHaveBeenCalled();
  time.pass(STEADY_MS);
  clickOn(another, 2)();
  expect(onAnswer).toHaveBeenCalledOnce();
});

function Answer({
  question,
  top = 400,
  onAnswer,
}: {
  readonly question: string;
  readonly top?: number;
  readonly onAnswer: () => void;
}) {
  return (
    <button type="button" style={{ ...PLACE, top }} onClick={onAnswer} {...steady(question)}>
      Another
    </button>
  );
}

it("takes a press for what the button meant when it began, and forgets one let go elsewhere", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using screen = await render(<Answer question="one" onAnswer={onAnswer} />);
  const button = screen.getByRole("button", { name: "Another" }).element() as HTMLElement;
  time.pass(STEADY_MS);
  const letGo = clickOn(button, 1);
  await screen.rerender(<Answer question="two" onAnswer={onAnswer} />);
  letGo();
  expect(onAnswer).not.toHaveBeenCalled();
  // Too early, and let go beside it: it says nothing about the next one, by a screen reader.
  clickOn(button, 1, null)();
  time.pass(STEADY_MS);
  button.click();
  expect(onAnswer).toHaveBeenCalledOnce();
});

it.each(["focus", "pageshow"])(
  "lets every button start anew when the window comes back (%s)",
  async (name) => {
    using time = asInTheApp();
    const onAnswer = vi.fn();
    await using screen = await render(<Answer question="one" onAnswer={onAnswer} />);
    const button = screen.getByRole("button", { name: "Another" });
    time.pass(STEADY_MS);
    // The focus of something in the page is no return of the window.
    button.element().dispatchEvent(new FocusEvent("focus"));
    await userEvent.click(button);
    expect(onAnswer).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event(name));
    await userEvent.click(button);
    expect(onAnswer).toHaveBeenCalledOnce();
    time.pass(STEADY_MS);
    await userEvent.click(button);
    expect(onAnswer).toHaveBeenCalledTimes(2);
  },
);

it("takes the press of another mouse button, or one that opened a menu, for no beginning", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using screen = await render(<Answer question="one" onAnswer={onAnswer} />);
  const button = screen.getByRole("button", { name: "Another" }).element() as HTMLElement;
  // Both too early, so what is left of them would refuse the screen reader's press below.
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
  time.pass(STEADY_MS);
  button.click();
  expect(onAnswer).toHaveBeenCalledOnce();
  await screen.rerender(<Answer question="two" onAnswer={onAnswer} />);
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, ctrlKey: true }));
  button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  time.pass(STEADY_MS);
  button.click();
  expect(onAnswer).toHaveBeenCalledTimes(2);
});

it("counts where a badge covers the middle of the button", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using _screen = await render(
    <div>
      <Answer question="one" onAnswer={onAnswer} />
      <div style={{ ...PLACE, top: 410, left: 260, width: 40, height: 20, background: "red" }} />
    </div>,
  );
  time.pass(STEADY_MS);
  await userEvent.click(page.getByRole("button", { name: "Another" }), {
    position: { x: 8, y: 8 },
  });
  expect(onAnswer).toHaveBeenCalledOnce();
});

it("counts on a button that hops with every line others write", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using screen = await render(<Answer question="one" onAnswer={onAnswer} />);
  for (let step = 1; step <= 16; step += 1) {
    const top = step % 4 === 1 ? 440 : 400;
    await screen.rerender(<Answer question="one" top={top} onAnswer={onAnswer} />);
    time.pass(100);
  }
  // On its way back.
  await screen.rerender(<Answer question="one" top={410} onAnswer={onAnswer} />);
  await userEvent.click(page.getByRole("button", { name: "Another" }));
  expect(onAnswer).toHaveBeenCalledOnce();
});

it("looks at the buttons only while one may have moved, and at none where there is none", async () => {
  using _timers = fakeTimers();
  const looks = vi.spyOn(document, "elementFromPoint");
  using _looks = { [Symbol.dispose]: () => looks.mockRestore() };
  const looksIn = (ms: number) => {
    looks.mockClear();
    vi.advanceTimersByTime(ms);
    return looks.mock.calls.length;
  };
  const card = (text: string, question: string | null) => (
    <div>
      <p>{text}</p>
      {question === null ? null : <Answer question={question} onAnswer={() => {}} />}
    </div>
  );
  await using screen = await render(card("Nothing to answer", null));
  expect(looksIn(5_000)).toBe(0);
  const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  using _frames = { [Symbol.dispose]: () => frames.mockRestore() };
  await screen.rerender(card("A question", "none is drawn"));
  frames.mockClear();
  looksIn(900);
  // Frames that don't come are waited for once.
  expect(frames.mock.calls.length).toBeLessThanOrEqual(1);
  await screen.rerender(card("Nothing to answer", null));
  frames.mockRestore();
  await screen.rerender(card("A question", "one"));
  expect(looksIn(5_000)).toBeGreaterThan(0);
  expect(looksIn(60_000)).toBe(0);
  // Something came above it, or it asks something else.
  await screen.rerender(card("A question, with more text", "one"));
  expect(looksIn(5_000)).toBeGreaterThan(0);
  expect(looksIn(60_000)).toBe(0);
  await screen.rerender(card("A question, with more text", "two"));
  expect(looksIn(5_000)).toBeGreaterThan(0);
  // Moved by nothing that tells of itself, and found out by a press beside it.
  screen.container.style.position = "relative";
  screen.container.style.top = "50px";
  expect(looksIn(60_000)).toBe(0);
  document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  expect(looksIn(5_000)).toBeGreaterThan(10);
  await screen.rerender(card("Answered", null));
  expect(looksIn(5_000)).toBe(0);
});

it.each([
  ["Plain", () => <Button {...steady("a")}>Plain</Button>],
  [
    "With a tip",
    () => (
      <SharedTooltipProvider>
        <SharedTooltipTrigger render={<Button {...steady("b")}>With a tip</Button>} label="Tip" />
      </SharedTooltipProvider>
    ),
  ],
  ["Pill", () => <HarnessPillButton {...steady("c")}>Pill</HarnessPillButton>],
  ["Tool", () => <PillButton {...steady("d")}>Tool</PillButton>],
  [
    "In a menu",
    () => (
      <Menu defaultOpen>
        <MenuTrigger>Open</MenuTrigger>
        <MenuPopup>
          <MenuItem {...steady("e")}>In a menu</MenuItem>
        </MenuPopup>
      </Menu>
    ),
  ],
  [
    "In a list",
    () => (
      <Select defaultOpen>
        <SelectTrigger>Open</SelectTrigger>
        <SelectPopup>
          <SelectItem value="f" {...steady("f")}>
            In a list
          </SelectItem>
        </SelectPopup>
      </Select>
    ),
  ],
])("watches a marked button of every kind: %s", async (name, ui) => {
  using time = asInTheApp();
  await using _screen = await render(ui());
  await expect.element(page.getByText(name, { exact: true })).toBeVisible();
  time.pass(STEADY_MS);
  const button = document.querySelector("[data-steady]")!;
  expect(button.textContent).toBe(name);
  expect(pressCounts(button, new KeyboardEvent("keydown", { key: "Enter" }))).toBe(true);
});

it("goes by the time of the press itself, not by when the page came to it", async () => {
  using _real = asInTheApp({ isOwnTime: false });
  const onAnswer = vi.fn();
  const press = () => new PointerEvent("pointerdown", { bubbles: true });
  const click = () => new MouseEvent("click", { bubbles: true, detail: 1 });
  await using _screen = await render(<RowThenAnswer onAnswer={onAnswer} />);
  await userEvent.click(page.getByRole("button", { name: "Look" }));
  // Made when the page had just come up, and waiting since then.
  const early = press();
  const button = answer.element();
  await expect.poll(() => pressCounts(button, press()), { timeout: 10_000 }).toBe(true);
  button.dispatchEvent(early);
  button.dispatchEvent(click());
  expect(onAnswer).not.toHaveBeenCalled();
  await expect.poll(() => pressCounts(button, press()), { timeout: 10_000 }).toBe(true);
  button.dispatchEvent(press());
  button.dispatchEvent(click());
  expect(onAnswer).toHaveBeenCalledOnce();
});

it("takes a key that is held down since the page before for no answer", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using _screen = await render(<RowThenAnswer onAnswer={onAnswer} />);
  page.getByRole("button", { name: "Look" }).element().focus();
  await userEvent.keyboard("{Enter>5/}");
  await expect.element(answer).toHaveFocus();
  expect(onAnswer).not.toHaveBeenCalled();
  time.pass(STEADY_MS);
  // However long it is held.
  const key = (repeat: boolean) => new KeyboardEvent("keydown", { key: "Enter", repeat });
  expect(pressCounts(answer.element(), key(true))).toBe(false);
  expect(pressCounts(answer.element(), key(false))).toBe(true);
  await userEvent.keyboard("{Enter}");
  expect(onAnswer).toHaveBeenCalledOnce();
  await userEvent.keyboard(" ");
  expect(onAnswer).toHaveBeenCalledTimes(2);
});

it("takes the press of a key or of a screen reader after the same time as a click", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  await using _screen = await render(<RowThenAnswer onAnswer={onAnswer} />);
  await userEvent.click(page.getByRole("button", { name: "Look" }));
  await expect.element(answer).toHaveFocus();
  time.pass(EARLY_MS);
  (answer.element() as HTMLElement).click();
  await userEvent.keyboard("{Enter}");
  expect(onAnswer).not.toHaveBeenCalled();
  time.pass(STEADY_MS);
  (answer.element() as HTMLElement).click();
  expect(onAnswer).toHaveBeenCalledOnce();
  await userEvent.keyboard("{Enter}");
  expect(onAnswer).toHaveBeenCalledTimes(2);
});

it("starts anew when something above moves the button, and for another question", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  const card = (above: number, question: string) => (
    <div>
      <div style={{ height: above }} />
      <button type="button" onClick={onAnswer} {...steady(question)}>
        Put it live
      </button>
    </div>
  );
  await using screen = await render(card(0, "one"));
  let answered = 0;
  for (const [above, question] of [
    [0, "one"],
    [60, "one"],
    [60, "two"],
  ] as const) {
    await screen.rerender(card(above, question));
    await userEvent.click(answer);
    expect(onAnswer).toHaveBeenCalledTimes(answered);
    time.pass(STEADY_MS);
    await userEvent.click(answer);
    expect(onAnswer).toHaveBeenCalledTimes((answered += 1));
  }
});

it("does not count the time that a button was covered, but that it was off", async () => {
  using time = asInTheApp();
  const onAnswer = vi.fn();
  const card = (state: "covered" | "off" | "free") => (
    <div>
      <button
        type="button"
        style={{ ...PLACE, pointerEvents: state === "off" ? "none" : "auto" }}
        disabled={state === "off"}
        onClick={onAnswer}
        {...steady("one")}
      >
        Put it live
      </button>
      {state === "covered" ? <div style={{ ...PLACE, background: "white" }} /> : null}
    </div>
  );
  await using screen = await render(card("covered"));
  time.pass(STEADY_MS);
  await screen.rerender(card("free"));
  await userEvent.click(answer);
  expect(onAnswer).not.toHaveBeenCalled();
  await screen.rerender(card("off"));
  time.pass(STEADY_MS);
  await screen.rerender(card("free"));
  await userEvent.click(answer);
  expect(onAnswer).toHaveBeenCalledOnce();
});
