import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HarnessTestsError } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useHeldAnswer, useTakenBack } from "./useHeldAnswer";

const test = { environmentId: EnvironmentId.make("env-b"), ticket: "ABC-160", run: "3f9a2c1e" };
const { environmentId, ...input } = test;
type Said = { readonly said?: string };

/** The test's page with a yes that waits for checks, and the sheet over it. */
async function setup(requestId: string) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const id = RuntimeRequestId.make(requestId);
  const sent: unknown[] = [];
  const answers: ((result: AtomCommandResult<Said, unknown>) => void)[] = [];
  let held: string | null = "2026-12-30T10:00:00.000Z";
  let page: ReturnType<typeof useHeldAnswer>;
  let sheet: ReturnType<typeof useTakenBack>;
  let elsewhere: ReturnType<typeof useTakenBack>;
  function Page() {
    page = useHeldAnswer(
      { ...test, requestId: id, since: held },
      {
        canSend: true,
        send: (target) => {
          sent.push(target);
          return new Promise((resolve) => answers.push(resolve));
        },
      },
    );
    return null;
  }
  function Sheet() {
    sheet = useTakenBack(environmentId, id);
    elsewhere = useTakenBack(EnvironmentId.make("env-c"), id);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const draw = () =>
    act(async () =>
      root.render(
        <>
          <Page />
          <Sheet />
        </>,
      ),
    );
  await draw();
  return {
    sent,
    page: () => ({ on: page.takeBack !== null, taken: page.taken, error: page.error }),
    sheet: () => sheet,
    /** A question of another computer that has the same id. */
    elsewhere: () => elsewhere,
    tapTwice: () => {
      const { takeBack } = page;
      act(() => {
        takeBack?.();
        takeBack?.();
      });
    },
    settle: (result: AtomCommandResult<Said, unknown>) => act(async () => answers.shift()!(result)),
    hold: async (since: string | null) => {
      held = since;
      await draw();
    },
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("takes a yes back once, says so on the page and over it, and a later yes again", async () => {
  await using screen = await setup("request-taken");
  expect(screen.page()).toEqual({ on: true, taken: null, error: null });
  screen.tapTwice();
  expect(screen.sent).toEqual([{ environmentId, input }]);
  expect(screen.page().on).toBe(false);
  await screen.settle(AsyncResult.success({ said: "Nothing is merged." }));
  await screen.hold(null);
  expect(screen.page()).toEqual({
    on: false,
    taken: { said: "Nothing is merged." },
    error: null,
  });
  expect(screen.sheet()).toEqual({ taken: { said: "Nothing is merged." }, error: null });
  expect(screen.elsewhere()).toEqual({ taken: null, error: null });

  await screen.hold("2026-12-30T10:05:00.000Z");
  expect(screen.page()).toEqual({ on: true, taken: null, error: null });
});

it("says over the page that it was too late, and can be tried again while it waits", async () => {
  await using screen = await setup("request-late");
  screen.tapTwice();
  await screen.settle(
    AsyncResult.failure(
      Cause.fail(new HarnessTestsError({ reason: "closed", detail: "It is merged already." })),
    ),
  );
  expect(screen.sheet()).toEqual({ taken: null, error: "It is merged already." });
  expect(screen.page()).toEqual({ on: true, taken: null, error: "It is merged already." });
});
