import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TicketError, type TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import { lastList } from "../../state/query";
import { ticketsDay } from "./ticketsDay";

const computer = (name: string, connected = true, isOwn: Computer["isOwn"] = true): Computer => ({
  environmentId: EnvironmentId.make(name),
  name,
  connected,
  isOwn,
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

it("shows no earlier list of a computer that refuses it now", () => {
  const refusedAfter = (code: string, error: unknown) =>
    AsyncResult.failure(Cause.fail(error), { previousSuccess: Option.some(told(code, 30)) });
  for (const error of [
    new EnvironmentAuthorizationError({
      message: "Not allowed.",
      requiredScope: AuthOrchestrationReadScope,
    }),
    new TicketError({ operation: "today", reason: "unauthenticated", detail: "No token." }),
  ]) {
    const result = day([[computer("A"), refusedAfter("ABC-1", error)]]);
    expect(result).toMatchObject({ codes: null, syncedAt: null, offline: true });
    expect(result.failure).not.toBeNull();
    expect(
      day([
        [computer("A"), refusedAfter("ABC-1", error)],
        [computer("B", false), lostAfter("ABC-2", 20)],
      ]),
    ).toMatchObject({ codes: ["ABC-2"], syncedAt: 20 });
    // Waiting and the chat read their cards this way.
    expect(lastList(refusedAfter("ABC-1", error))).toEqual([]);
  }
  expect(lastList(lostAfter("ABC-1", 10))).toEqual(list("ABC-1"));
});

it("is read by the owner's own computers alone, and by another's only while it is all there is", () => {
  const theirs = computer("Theirs", true, false);
  expect(
    day([
      [theirs, told("XYZ-1", 50)],
      [computer("A", false), told("ABC-1", 10)],
    ]),
  ).toMatchObject({ codes: ["ABC-1"], offline: true, asked: ["A"] });
  expect(day([[theirs, told("XYZ-1")]])).toMatchObject({ codes: ["XYZ-1"], offline: false });
  // Whose it is comes with the connection.
  expect(
    day([
      [computer("New", true, null), told("XYZ-1")],
      [computer("A", false), AsyncResult.initial(false)],
    ]),
  ).toMatchObject({ codes: null, offline: false, computer: { name: "New" }, asked: ["A"] });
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
