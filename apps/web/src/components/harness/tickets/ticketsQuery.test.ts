import { TicketError, type TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { computerValues, MAC_A, MAC_B } from "../../../../test/computers";
import { pickedComputerAtom } from "../computers";
import {
  alsoOpenAtom,
  keptTicketsAtom,
  ticketsReaderAtom,
  ticketsTodayQuery,
} from "./ticketsQuery";

const ticket = (code: string, planned?: false): TicketSummary => ({
  code,
  title: code,
  stage: 6,
  stageLabel: null,
  blockedReason: null,
  project: null,
  severityLabel: null,
  dailyStatusLabel: null,
  finished: false,
  ...(planned === undefined ? {} : { planned }),
});
const told = (...tickets: ReadonlyArray<TicketSummary>) => AsyncResult.success(tickets);
const refused = AsyncResult.failure(
  Cause.fail(
    new TicketError({ operation: "today", reason: "unauthenticated", detail: "No token." }),
  ),
);
type Answer = typeof refused | ReturnType<typeof told> | AsyncResult.Initial<never, never>;
const input = { date: "2026-12-29", withOpen: true };

const registryOf = (a: Answer, b: Answer, phaseB: "connected" | "backoff" = "connected") =>
  AtomRegistry.make({
    initialValues: [
      ...computerValues({ a: "connected", b: phaseB }),
      [pickedComputerAtom, null],
      [ticketsTodayQuery({ environmentId: MAC_A, input }), a],
      [ticketsTodayQuery({ environmentId: MAC_B, input }), b],
    ],
  });
const reading = AsyncResult.initial<never, never>(true);

describe("the day's tickets with several computers", () => {
  it("come from this computer, or from the next connected one once this one fails", () => {
    const reader = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args).get(ticketsReaderAtom({ ...input }));
    expect(reader(told(), told())).toBe(MAC_A);
    expect(reader(reading, told())).toBe(MAC_A);
    expect(reader(refused, told())).toBe(MAC_B);
    // Nobody can: this computer's own words say why.
    expect(reader(refused, refused)).toBe(MAC_A);
    expect(reader(refused, told(), "backoff")).toBe(MAC_A);
  });

  it("keep what a computer said that is away now, and only that", () => {
    const kept = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args)
        .get(keptTicketsAtom({ ...input }))
        ?.tickets.map(({ code }) => code) ?? null;
    expect(kept(reading, told(ticket("ABC-1")), "backoff")).toEqual(["ABC-1"]);
    const lost = AsyncResult.failureWithPrevious(Cause.fail(new Error("Offline.")), {
      previous: Option.some(told(ticket("ABC-2"))),
    });
    expect(kept(reading, lost as never, "backoff")).toEqual(["ABC-2"]);
    // One that refuses takes back what it said before.
    const denied = AsyncResult.failureWithPrevious(refused.cause, {
      previous: Option.some(told(ticket("ABC-2"))),
    });
    expect(kept(reading, denied as never, "backoff")).toBeNull();
    expect(kept(told(ticket("ABC-1")), told(ticket("ABC-2")))).toBeNull();
    expect(kept(told(ticket("ABC-1")), reading, "backoff")).toBeNull();
    // While nobody is there yet, as at a start, no computer is asked for the sake of it.
    const start = AtomRegistry.make({
      initialValues: [
        ...computerValues({ a: "connecting", b: "connecting" }),
        [ticketsTodayQuery({ environmentId: MAC_B, input }), told(ticket("ABC-1"))],
      ],
    });
    expect(start.get(keptTicketsAtom({ ...input }))).toBeNull();
  });

  it("add what another computer has open, each ticket once", () => {
    const codes = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args)
        .get(alsoOpenAtom(input.date))
        .map(({ code }) => code);
    const planned = ticket("ABC-1");
    expect(
      codes(told(planned), told(planned, ticket("ABC-2", false), ticket("ABC-3", false))),
    ).toEqual(["ABC-2", "ABC-3"]);
    expect(
      codes(told(planned, ticket("ABC-2", false)), told(planned, ticket("ABC-2", false))),
    ).toEqual(["ABC-2"]);
    // Its own plan is the list; one that fails adds nothing and hides nothing.
    expect(codes(told(planned), refused)).toEqual([]);
  });
});
