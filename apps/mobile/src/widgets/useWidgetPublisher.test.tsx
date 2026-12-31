import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { useWidgetPublisher, WIDGET_RENEW_MS } from "./useWidgetPublisher";
import type { WidgetNews, WidgetTimelines } from "./widgetTimelines";

const START = Date.parse("2026-12-29T14:02:00.000Z");
const HOME = EnvironmentId.make("env-a");
const OTHER = EnvironmentId.make("env-b");
const news = (answer: "told" | "off" = "told"): WidgetNews => ({
  answered: true,
  shells: [],
  steps: new Map(),
  computers: [{ environmentId: HOME, name: "Mac A", answer }],
  tests: [],
  accounts: [],
});
const formatTime = () => "14:02";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

type Input = Parameters<typeof useWidgetPublisher>[0];

function setup(start: Partial<Input>) {
  const published: WidgetTimelines[] = [];
  let input: Input = {
    news: news(),
    computers: [HOME],
    active: true,
    links: { waiting: "w", accounts: "a", chat: () => "c", test: () => "t" },
    formatTime,
    resolve: mSource,
    publish: (timelines) => published.push(timelines),
    ...start,
  };
  function Probe(props: { readonly input: Input }) {
    useWidgetPublisher(props.input);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (change: Partial<Input> = {}) => {
    input = { ...input, ...change };
    act(() => root.render(<Probe input={input} />));
  };
  render();
  return {
    render,
    unmount: () => act(() => root.unmount()),
    wait: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
    usage: () => published.splice(0).map(({ ClaudeUsage }) => ClaudeUsage?.[0]?.props),
    /** Of each time the widgets were told: when, and the count they got. */
    told: () =>
      published
        .splice(0)
        .map(({ NextSteps: [entry] }) => [
          entry!.date.getTime() - START,
          entry!.props.data === undefined
            ? null
            : (JSON.parse(entry!.props.data) as { heading: string }).heading,
        ]),
  };
}

it("tells the widgets each change once", () => {
  const { render, told, unmount } = setup({});
  expect(told()).toEqual([[0, "Nothing waits for you"]]);
  render({ news: news() });
  expect(told()).toEqual([]);
  render({ news: news("off") });
  expect(told()).toEqual([[0, "Mac A is off, may be more"]]);
  unmount();
});

it("keeps what is shown while nobody answers, and empties it when no computer is left", () => {
  const { render, told, wait, unmount } = setup({ news: null });
  wait(WIDGET_RENEW_MS);
  render({ active: false });
  expect(told()).toEqual([]);
  render({ news: "noComputers" });
  expect(told()).toEqual([[WIDGET_RENEW_MS, null]]);
  unmount();
});

it("clears a removed computer's lines at once, though no other computer answers", () => {
  const silent: WidgetNews = { ...news("off"), answered: false };
  const { render, told, unmount } = setup({ news: silent, computers: [HOME, OTHER] });
  expect(told()).toEqual([]);
  render({ news: null, computers: [HOME] });
  expect(told()).toEqual([[0, null]]);
  render({ news: silent });
  expect(told()).toEqual([[0, "Mac A is off, may be more"]]);
  render({ news: { ...silent } });
  expect(told()).toEqual([]);
  unmount();
});

it("shows no usage of a removed computer while the others are asked for theirs", () => {
  const asking: WidgetNews = { ...news(), accounts: null };
  const { render, usage, unmount } = setup({ news: asking, computers: [HOME, OTHER] });
  expect(usage()).toEqual([undefined]);
  render({ computers: [HOME] });
  expect(usage()).toEqual([{}]);
  unmount();
});

it("dates the news again while the app is in front, and a last time when it leaves", () => {
  const { render, told, wait, unmount } = setup({});
  told();
  wait(WIDGET_RENEW_MS);
  expect(told()).toEqual([[WIDGET_RENEW_MS, "Nothing waits for you"]]);
  wait(60_000);
  render({ active: false });
  expect(told()).toEqual([[WIDGET_RENEW_MS + 60_000, "Nothing waits for you"]]);
  // Coming back proves nothing yet: the connection may be gone.
  wait(60 * 60_000);
  render({ active: true });
  expect(told()).toEqual([]);
  unmount();
});

it("writes the widgets again in another language", () => {
  const { render, told, unmount } = setup({});
  told();
  const bracketed = (...args: Parameters<typeof mSource>) => `[${mSource(...args)}]`;
  render({ resolve: bracketed as typeof mSource });
  expect(told()).toEqual([[0, "[Nothing waits for you]"]]);
  unmount();
});
