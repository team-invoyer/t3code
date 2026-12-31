import { RegistryContext } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type HarnessCardAction,
  type HarnessOwnerCard,
  HarnessWaitingError,
} from "@t3tools/contracts/harnessWaiting";
import type { TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useCard } from "./useCard";

const macA = EnvironmentId.make("env-a");
const macB = EnvironmentId.make("env-b");
const timeEntry = (hours: number, seen: string): HarnessOwnerCard => ({
  id: "card-1",
  threadId: "thread-1",
  ticketCode: "ABC-160",
  createdAt: "2026-12-29T10:00:00.000Z",
  unconfirmedAt: null,
  proposal: {
    kind: "timeEntry",
    hours,
    description: "Checked the export.",
    chain: null,
    runningTotal: null,
  },
  seen,
});
type Answer = AtomCommandResult<TicketWriteResult | null, unknown>;

async function setup(input: { readonly canWrite?: boolean } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  // Both computers know a card of the same id.
  const lists = new Map([
    [macA, [timeEntry(9, "a-1")]],
    [macB, [timeEntry(1.5, "b-1")]],
  ]);
  let answersReads = true;
  let failure: unknown = null;
  const cardsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(() => {
      const list = AsyncResult.success(lists.get(environmentId)!);
      if (failure !== null) {
        return AsyncResult.failure(Cause.fail(failure), { previousSuccess: Option.some(list) });
      }
      return answersReads ? list : AsyncResult.waiting(list);
    }),
  );
  const sent: unknown[] = [];
  const answers: ((result: Answer) => void)[] = [];
  let closed = 0;
  let current: ReturnType<typeof useCard>;
  function Probe() {
    current = useCard(
      { environmentId: macB, cardId: "card-1" },
      {
        cardsAtom,
        canWrite: input.canWrite ?? true,
        actOnCard: (target) => {
          sent.push(target);
          return new Promise((resolve) => answers.push(resolve));
        },
        onDone: () => {
          closed += 1;
        },
        now: () => new Date(2026, 11, 29, 16, 30),
      },
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <Probe />
      </RegistryContext.Provider>,
    ),
  );
  return {
    sent,
    closed: () => closed,
    seen: () => (current.card.kind === "shown" ? current.card.card.seen : current.card.kind),
    message: () => current.message,
    canAct: () => current.act !== null,
    /** Taps in one task, before React draws again. */
    tap: (action: HarnessCardAction, times = 1) => {
      const { act: run } = current;
      act(() => {
        for (let count = 0; count < times; count++) run?.(action);
      });
    },
    answer: (result: Answer) => act(async () => answers.shift()!(result)),
    /** The computer's list changes; the phone sees it once it reads the list again. */
    list: (...cards: ReadonlyArray<HarnessOwnerCard>) => {
      lists.set(macB, [...cards]);
    },
    /** The computer takes its time to answer, or has answered. */
    answersReads: async (next: boolean) => {
      answersReads = next;
      if (next) await act(async () => registry.refresh(cardsAtom(macB)));
    },
    readAgain: () => act(async () => registry.refresh(cardsAtom(macB))),
    /** The next reads fail like this. */
    readFails: (error: unknown) => {
      failure = error;
      return act(async () => registry.refresh(cardsAtom(macB)));
    },
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      registry.dispose();
    },
  };
}
const refused = (reason: HarnessWaitingError["reason"], detail: string) =>
  AsyncResult.failure<never, unknown>(
    Cause.fail(new HarnessWaitingError({ operation: "actOnCard", reason, detail })),
  );

it("books a card on its own computer, once", async () => {
  await using sheet = await setup();
  expect(sheet.seen()).toBe("b-1");
  sheet.tap("accept", 2);
  expect(sheet.sent).toEqual([
    { environmentId: macB, input: { id: "card-1", action: "accept", seen: "b-1" } },
  ]);
  await sheet.answer(AsyncResult.success({ outcome: "confirmed", message: "", code: null }));
  expect(sheet.closed()).toBe(1);
  sheet.tap("accept");
  expect(sheet.sent).toHaveLength(1);
});

it("puts a card aside until the next morning on this phone", async () => {
  await using sheet = await setup();
  sheet.tap("later");
  expect(sheet.sent).toEqual([
    {
      environmentId: macB,
      input: {
        id: "card-1",
        action: "later",
        seen: "b-1",
        until: new Date(2026, 11, 30, 9).toISOString(),
      },
    },
  ]);
  await sheet.answer(AsyncResult.success(null));
  expect(sheet.closed()).toBe(1);
});

it("sends nothing without a connection", async () => {
  await using sheet = await setup({ canWrite: false });
  expect(sheet.canAct()).toBe(false);
});

it("keeps the card it showed while the list changes under it", async () => {
  await using sheet = await setup();
  sheet.list(timeEntry(2, "b-2"));
  await sheet.readAgain();
  expect(sheet.seen()).toBe("b-1");
  sheet.tap("accept");
  expect(sheet.sent).toMatchObject([{ input: { seen: "b-1" } }]);
});

it("shows the new card, and says so, when the old one is stale", async () => {
  await using sheet = await setup();
  sheet.list(timeEntry(2, "b-2"));
  sheet.tap("accept");
  await sheet.answer(refused("stale", "The card changed since you opened it."));
  expect(sheet.seen()).toBe("b-2");
  expect(sheet.message()).toEqual({
    tone: "danger",
    text: "The card changed since you opened it.",
  });
  expect(sheet.closed()).toBe(0);
  sheet.tap("accept");
  expect(sheet.sent.at(-1)).toMatchObject({ input: { seen: "b-2" } });
});

it("does not show the stale card again while the new one is read", async () => {
  await using sheet = await setup();
  await sheet.answersReads(false);
  sheet.tap("accept");
  await sheet.answer(refused("stale", "The card changed since you opened it."));
  expect(sheet.seen()).toBe("reading");
  expect(sheet.canAct()).toBe(false);
  sheet.list(timeEntry(2, "b-2"));
  await sheet.answersReads(true);
  expect(sheet.seen()).toBe("b-2");
});

it("stays open when the write was not confirmed", async () => {
  await using sheet = await setup();
  sheet.list({ ...timeEntry(1.5, "b-1u"), unconfirmedAt: "2026-12-29T11:00:00.000Z" });
  sheet.tap("accept");
  await sheet.answer(
    AsyncResult.success({
      outcome: "not_confirmed",
      message: "Look in Invoyer first.",
      code: null,
    }),
  );
  expect(sheet.closed()).toBe(0);
  expect(sheet.message()).toEqual({ tone: "warning", text: "Look in Invoyer first." });
  expect(sheet.seen()).toBe("b-1u");
});

it("shows the ticket a Start made without its chat, and says why there is none", async () => {
  await using sheet = await setup();
  sheet.list({ ...timeEntry(1.5, "b-1t"), started: { code: "ABC-171", threadId: null } });
  sheet.tap("accept");
  await sheet.readAgain();
  expect(sheet.seen()).toBe("b-1");
  await sheet.answer(refused("write-failed", "ABC-171 was created, but its chat did not open."));
  expect(sheet.seen()).toBe("b-1t");
  expect(sheet.message()?.text).toContain("its chat did not open");
  expect(sheet.closed()).toBe(0);
});

it("says to check first when the answer is lost, and repeats nothing", async () => {
  await using sheet = await setup();
  sheet.tap("accept");
  await sheet.answer(AsyncResult.failure<never>(Cause.interrupt()));
  expect(sheet.message()?.text).toContain("Check first whether it was done.");
  expect(sheet.sent).toHaveLength(1);
  expect(sheet.closed()).toBe(0);
});

it("takes the card away once the computer refuses to show it, not when the connection is lost", async () => {
  await using sheet = await setup();
  await sheet.readFails(new Error("The connection dropped."));
  expect(sheet.seen()).toBe("b-1");
  expect(sheet.canAct()).toBe(true);
  await sheet.readFails(
    new EnvironmentAuthorizationError({
      message: "This phone may not read here.",
      requiredScope: AuthOrchestrationReadScope,
    }),
  );
  expect(sheet.seen()).toBe("unread");
  expect(sheet.canAct()).toBe(false);
});

it("says that a card is gone", async () => {
  await using sheet = await setup();
  sheet.list();
  sheet.tap("dismiss");
  await sheet.answer(refused("stale", "The card changed since you opened it."));
  expect(sheet.seen()).toBe("gone");
  expect(sheet.canAct()).toBe(false);
});

it("starts a suggestion as one whose whole brief was shown", async () => {
  await using sheet = await setup();
  sheet.list({
    ...timeEntry(1, "b-2"),
    proposal: {
      kind: "session",
      title: "Speed up the list",
      why: "It loads in 6 seconds.",
      prompt: "Find out why.",
      place: "newTicket",
      project: null,
      repository: null,
    },
    startsAt: "view",
  });
  sheet.tap("accept");
  await sheet.answer(refused("stale", "It changed."));
  sheet.tap("accept");
  expect(sheet.sent.at(-1)).toEqual({
    environmentId: macB,
    input: { id: "card-1", action: "accept", seen: "b-2", seenBrief: true },
  });
  await sheet.answer(refused("write-failed", "No answer."));
  sheet.tap("dismiss");
  expect(sheet.sent.at(-1)).toEqual({
    environmentId: macB,
    input: { id: "card-1", action: "dismiss", seen: "b-2" },
  });
});
