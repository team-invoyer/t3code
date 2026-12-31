import type { StepsAnswer } from "@t3tools/client-runtime/harness/next-steps";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { activityNews, widgetNews } from "./widgetNews";

const A = EnvironmentId.make("env-a");
const B = EnvironmentId.make("env-b");
type Input = Parameters<typeof widgetNews>[0];
const list = { accounts: [], switchAt: 0.9, rolloverAt: 0.8 };

const news = (a: StepsAnswer, b: StepsAnswer, rest: Partial<Input> = {}) =>
  widgetNews({
    ready: true,
    computers: [
      { environmentId: A, name: "Mac A", connected: true, isOwn: true },
      { environmentId: B, name: "Mac B", connected: true, isOwn: true },
    ],
    away: new Set(),
    answer: "told",
    answers: new Map([
      [A, a],
      [B, b],
    ]),
    shells: [],
    steps: new Map(),
    tests: [],
    accountsOf: () => AsyncResult.success(list),
    ...rest,
  });
const answers = (told: ReturnType<typeof news>) =>
  told === null || told === "noComputers" ? told : told.computers.map(({ answer }) => answer);

it("tells what each computer's answer is worth", () => {
  expect(answers(news("told", "partial"))).toEqual(["told", "partial"]);
  expect(answers(news("told", "silent"))).toEqual(["told", "silent"]);
  expect(answers(news("told", "lost"))).toEqual(["told", "off"]);
  // What it told before it went away is old.
  expect(answers(news("told", "told", { away: new Set([B]) }))).toEqual(["told", "off"]);
});

it("tells nothing while a computer is read, or when none answers", () => {
  const answered = (told: ReturnType<typeof news>) =>
    told !== null && told !== "noComputers" && told.answered;
  expect(news("told", "reading", { answer: "reading" })).toBeNull();
  expect(answered(news("lost", "silent"))).toBe(false);
  expect(answered(news("told", "told", { away: new Set([A, B]) }))).toBe(false);
  expect(answered(news("silent", "told"))).toBe(true);
});

it("knows a list of computers that is empty from one that is not read yet", () => {
  expect(news("told", "told", { computers: [] })).toBe("noComputers");
  expect(news("told", "told", { computers: [], ready: false })).toBeNull();
});

it("tells the accounts once every connected computer was asked for them", () => {
  const accounts = (b: ReturnType<Input["accountsOf"]>, connected = true) => {
    const told = news("told", "told", {
      computers: [
        { environmentId: A, name: "Mac A", connected: true, isOwn: true },
        { environmentId: B, name: "Mac B", connected, isOwn: true },
      ],
      accountsOf: (id) => (id === A ? AsyncResult.success(list) : b),
    });
    return told === null || told === "noComputers"
      ? told
      : (told.accounts?.map(({ computer, accounts: listed }) => [computer.name, listed !== null]) ??
          "asking");
  };
  expect(accounts(AsyncResult.success(list))).toEqual([
    ["Mac A", true],
    ["Mac B", true],
  ]);
  expect(accounts(AsyncResult.initial(true))).toBe("asking");
  expect(accounts(AsyncResult.failure(Cause.fail("refused")))).toEqual([
    ["Mac A", true],
    ["Mac B", false],
  ]);
  expect(accounts(AsyncResult.initial(false), false)).toEqual([["Mac A", true]]);
});

it("follows no test before the tests and their chats are there, and none without a computer", () => {
  const known = (loaded: boolean, computers: number, read: ReadonlyArray<EnvironmentId>) =>
    activityNews({
      loaded,
      computers,
      shells: [],
      tests: { tests: [], read: new Set(read), old: new Set() },
    }) !== null;
  expect(known(true, 2, [A])).toBe(true);
  expect(known(true, 2, [])).toBe(false);
  // Without its chat a test would lead to the wrong page for as long as it runs.
  expect(known(false, 2, [A])).toBe(false);
  // The last computer was removed: nothing is followed any more.
  expect(known(true, 0, [])).toBe(true);
});
