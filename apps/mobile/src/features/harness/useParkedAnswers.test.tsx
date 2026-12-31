import { RegistryContext } from "@effect/atom-react";
import type { ParkedQuestion } from "@t3tools/client-runtime/harness/ticket-detail";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HarnessUnitError } from "@t3tools/contracts/harnessUnits";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { clearParkedAnswers, useParkedAnswers } from "./useParkedAnswers";

const HOME = EnvironmentId.make("mac-b");
const question = (text: string, unit: string | null = "unit-1"): ParkedQuestion => ({
  unit,
  // Two units of one ticket can bear the same name.
  unitTitle: unit === null ? null : "Unit",
  question: text,
});
const CSV = question("CSV or XLSX?");
const ZERO = question("Show zero rows?");
const LATE = question("Which year?");

type Answer = AtomCommandResult<{ readonly coordinatorThreadId: string }, unknown>;
const refused = (reason: HarnessUnitError["reason"]): Answer =>
  AsyncResult.failure(
    Cause.fail(new HarnessUnitError({ operation: "answerParked", reason, detail: "Busy." })),
  );

function setup(start: ReadonlyArray<ParkedQuestion>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  const requests: object[] = [];
  const answers: ((answer: Answer) => void)[] = [];
  const told = { sent: 0, reread: 0 };
  const chats: string[] = [];
  let crash: (cause: unknown) => void = () => {};
  let current: ReturnType<typeof useParkedAnswers>;
  function Probe(props: { readonly open: ReadonlyArray<ParkedQuestion>; readonly on: boolean }) {
    current = useParkedAnswers(
      { environmentId: HOME, code: "ABC-160", questions: props.open },
      {
        canSend: props.on,
        answerParked: (target) => {
          requests.push(target);
          return new Promise((resolve, reject) => {
            answers.push(resolve);
            crash = reject;
          });
        },
        onSent: (threadId) => {
          told.sent += 1;
          chats.push(threadId);
        },
        reread: () => (told.reread += 1),
      },
    );
    return null;
  }
  let root = createRoot(document.createElement("div"));
  let shown = { open: start, on: true };
  const show = (next: Partial<typeof shown> = {}) => {
    shown = { ...shown, ...next };
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <Probe {...shown} />
        </RegistryContext>,
      ),
    );
  };
  show();
  return {
    get now() {
      return current;
    },
    registry,
    requests,
    told,
    chats,
    show,
    /** Swiped away and opened again. */
    reopen: () => {
      act(() => root.unmount());
      root = createRoot(document.createElement("div"));
      show();
    },
    act: (work: () => void) => act(work),
    answer: (text: string) => {
      act(() => current.setText(text));
      act(() => current.answer!());
    },
    settle: (result: Answer) => act(async () => answers.shift()!(result)),
    crash: () => act(async () => crash(new Error("broken"))),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

const batch = (...answers: ReadonlyArray<readonly [ParkedQuestion, string | null]>) => ({
  environmentId: HOME,
  input: {
    ticket: "ABC-160",
    answers: answers.map(([{ question, unit }, answer]) => ({ unit, question, answer })),
  },
});

it("asks one at a time and sends all answers once, to the ticket's computer, after the last", async () => {
  using sheet = setup([CSV, ZERO]);
  expect(sheet.now).toMatchObject({ current: CSV, position: 1, total: 2, last: false });
  sheet.answer(" CSV ");
  expect(sheet.requests).toEqual([]);
  expect(sheet.now).toMatchObject({ current: ZERO, position: 2, text: "", last: true });
  expect(sheet.now.answer).toBeNull();
  // Two taps arrive before React draws the first one.
  const skip = sheet.now.skip!;
  sheet.act(() => {
    skip();
    skip();
  });
  expect(sheet.requests).toEqual([batch([CSV, "CSV"], [ZERO, null])]);
  await sheet.settle(AsyncResult.success({ coordinatorThreadId: "thread-1" }));
  expect(sheet.told.sent).toBe(1);
  // The chat they went to, for the visit that is recorded there.
  expect(sheet.chats).toEqual(["thread-1"]);
});

it("a quick tap on Skip does not undo the answer just given", () => {
  using sheet = setup([CSV, ZERO]);
  sheet.act(() => sheet.now.setText("CSV"));
  const { answer, skip } = sheet.now;
  sheet.act(() => {
    answer!();
    skip!();
  });
  expect(sheet.now).toMatchObject({ current: ZERO, position: 2 });
  sheet.answer("no");
  expect(sheet.requests).toEqual([batch([CSV, "CSV"], [ZERO, "no"])]);
});

it("a second quick tap never skips the question nobody has seen", () => {
  using sheet = setup([CSV, ZERO, LATE]);
  const skip = sheet.now.skip!;
  sheet.act(() => {
    skip();
    skip();
  });
  expect(sheet.now).toMatchObject({ current: ZERO, position: 2 });
});

it("asks a question that came meanwhile too, before anything is sent", () => {
  using sheet = setup([CSV, ZERO]);
  sheet.answer("CSV");
  sheet.show({ open: [LATE, CSV, ZERO] });
  expect(sheet.now).toMatchObject({ current: LATE, position: 2, total: 3 });
  sheet.answer("2027");
  sheet.answer("no");
  expect(sheet.requests).toEqual([batch([LATE, "2027"], [CSV, "CSV"], [ZERO, "no"])]);
});

it("never puts what was typed for one question under another", () => {
  using sheet = setup([CSV]);
  sheet.act(() => sheet.now.setText("CSV"));
  // One that comes in front waits its turn.
  sheet.show({ open: [LATE, CSV] });
  expect(sheet.now).toMatchObject({ current: CSV, text: "CSV", total: 2, last: false });
  sheet.show({ open: [LATE] });
  expect(sheet.now).toMatchObject({ current: LATE, text: "", answer: null });
});

it("keeps every answer when sending fails or the sheet is swiped away", async () => {
  using sheet = setup([CSV, ZERO]);
  sheet.answer("CSV");
  sheet.reopen();
  sheet.answer("no");
  await sheet.settle(refused("not-delivered"));
  expect(sheet.now).toMatchObject({
    current: ZERO,
    text: "no",
    problem: "Units answerParked failed: Busy.",
  });
  sheet.act(() => sheet.now.answer!());
  expect(sheet.requests[1]).toEqual(sheet.requests[0]);
});

it("sends nothing without a connection, also not by itself once it is back", () => {
  using sheet = setup([CSV]);
  sheet.act(() => sheet.now.setText("CSV"));
  const answer = sheet.now.answer!;
  sheet.show({ on: false });
  expect(sheet.now.answer).toBeNull();
  expect(sheet.now.skip).toBeNull();
  sheet.show({ on: true });
  expect(sheet.requests).toEqual([]);
  expect(sheet.now.text).toBe("CSV");
  sheet.act(answer);
  expect(sheet.requests).toHaveLength(1);
});

// The other one was answered at the computer, or its unit was dropped.
it("still sends the answers it has when the open question goes away", () => {
  using sheet = setup([CSV, ZERO]);
  sheet.answer("CSV");
  sheet.show({ open: [CSV] });
  expect(sheet.now).toMatchObject({ current: CSV, text: "CSV", position: 1, total: 1, last: true });
  sheet.act(() => sheet.now.answer!());
  expect(sheet.requests).toEqual([batch([CSV, "CSV"])]);
});

it("answers the same question of two units each by itself", () => {
  const theirs = question("CSV or XLSX?", "unit-2");
  using sheet = setup([CSV, theirs]);
  expect(sheet.now).toMatchObject({ total: 2, last: false });
  sheet.answer("CSV");
  sheet.answer("XLSX");
  expect(sheet.requests).toEqual([batch([CSV, "CSV"], [theirs, "XLSX"])]);
});

it("says that a question from the handoff belongs to no unit", () => {
  const handoffs = question("Ship to Latvia?", null);
  using sheet = setup([handoffs]);
  sheet.answer("Yes");
  expect(sheet.requests).toEqual([batch([handoffs, "Yes"])]);
});

it("shows what was parked while the answers were on their way", async () => {
  using sheet = setup([CSV]);
  sheet.answer("CSV");
  sheet.show({ open: [CSV, LATE] });
  await sheet.settle(AsyncResult.success({ coordinatorThreadId: "thread-1" }));
  expect(sheet.requests).toEqual([batch([CSV, "CSV"])]);
  expect(sheet.now).toMatchObject({ current: LATE, total: 1 });
});

it("reads the questions again when they are not open any more", async () => {
  using sheet = setup([CSV]);
  sheet.answer("CSV");
  await sheet.settle(refused("invalid"));
  expect(sheet.told).toEqual({ sent: 0, reread: 1 });
});

it("sends a question once that two entries repeat", () => {
  using sheet = setup([CSV, CSV]);
  expect(sheet.now).toMatchObject({ total: 1, last: true });
  sheet.answer("CSV");
  expect(sheet.requests).toEqual([batch([CSV, "CSV"])]);
});

// The handoff in Invoyer goes on listing it until the ticket's chat writes a new one.
it("does not ask what was sent a second time", async () => {
  using sheet = setup([CSV]);
  sheet.answer("CSV");
  await sheet.settle(AsyncResult.success({ coordinatorThreadId: "thread-1" }));
  expect(sheet.now).toMatchObject({ current: null, total: 0 });
  sheet.show({ open: [CSV, LATE] });
  expect(sheet.now).toMatchObject({ current: LATE, total: 1 });
});

it("sends what the box holds when it is tapped, also what the keyboard corrected just before", () => {
  using sheet = setup([CSV]);
  sheet.act(() => sheet.now.setText("CSW"));
  sheet.act(() => {
    sheet.now.setText("CSV");
    sheet.now.answer!();
  });
  expect(sheet.requests).toEqual([batch([CSV, "CSV"])]);
});

it.each([
  ["the reply is lost", AsyncResult.failure<never>(Cause.interrupt())],
  ["the server fails after it told the chat", refused("unexpected")],
])("never sends again by itself when %s, and looks whether they arrived", async (_, result) => {
  using sheet = setup([CSV]);
  sheet.answer("CSV");
  await sheet.settle(result);
  expect(sheet.told).toEqual({ sent: 0, reread: 1 });
  expect(sheet.now.problem).toContain("before you send them again");
  expect(sheet.requests).toHaveLength(1);
  // They had arrived: nothing is left to send.
  sheet.show({ open: [] });
  expect(sheet.now).toMatchObject({ current: null, problem: null, answer: null, skip: null });
});

it("is never stuck on sending", async () => {
  using sheet = setup([CSV]);
  sheet.answer("CSV");
  expect(sheet.now.sending).toBe(true);
  await sheet.crash();
  expect(sheet.now).toMatchObject({ sending: false, text: "CSV" });
});

it("forgets the answers with their computer, also those on their way", async () => {
  using sheet = setup([CSV, ZERO]);
  sheet.answer("Yes");
  sheet.act(() => clearParkedAnswers(sheet.registry, HOME));
  expect(sheet.now).toMatchObject({ position: 1, text: "" });
  sheet.answer("Yes");
  sheet.answer("Blue");
  sheet.act(() => clearParkedAnswers(sheet.registry, HOME));
  await sheet.crash();
  expect(sheet.now).toMatchObject({ position: 1, text: "", sending: false, problem: null });
  sheet.answer("Yes");
  sheet.act(() => clearParkedAnswers(sheet.registry, EnvironmentId.make("mac-a")));
  expect(sheet.now.position).toBe(2);
});
