import { assert, describe, expect, it } from "@effect/vitest";
import type { HarnessTicketUnits, HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import { TICKET_WS_METHODS, TicketError, type TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as RpcClientError from "effect/rpc/RpcClientError";
import { mSource } from "gt-i18n";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { RpcPermissionGuard } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  looksRight,
  parkedQueue,
  postCommentOnce,
  setStageForSure,
  unitNote,
  unitState,
} from "./ticketDetail.ts";

const refused = new TicketError({
  operation: "postComment",
  reason: "rejected",
  detail: "The comment is empty.",
});
const lost = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: "closed" }),
});

const post = Effect.fn("TestComment.post")(function* (
  answer: Effect.Effect<never, TicketError | RpcClientError.RpcClientError>,
) {
  const session = {
    client: { [TICKET_WS_METHODS.ticketsPostComment]: () => answer },
  } as unknown as RpcSession;
  const supervisor = {
    target: { environmentId: "mac-a", label: "Mac A" },
    session: yield* SubscriptionRef.make(Option.some(session)),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  return yield* postCommentOnce(() => Promise.resolve(mSource))({
    code: "ABC-160",
    text: "Done.",
  }).pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
  );
});

it.effect.each([
  ["the connection was lost", Effect.fail(lost)],
  ["the answer is unreadable", Effect.die("unknown outcome")],
] as const)("never calls a comment unposted when %s", ([, answer]) =>
  Effect.gen(function* () {
    const expected: TicketWriteResult = {
      outcome: "not_confirmed",
      message: "No usable answer came back.",
      code: "ABC-160",
    };
    assert.deepStrictEqual(yield* post(answer), expected);
  }),
);

it.effect("passes a refusal on: that comment was not posted", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* Effect.flip(post(Effect.fail(refused))), refused);
  }),
);

it.effect("calls the live version right only when Invoyer kept it", () =>
  Effect.gen(function* () {
    const sent: unknown[] = [];
    const say = Effect.fnUntraced(function* (outcome: TicketWriteResult["outcome"]) {
      const session = {
        client: {
          [TICKET_WS_METHODS.ticketsSetStage]: (input: unknown) => {
            sent.push(input);
            return Effect.succeed({ outcome, message: "No answer in time.", code: "ABC-160" });
          },
        },
      } as unknown as RpcSession;
      const supervisor = {
        target: { environmentId: "mac-a", label: "Mac A" },
        session: yield* SubscriptionRef.make(Option.some(session)),
      } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
      return yield* setStageForSure(looksRight("ABC-160")).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
      );
    });
    assert.strictEqual((yield* say("confirmed")).outcome, "confirmed");
    assert.deepStrictEqual(sent, [{ code: "ABC-160", stage: 12, from: 11 }]);
    assert.include(yield* Effect.flip(say("not_confirmed")), { detail: "No answer in time." });
  }),
);

describe("the parked questions of a ticket", () => {
  // As the server sends them: the handoff's one line, and a unit whose report parked two questions.
  const handoff = {
    blocks: [],
    parked: ["open: CSV or XLSX? / CSV; sort kept in the URL / yes"],
    deviations: [],
    nextAction: null,
  };
  const unit = (over: Partial<HarnessUnitRow> = {}): HarnessTicketUnits => ({
    ticket: "ABC-160",
    coordinatorThreadId: "coordinator",
    units: [
      {
        id: "u1",
        title: "U1 Export",
        branch: "abc-160-u1",
        column: "parked",
        note: "Parked: Which file format should the export have?; Keep the sort order in the link?",
        parked: [],
        ...over,
      },
    ],
  });
  const asked = (units: HarnessTicketUnits | null) =>
    parkedQueue(units, handoff).map(({ unitTitle, question }) => [unitTitle, question]);

  it("are the units' own, also right after they were answered", () => {
    const open = ["Which file format should the export have?", "Keep the sort order in the link?"];
    expect(asked(unit({ parked: open }))).toEqual(open.map((question) => ["U1 Export", question]));
    expect(asked(unit())).toEqual([]);
  });

  it("say which unit asks, so that an answer names its question", () => {
    expect(parkedQueue(unit({ parked: ["CSV?"] }), handoff).map(({ unit: id }) => id)).toEqual([
      "u1",
    ]);
    expect(parkedQueue(null, handoff).map(({ unit: id }) => id)).toEqual([null]);
  });

  it("are the handoff's while no unit knows of any", () => {
    const fromHandoff = [[null, handoff.parked[0]]];
    expect(asked(null)).toEqual(fromHandoff);
    expect(asked({ ...unit(), units: [] })).toEqual(fromHandoff);
    expect(asked(unit({ column: "working", note: "Reading the export code" }))).toEqual(
      fromHandoff,
    );
    // Parked by the board because it stopped, not because it asked.
    expect(asked(unit({ note: "its process ended in the middle of a turn" }))).toEqual(fromHandoff);
  });
});

it.each([
  ["done", "cancelled", "stopped"],
  ["done", "interrupted", "stopped"],
  ["done", "completed", "done"],
  // It works again, or waits for its answers: how an earlier run ended says less.
  ["working", "interrupted", "working"],
  // Parked without a question, it only stopped.
  ["parked", "cancelled", "stopped"],
  ["parked", "completed", "parked"],
] as const)("a unit under %s whose run was %s reads as %s", (column, end, state) => {
  expect(unitState({ column, end, note: "stopped" })).toBe(state);
});

it("a stopped unit whose questions wait for the owner stays parked", () => {
  const unit = { column: "parked", end: "cancelled", note: "Parked: Which colour?" } as const;
  expect(unitState(unit)).toBe("parked");
  expect(unitNote(unit)).toBe("Which colour?");
  expect(unitNote({ ...unit, note: "stopped" })).toBeNull();
});
