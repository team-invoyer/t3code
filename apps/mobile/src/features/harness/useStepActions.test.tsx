import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useStepActions } from "./useStepActions";

const threadRef = {
  environmentId: EnvironmentId.make("env-a"),
  threadId: ThreadId.make("thread-1"),
};
const ask = (...actions: string[]): HarnessNextStep => ({
  kind: "ask",
  ask: "Start the test?",
  recap: "The code is ready.",
  actions,
  canMerge: false,
});
const stage: HarnessNextStep = {
  kind: "stage",
  stage: 6,
  stageLabel: null,
  failed: false,
  note: null,
};
const merge: HarnessNextStep = {
  kind: "merge",
  pullRequest: 48,
  stage: 9,
  files: null,
  lines: null,
};
type Result = AtomCommandResult<unknown, unknown>;

function setup(input: {
  readonly step: HarnessNextStep;
  readonly asideUntil?: string;
  readonly place?: "chat" | "row";
  readonly canWrite?: boolean;
  readonly mayMerge?: boolean;
}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: { readonly to: string; readonly target: unknown }[] = [];
  const answers: ((result: Result) => void)[] = [];
  const command = (to: string) => (target: unknown) => {
    sent.push({ to, target });
    return new Promise<Result>((resolve) => answers.push(resolve));
  };
  let ids = 0;
  let seen = 0;
  let mergeOpened = 0;
  let visits = 0;
  const opened: string[] = [];
  let current: ReturnType<typeof useStepActions>;
  function Probe() {
    current = useStepActions(
      {
        threadRef,
        step: {
          threadId: threadRef.threadId,
          since: "2026-12-29T10:00:00.000Z",
          asideUntil: input.asideUntil ?? null,
          step: input.step,
        },
        place: input.place ?? "chat",
      },
      {
        canWrite: input.canWrite ?? true,
        runtimeMode: "full-access",
        startTurn: command("startTurn"),
        snooze: command("snooze"),
        unsnooze: command("unsnooze"),
        seeChanges: () => {
          seen += 1;
        },
        openMerge:
          input.mayMerge === false
            ? null
            : () => {
                mergeOpened += 1;
              },
        looksRight: () => command("looksRight")(null),
        sayWrong: () => opened.push("what is wrong"),
        recordVisit: () => {
          visits += 1;
        },
        openSubSession: (threadId) => opened.push(threadId),
        newId: () => `id-${++ids}`,
        now: () => new Date(2026, 11, 29, 15, 0),
      },
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  const button = (label: string) => current.buttons.find((candidate) => candidate.label === label)!;
  return {
    sent,
    labels: () => current.buttons.map(({ label }) => label),
    button,
    error: () => current.error,
    changesSeen: () => seen,
    mergeOpened: () => mergeOpened,
    visits: () => visits,
    opened,
    /** The swipe of a list row. */
    swipeLater: () => act(() => current.later?.onPress()),
    canSwipeLater: () => current.later !== null && !current.later.disabled,
    /** Taps in one task, before React draws again. */
    tap: (label: string, times = 1) => {
      const { onPress } = button(label);
      act(() => {
        for (let count = 0; count < times; count++) onPress();
      });
    },
    answer: (result: Result) => act(async () => answers.shift()!(result)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it.each(["chat", "row"] as const)(
  "asks for the owner's look at the live version once, and again after an error (%s)",
  async (place) => {
    const look = { ...stage, stage: 11, look: { what: null } } satisfies HarnessNextStep;
    using view = setup({ step: look, place });
    expect(view.labels()).toEqual(["Something is wrong", "Looks right"]);
    view.tap("Looks right", 2);
    expect(view.sent.map(({ to }) => to)).toEqual(["looksRight"]);
    await view.answer(AsyncResult.failure(Cause.fail(new Error("Invoyer did not answer."))));
    expect(view.error()).toBe("Invoyer did not answer.");
    expect(view.button("Looks right").disabled).toBe(false);
    view.tap("Something is wrong");
    expect(view.opened).toEqual(["what is wrong"]);
  },
);

it("offers a list no answer about what is not live yet, or stopped on the way", () => {
  const notLiveYet: HarnessNextStep = {
    kind: "none",
    recap: null,
    reportsTo: null,
    parked: true,
  };
  using row = setup({ step: notLiveYet, place: "row" });
  expect(row.labels()).toEqual([]);
  const stopped = { ...stage, liveStopped: { computer: "Mac B", command: "rm -rf cache" } };
  using stoppedRow = setup({ step: stopped, place: "row" });
  expect(stoppedRow.labels()).toEqual([]);
  // In the chat both have a button of their own, which every place shares.
  for (const step of [stopped, notLiveYet]) {
    using chat = setup({ step });
    expect(chat.labels()).toEqual([]);
  }
});

it("names for each answer to the chat what it answers, so that no stray tap gives one", () => {
  using screen = setup({ step: ask("Start", "Wait") });
  expect(screen.button("Start").answers).toBe("thread-1 2026-12-29T10:00:00.000Z Start");
  expect(screen.button("Wait").answers).toBe("thread-1 2026-12-29T10:00:00.000Z Wait");
  using next = setup({ step: stage });
  expect(next.button("Continue").answers).toContain("Continue");
  expect(next.button("Later").answers).toBeUndefined();
});

it("shows a button in the owner's words and sends the agent's", () => {
  using bar = setup({ step: ask("Start smoke test") });
  expect(bar.labels()).toEqual(["Start test"]);
  bar.tap("Start test");
  expect(bar.sent).toEqual([
    {
      to: "startTurn",
      target: expect.objectContaining({
        input: expect.objectContaining({
          message: expect.objectContaining({ text: "Start smoke test" }),
        }),
      }),
    },
  ]);
});

it("sends a wrap-up button as a click", () => {
  using bar = setup({ step: ask("Start test", "Not now") });
  expect(bar.labels()).toEqual(["Not now", "Start test"]);
  bar.tap("Start test");
  expect(bar.sent).toEqual([
    {
      to: "startTurn",
      target: {
        environmentId: threadRef.environmentId,
        input: expect.objectContaining({
          threadId: threadRef.threadId,
          message: {
            messageId: expect.stringMatching(/^message:wrap-up:/),
            role: "user",
            text: "Start test",
            attachments: [],
          },
          runtimeMode: "full-access",
          dispatchMode: "queue",
          creationSource: "mobile",
          resendAfterSocketLoss: false,
        }),
      },
    },
  ]);
});

it("sends nothing while the chat's computer is not connected", () => {
  using bar = setup({ step: ask("Start test"), canWrite: false });
  expect(bar.button("Start test").disabled).toBe(true);
  bar.tap("Start test");
  expect(bar.sent).toEqual([]);
});

it("sends once for two quick taps, and not again after it worked", async () => {
  using bar = setup({ step: ask("Start test", "Not now") });
  bar.tap("Start test", 2);
  expect(bar.sent).toHaveLength(1);
  // The other answer must not follow either; new buttons come with the chat's next step.
  await bar.answer(AsyncResult.success(null));
  bar.tap("Start test");
  bar.tap("Not now");
  expect(bar.sent).toHaveLength(1);
});

it("sends the same message again after a lost answer, so the chat gets it once", async () => {
  using bar = setup({ step: ask("Start test") });
  bar.tap("Start test");
  await bar.answer(AsyncResult.failure(Cause.interrupt()));
  expect(bar.error()).toContain("connection was lost");
  bar.tap("Start test");
  expect(bar.sent).toHaveLength(2);
  expect(bar.sent[1]).toEqual(bar.sent[0]);
});

it("puts a chat aside until the morning, and brings it back", () => {
  using waiting = setup({ step: stage });
  expect(waiting.labels()).toEqual(["Later", "Continue"]);
  waiting.tap("Later");
  expect(waiting.sent).toEqual([
    {
      to: "snooze",
      target: {
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          snoozedUntil: new Date(2026, 11, 30, 9, 0).toISOString(),
        },
      },
    },
  ]);
  using aside = setup({ step: stage, asideUntil: "2026-12-30T08:00:00.000Z" });
  expect(aside.labels()).toEqual(["Bring back"]);
  aside.tap("Bring back");
  expect(aside.sent.map(({ to }) => to)).toEqual(["unsnooze"]);
});

it.each([
  ["merge, in the chat", { step: merge }, ["Later", "See the changes", "Merge"]],
  [
    "merge, on a phone that may not",
    { step: merge, mayMerge: false },
    ["Later", "See the changes"],
  ],
  // The row itself opens the merge, and a swipe puts a chat aside.
  ["merge, in a row", { step: merge, place: "row" }, []],
  ["a ticket's stage, in a row", { step: stage, place: "row" }, ["Continue"]],
  // The row opens its chat, where there is room for them.
  ["long answers, in a row", { step: ask("A".repeat(20), "B".repeat(20)), place: "row" }, []],
  ["settings", { step: { kind: "request", request: "settings", questions: 0, signoff: null } }, []],
  ["a chat at work", { step: { kind: "working", plan: null } }, []],
] as const)("offers the right buttons for %s", (_, input, labels) => {
  using bar = setup(input);
  expect(bar.labels()).toEqual(labels);
});

it("opens the changes without a connection: that is no write", () => {
  using bar = setup({ step: merge, canWrite: false });
  expect(bar.button("Later").disabled).toBe(true);
  bar.tap("See the changes");
  expect(bar.changesSeen()).toBe(1);
});

it("only opens the merge, and not without a connection", () => {
  using bar = setup({ step: merge });
  bar.tap("Merge");
  expect(bar.mergeOpened()).toBe(1);
  expect(bar.sent).toEqual([]);
  using lost = setup({ step: merge, canWrite: false });
  expect(lost.button("Merge").disabled).toBe(true);
});

it("records a visit when a chat is answered from a list, once that worked", async () => {
  using row = setup({ step: ask("Start test"), place: "row" });
  row.tap("Start test");
  await row.answer(AsyncResult.failure(Cause.interrupt()));
  expect(row.visits()).toBe(0);
  row.tap("Start test");
  await row.answer(AsyncResult.success(null));
  expect(row.visits()).toBe(1);

  using swiped = setup({ step: merge, place: "row" });
  swiped.swipeLater();
  expect(swiped.sent.map(({ to }) => to)).toEqual(["snooze"]);
  await swiped.answer(AsyncResult.success(null));
  expect(swiped.visits()).toBe(1);

  // An open chat records its own.
  using chat = setup({ step: ask("Start test") });
  chat.tap("Start test");
  await chat.answer(AsyncResult.success(null));
  expect(chat.visits()).toBe(0);
});

it("swipes a chat aside only while it waits and its computer is there", () => {
  using lost = setup({ step: stage, place: "row", canWrite: false });
  expect(lost.canSwipeLater()).toBe(false);
  using aside = setup({ step: stage, place: "row", asideUntil: "2026-12-30T08:00:00.000Z" });
  expect(aside.canSwipeLater()).toBe(false);
  using working = setup({ step: { kind: "working", plan: null }, place: "row" });
  expect(working.canSwipeLater()).toBe(false);
});

const liveBroken = { why: "No price." };
it.each<readonly [string, HarnessNextStep, labels: ReadonlyArray<string>]>([
  // An older server says it only of this kind.
  ["a stage, from an older server", { ...stage, stage: 11, test: "liveBad" }, ["Continue"]],
  ["a stage", { ...stage, stage: 11, liveBroken }, ["Continue"]],
  ["a merge", { ...merge, liveBroken }, ["See the changes", "Merge"]],
  ["an ask", { ...ask("Roll it back", "Repair it"), liveBroken }, ["Repair it", "Roll it back"]],
  ["a blocked ticket", { kind: "unblock", reason: "Which version?", liveBroken }, []],
])("offers no way to put a broken live version off: %s", (_, step, labels) => {
  expect(setup({ step }).labels()).toEqual(labels);
  expect(setup({ step, place: "row" }).canSwipeLater()).toBe(false);
});

it("opens the sub-session of a request its ticket's chat has no card for, also without a connection", () => {
  const from = { threadId: "cart", title: "Cart" };
  const asks = (request: "secret" | "command"): HarnessNextStep => ({
    kind: "request",
    request,
    questions: 1,
    signoff: null,
    from,
  });
  using bar = setup({ step: asks("secret"), canWrite: false });
  expect(bar.labels()).toEqual(["Open the sub-session"]);
  bar.tap("Open the sub-session");
  expect(bar.opened).toEqual(["cart"]);
  expect(bar.sent).toEqual([]);
  using approval = setup({ step: asks("command") });
  expect(approval.labels()).toEqual([]);
  // A row of the list leads to the ticket's chat, which has the button.
  using row = setup({ step: asks("secret"), place: "row" });
  expect(row.labels()).toEqual([]);
});

it.each([
  [
    { kind: "mergeBlocked", pullRequest: 2, reason: "checks", on: null },
    "Fix it",
    "The checks of pull request 2 failed. Find out why, repair it and go on.",
  ],
  [
    { kind: "unblock", reason: "2 parked questions" },
    "Ask me",
    "Ask me your parked questions now.",
  ],
] as const)("has the chat act on %o with one tap, in a list too", (step, label, text) => {
  for (const place of ["chat", "row"] as const) {
    using bar = setup({ step, place });
    expect(bar.labels()).toEqual([label]);
    bar.tap(label);
    expect(bar.sent).toMatchObject([{ to: "startTurn", target: { input: { message: { text } } } }]);
  }
});
