import type { SessionCard } from "@t3tools/client-runtime/harness/waiting-items";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type HarnessCardAction, HarnessWaitingError } from "@t3tools/contracts/harnessWaiting";
import type { TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useSuggestion } from "./useSuggestion";

const macB = EnvironmentId.make("env-b");
const suggested = (seen: string, rest: Partial<SessionCard> = {}): SessionCard => ({
  id: "s1",
  threadId: "thread-1",
  ticketCode: "ABC-160",
  createdAt: "2026-12-29T10:00:00.000Z",
  unconfirmedAt: null,
  startsAt: "row",
  seen,
  proposal: {
    kind: "session",
    title: "Speed up the list",
    why: "It loads in 6 seconds.",
    prompt: "Find out why.",
    place: "newTicket",
    project: { id: 7, name: "Shop" },
    repository: null,
  },
  ...rest,
});
type Answer = AtomCommandResult<TicketWriteResult | null, unknown>;

function setup(start: { readonly canWrite?: boolean } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: unknown[] = [];
  const answers: ((result: Answer) => void)[] = [];
  let reread = 0;
  let opened = 0;
  let current: ReturnType<typeof useSuggestion>;
  function Probe(props: { readonly card: SessionCard }) {
    current = useSuggestion(
      { environmentId: macB, card: props.card },
      {
        canWrite: start.canWrite ?? true,
        actOnCard: (target) => {
          sent.push(target);
          return new Promise((resolve) => answers.push(resolve));
        },
        reread: () => (reread += 1),
        openBrief: () => (opened += 1),
        now: () => new Date(2026, 11, 29, 16, 30),
      },
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const list = (card: SessionCard) => act(() => root.render(<Probe card={card} />));
  list(suggested("1"));
  return {
    sent,
    rereads: () => reread,
    opened: () => opened,
    get now() {
      return current;
    },
    /** What the computer lists now. */
    list,
    /** Taps in one task, before React draws again. */
    tap: (action: HarnessCardAction, times = 1) => {
      const { act: run } = current;
      act(() => {
        for (let count = 0; count < times; count++) run?.(action);
      });
    },
    answer: (result: Answer) => act(async () => answers.shift()!(result)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}
const written = AsyncResult.success({
  outcome: "confirmed",
  message: "",
  code: "ABC-171",
} as const);
const answerOf = (action: HarnessCardAction, seen: string) => ({
  environmentId: macB,
  input: { id: "s1", action, seen },
});

it("starts what is on screen, once, and stays off until the list moved on", async () => {
  using row = setup();
  row.tap("accept", 2);
  expect(row.sent).toEqual([answerOf("accept", "1")]);
  expect(row.now).toMatchObject({ running: "accept", act: null });
  await row.answer(written);
  expect(row.rereads()).toBe(1);
  expect(row.now).toMatchObject({ running: null, act: null, error: null });
});

it.each<Partial<SessionCard>>([{ startsAt: "view" }, { startsAt: undefined }])(
  "opens the whole brief in place of a start when it asks for that: %j",
  (where) => {
    using row = setup();
    const { startsAt: _, ...card } = suggested("1");
    row.list({ ...card, ...(where.startsAt && { startsAt: where.startsAt }) });
    row.tap("accept");
    expect(row.opened()).toBe(1);
    expect(row.sent).toEqual([]);
    // Nothing went out, so its other answers still count.
    row.tap("dismiss");
    expect(row.sent).toEqual([answerOf("dismiss", "1")]);
  },
);

it("comes back in the morning after Later", () => {
  using row = setup();
  row.tap("later");
  expect(row.sent).toEqual([
    {
      environmentId: macB,
      input: { ...answerOf("later", "1").input, until: new Date(2026, 11, 30, 9).toISOString() },
    },
  ]);
});

it("still says why its chat did not open once the list has the ticket, and can be dismissed", async () => {
  using row = setup();
  row.tap("accept");
  await row.answer(
    AsyncResult.failure(
      Cause.fail(
        new HarnessWaitingError({
          operation: "actOnCard",
          reason: "write-failed",
          detail: "ABC-171 was created, but its chat did not open: no account.",
        }),
      ),
    ),
  );
  row.list(suggested("2", { started: { code: "ABC-171", threadId: null } }));
  expect(row.now.error).toContain("no account");
  row.tap("dismiss");
  expect(row.sent.at(-1)).toEqual(answerOf("dismiss", "2"));
});

it("can be answered again when Invoyer did not confirm", async () => {
  using row = setup();
  row.tap("accept");
  await row.answer(
    AsyncResult.success({ outcome: "not_confirmed", message: "Check Invoyer.", code: null }),
  );
  expect(row.now.act).toBeNull();
  row.list(suggested("2", { unconfirmedAt: "2026-12-29T16:30:00.000Z" }));
  row.tap("dismiss");
  expect(row.sent.at(-1)).toEqual(answerOf("dismiss", "2"));
});

it("takes no answer while its computer does not", () => {
  using row = setup({ canWrite: false });
  expect(row.now.act).toBeNull();
});
