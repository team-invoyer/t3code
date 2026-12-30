import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { ticketsDay } from "./ticketsDay";

const computer = (name: string, connected = true): Computer => ({
  environmentId: EnvironmentId.make(name),
  name,
  connected,
});
const list = (code: string) => [{ code } as TicketSummary];
const told = (code: string, timestamp = 1) => AsyncResult.success(list(code), { timestamp });
const cause = (why: string) => Cause.fail(new Error(why));
const refused = AsyncResult.failure<ReadonlyArray<TicketSummary>, unknown>(cause("No token."));
const lostAfter = (code: string, timestamp: number) =>
  AsyncResult.failure(cause("Not connected."), {
    previousSuccess: Option.some(told(code, timestamp)),
  });
type Answer = AsyncResult.AsyncResult<ReadonlyArray<TicketSummary>, unknown>;

function day(
  computers: ReadonlyArray<readonly [Computer, Answer]>,
  { away = true }: { readonly away?: boolean } = {},
) {
  const asked: string[] = [];
  const result = ticketsDay(
    computers.map(([one]) => one),
    new Set(away ? computers.flatMap(([one]) => (one.connected ? [] : [one.environmentId])) : []),
    (environmentId) => {
      asked.push(environmentId);
      return computers.find(([one]) => one.environmentId === environmentId)![1];
    },
  );
  return { ...result, asked, codes: result.tickets?.map(({ code }) => code) ?? null };
}

it("comes from one connected computer, and from the next one if that fails", () => {
  expect(
    day([
      [computer("A"), told("ABC-1")],
      [computer("B"), told("ABC-2")],
    ]),
  ).toMatchObject({ codes: ["ABC-1"], offline: false, asked: ["A"] });
  expect(
    day([
      [computer("Off", false), told("ABC-9")],
      [computer("A"), refused],
      [computer("B"), told("ABC-2")],
    ]),
  ).toMatchObject({ codes: ["ABC-2"], computer: { name: "B" }, offline: false, failure: null });
});

it("says offline and shows the newest list any computer gave when none can tell", () => {
  const result = day([
    [computer("A"), lostAfter("ABC-1", 10)],
    [computer("B", false), lostAfter("ABC-2", 20)],
  ]);
  expect(result).toMatchObject({ codes: ["ABC-2"], syncedAt: 20, offline: true });
  expect(result.failure).not.toBeNull();
  expect(day([[computer("A"), refused]])).toMatchObject({ codes: null, offline: true });
});

it("is not offline while the first answer or the first connection is on its way", () => {
  expect(day([[computer("A"), AsyncResult.initial(true)]])).toMatchObject({
    codes: null,
    offline: false,
  });
  expect(day([[computer("A", false), AsyncResult.initial(true)]], { away: false })).toMatchObject({
    codes: null,
    offline: false,
  });
});
