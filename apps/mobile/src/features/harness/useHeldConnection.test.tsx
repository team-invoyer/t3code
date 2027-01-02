import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { type Connection, missingIn, useHeldConnection } from "./useHeldConnection";

const off = (name: string): Computer => ({
  environmentId: EnvironmentId.make(name),
  name,
  connected: false,
  isOwn: null,
});
const told: Connection = { answer: "told", away: [], notConnected: [] };
const lost: Connection = { answer: "lost", away: ["Mac A"], notConnected: [off("Mac A")] };
const reading: Connection = { answer: "reading", away: [], notConnected: [] };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(first: Connection) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let current: Connection;
  function Probe(props: { readonly now: Connection }) {
    current = useHeldConnection(props.now);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const now = (connection: Connection) => act(() => root.render(<Probe now={connection} />));
  now(first);
  return {
    now,
    shown: () => current,
    wait: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("names the computers whose chats a list may miss, or the one it is filtered by", () => {
  const connection: Connection = {
    answer: "told",
    away: ["Mac A", "Mac B"],
    // This one only starts to connect: nothing is missing yet.
    notConnected: [off("Mac A"), off("Mac B"), off("Mac C")],
  };
  expect(missingIn(connection, null)).toEqual(["Mac A", "Mac B"]);
  expect(missingIn(connection, EnvironmentId.make("Mac B"))).toEqual(["Mac B"]);
  expect(missingIn(connection, EnvironmentId.make("Mac C"))).toEqual([]);
  expect(missingIn(connection, EnvironmentId.make("Mac D"))).toEqual([]);
});

it("shows nothing of a reconnect that takes less than two seconds", () => {
  using screen = setup(told);
  screen.now(lost);
  expect(screen.shown()).toBe(told);
  screen.wait(1000);
  screen.now(reading);
  expect(screen.shown()).toBe(told);
  const back = { ...told };
  screen.now(back);
  screen.wait(5000);
  expect(screen.shown()).toBe(back);
});

it("says that the connection is lost after two seconds, whatever came between", () => {
  using screen = setup(told);
  screen.now(lost);
  screen.wait(1000);
  screen.now(reading);
  screen.wait(500);
  screen.now({ ...lost });
  screen.wait(499);
  expect(screen.shown().answer).toBe("told");
  screen.wait(1);
  expect(screen.shown().answer).toBe("lost");
});

it("holds nothing on a start without a connection, and nothing that is read again later", () => {
  using screen = setup(lost);
  expect(screen.shown()).toBe(lost);
  screen.now(reading);
  expect(screen.shown()).toBe(reading);
});

it("holds the line about one of several computers too", () => {
  using screen = setup(told);
  const oneLess: Connection = { answer: "told", away: ["Mac B"], notConnected: [off("Mac B")] };
  screen.now(oneLess);
  expect(screen.shown()).toBe(told);
  screen.wait(1000);
  // The others tell something new meanwhile.
  const partial: Connection = { ...oneLess, answer: "partial" };
  screen.now(partial);
  expect(screen.shown()).toBe(told);
  screen.wait(1000);
  expect(screen.shown()).toBe(partial);
});

it("holds when the answer is lost before the computer reads as not connected", () => {
  using screen = setup(told);
  screen.now({ ...told, answer: "lost" });
  expect(screen.shown()).toBe(told);
});

it("takes up news of the computers that are there at once", () => {
  using screen = setup({ ...told, answer: "partial" });
  screen.now(told);
  expect(screen.shown()).toBe(told);
});
