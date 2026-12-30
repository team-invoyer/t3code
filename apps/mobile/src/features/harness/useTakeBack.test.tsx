import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HarnessTestsError } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useTakeBack } from "./useTakeBack";

const environmentId = EnvironmentId.make("env-b");
const waiting = { environmentId, ticket: "ABC-338", run: "3f9a2c1e", since: "10:00" };
type Answer = AtomCommandResult<{ readonly said?: string }, unknown>;

async function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: unknown[] = [];
  const answers: ((result: Answer) => void)[] = [];
  const dialogs: { readonly onConfirm: () => void; readonly onCancel: () => void }[] = [];
  let visits = 0;
  let props: { step: Parameters<typeof useTakeBack>[0]; canSend: boolean } = {
    step: waiting,
    canSend: true,
  };
  let current: ReturnType<typeof useTakeBack>;
  function Probe() {
    current = useTakeBack(props.step, {
      canSend: props.canSend,
      ask: (dialog) => dialogs.push(dialog),
      send: (target) => {
        sent.push(target);
        return new Promise((resolve) => answers.push(resolve));
      },
      recordVisit: () => (visits += 1),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const draw = (next: Partial<typeof props> = {}) => {
    props = { ...props, ...next };
    return act(async () => root.render(<Probe />));
  };
  await draw();
  return {
    sent,
    dialogs,
    draw,
    said: () => current.said,
    now: () => ({ on: current.press !== null, busy: current.busy, error: current.error, visits }),
    /** Taps in one task, before React draws again. */
    tap: (times = 1) => {
      const { press } = current;
      act(() => {
        for (let n = 0; n < times; n += 1) press?.();
      });
    },
    choose: (choice: "onConfirm" | "onCancel", dialog = dialogs.at(-1)!) =>
      act(() => dialog[choice]()),
    settle: (result: Answer) => act(async () => answers.shift()!(result)),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}
const refused = (reason: HarnessTestsError["reason"], detail: string) =>
  AsyncResult.failure<never, HarnessTestsError>(
    Cause.fail(new HarnessTestsError({ reason, detail })),
  );

it("asks first, and sends nothing when the owner thinks better of it", async () => {
  await using screen = await setup();
  screen.tap();
  expect(screen.dialogs).toHaveLength(1);
  screen.choose("onCancel");
  expect(screen.sent).toEqual([]);
  expect(screen.now()).toEqual({ on: true, busy: false, error: null, visits: 0 });
  screen.tap();
  expect(screen.dialogs).toHaveLength(2);
});

it("a double tap asks once and sends once, and it counts as a visit once it worked", async () => {
  await using screen = await setup();
  screen.tap(2);
  expect(screen.dialogs).toHaveLength(1);
  screen.choose("onConfirm");
  screen.choose("onConfirm");
  expect(screen.sent).toEqual([{ environmentId, input: { ticket: "ABC-338", run: "3f9a2c1e" } }]);
  expect(screen.now()).toEqual({ on: false, busy: true, error: null, visits: 0 });
  await screen.settle(AsyncResult.success({}));
  // The step still shows until its computer says that it is gone.
  expect(screen.now()).toEqual({ on: false, busy: false, error: null, visits: 1 });
});

it("takes back the next step too, when the owner allowed it again", async () => {
  await using screen = await setup();
  screen.tap();
  screen.choose("onConfirm");
  await screen.settle(AsyncResult.success({}));
  await screen.draw({ step: { ...waiting, since: "11:00" } });
  expect(screen.now().on).toBe(true);
  screen.tap();
  expect(screen.dialogs).toHaveLength(2);
  screen.choose("onConfirm");
  expect(screen.sent).toHaveLength(2);
});

it("says in the computer's words why it is too late, also once the step is gone", async () => {
  await using screen = await setup();
  screen.tap();
  screen.choose("onConfirm");
  const late = "Mac B is at its live step now.";
  await screen.settle(refused("closed", late));
  expect(screen.now()).toEqual({ on: true, busy: false, error: late, visits: 0 });
  const unheard = "Mac B leaves it alone now, but the chat did not hear it. Tell the chat.";
  screen.tap();
  screen.choose("onConfirm");
  expect(screen.now().error).toBeNull();
  await screen.settle(refused("unexpected", unheard));
  await screen.draw({ step: { ...waiting, since: "" } });
  expect(screen.now()).toMatchObject({ error: unheard, visits: 0 });
});

it("keeps what the computer said about it until another step comes", async () => {
  await using screen = await setup();
  screen.tap();
  screen.choose("onConfirm");
  const said = "It is merged already. Mac B does nothing on the live system.";
  await screen.settle(AsyncResult.success({ said }));
  await screen.draw({ step: { ...waiting, since: null } });
  expect(screen.said()).toBe(said);
  await screen.draw({ step: { ...waiting, since: "11:00" } });
  expect(screen.said()).toBeNull();
  await screen.draw({ step: { ...waiting, since: null } });
  expect(screen.said()).toBeNull();
});

it("is off without a connection or the right to it", async () => {
  await using screen = await setup();
  await screen.draw({ canSend: false });
  expect(screen.now().on).toBe(false);
});
