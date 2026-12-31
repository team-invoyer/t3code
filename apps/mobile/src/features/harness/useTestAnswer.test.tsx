import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HarnessTestsError, type HarnessTestAnswerResult } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useTestAnswer } from "./useTestAnswer";

const test = {
  environmentId: EnvironmentId.make("env-b"),
  ticket: "ABC-160",
  run: "3f9a2c1e",
  requestId: RuntimeRequestId.make("request-1"),
  options: ["Works, put it live", "Works, not live yet", "Not right"],
};
const { environmentId, options: _options, ...asked } = test;

async function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: unknown[] = [];
  const answers: ((result: AtomCommandResult<HarnessTestAnswerResult, unknown>) => void)[] = [];
  const answered: string[] = [];
  let elsewhere = 0;
  let canAnswer = true;
  let current: ReturnType<typeof useTestAnswer>;
  function Probe() {
    current = useTestAnswer(test, {
      canAnswer,
      send: (target) => {
        sent.push(target);
        return new Promise((resolve) => answers.push(resolve));
      },
      onAnswered: (label) => answered.push(label),
      onAnsweredElsewhere: () => (elsewhere += 1),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const draw = () => act(async () => root.render(<Probe />));
  await draw();
  return {
    sent,
    answered,
    elsewhere: () => elsewhere,
    now: () => ({ on: current.answer !== null, sending: current.sending, error: current.error }),
    /** Taps in one task, before React draws again. */
    tap: (...taps: ReadonlyArray<readonly [label: string, text?: string]>) => {
      const { answer } = current;
      act(() => {
        for (const [label, text] of taps) answer?.(label, text);
      });
    },
    settle: (result: AtomCommandResult<HarnessTestAnswerResult, unknown>) =>
      act(async () => answers.shift()!(result)),
    connect: async (next: boolean) => {
      canAnswer = next;
      await draw();
    },
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}
const merged = AsyncResult.success({ merged: { number: 48, sha: "0123456789abcdef" } });
const refused = AsyncResult.failure<never, HarnessTestsError>(
  Cause.fail(
    new HarnessTestsError({
      reason: "base-changed",
      detail: "main changed the same files. It is tested again first.",
    }),
  ),
);

it("sends the owner's word once, for the question that was on screen", async () => {
  await using screen = await setup();
  screen.tap(["Works, put it live"], ["Works, not live yet"]);
  expect(screen.sent).toEqual([
    { environmentId, input: { ...asked, label: "Works, put it live", text: null } },
  ]);
  expect(screen.now()).toEqual({ on: false, sending: "Works, put it live", error: null });
  await screen.settle(merged);
  expect(screen.answered).toEqual(["Works, put it live"]);
  // The question is still there until its computer says that it is gone.
  expect(screen.now()).toEqual({ on: false, sending: null, error: null });
});

it("takes another answer while the checks still run", async () => {
  await using screen = await setup();
  screen.tap(["Works, put it live"]);
  await screen.settle(AsyncResult.success({ merged: null, held: true }));
  expect(screen.answered).toEqual(["Works, put it live"]);
  expect(screen.now()).toEqual({ on: true, sending: null, error: null });
  screen.tap(["Not right", "The menu is empty"]);
  expect(screen.sent).toHaveLength(2);
});

it("says why a merge was refused, and takes another answer", async () => {
  await using screen = await setup();
  screen.tap(["Works, put it live"]);
  await screen.settle(refused);
  expect(screen.now()).toEqual({
    on: true,
    sending: null,
    error: "main changed the same files. It is tested again first.",
  });
  expect(screen.answered).toEqual([]);
  screen.tap(["Works, not live yet"]);
  expect(screen.now().error).toBeNull();
  expect(screen.sent).toHaveLength(2);
});

it("takes Not right only with a text, and no word that was not offered", async () => {
  await using screen = await setup();
  screen.tap(["Not right"], ["Not right", "  \n "], ["Urgent, put it live now"]);
  expect(screen.sent).toEqual([]);
  screen.tap(["Not right", " The brand is still there \n"]);
  expect(screen.sent).toEqual([
    {
      environmentId,
      input: { ...asked, label: "Not right", text: "The brand is still there" },
    },
  ]);
});

it("can be answered again after the connection was lost, but not without one", async () => {
  await using screen = await setup();
  screen.tap(["Works, put it live"]);
  await screen.settle(AsyncResult.failure<never>(Cause.interrupt()));
  expect(screen.now()).toMatchObject({ on: true, sending: null });
  expect(screen.now().error).toContain("counts only once");
  await screen.connect(false);
  expect(screen.now().on).toBe(false);
});

it("finds no fault when another window was first: that answer shows by itself", async () => {
  await using screen = await setup();
  screen.tap(["Works, put it live"]);
  const detail = "You answered this already: Works, not live yet";
  await screen.settle(
    AsyncResult.failure<never, HarnessTestsError>(
      Cause.fail(new HarnessTestsError({ reason: "closed", detail })),
    ),
  );
  // The question can still be open: the other answer may yet be refused.
  expect(screen.now()).toEqual({ on: true, sending: null, error: null });
  expect(screen.answered).toEqual([]);
  expect(screen.elsewhere()).toBe(1);
});
