import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useTellChat } from "./useTellChat";

const threadRef = {
  environmentId: EnvironmentId.make("env-a"),
  threadId: ThreadId.make("thread-1"),
};
type Result = AtomCommandResult<unknown, unknown>;

function setup({ canWrite = true, runtimeMode = "full-access" as const } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: Parameters<Parameters<typeof useTellChat>[1]["startTurn"]>[0][] = [];
  const answers: ((result: Result) => void)[] = [];
  let ids = 0;
  const noted: string[] = [];
  let current: ReturnType<typeof useTellChat>;
  function Probe() {
    current = useTellChat(threadRef, {
      canWrite,
      runtimeMode,
      startTurn: (target) => {
        sent.push(target);
        return new Promise<Result>((resolve) => answers.push(resolve));
      },
      note: (word) => noted.push(word),
      newId: () => `id-${++ids}`,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  return {
    now: () => ({ busy: current.busy, error: current.error, noted }),
    isOff: () => current.askToGoLive === null && current.sayNotRight === null,
    messages: () => sent.map(({ input }) => input.message),
    askToGoLive: (times = 1) => {
      const { askToGoLive } = current;
      act(() => {
        for (let count = 0; count < times; count += 1) askToGoLive?.();
      });
    },
    askAgain: () => act(() => current.askAgain?.()),
    sayNotRight: (text: string) => act(() => current.sayNotRight?.(text)),
    answer: (result: Result) => act(async () => answers.shift()!(result)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("has the chat ask again, as a tap that approves nothing", async () => {
  using bar = setup();
  bar.askToGoLive(2);
  expect(bar.messages()).toEqual([
    {
      messageId: "message:wrap-up:id-1",
      role: "user",
      text: "I want it live now. Ask me your question about going live.",
      attachments: [],
    },
  ]);
  expect(bar.now()).toEqual({ busy: true, error: null, noted: ["sent"] });
  await bar.answer(AsyncResult.success({}));
  // Its sheet can be closed and used again; what was noted keeps the buttons off.
  expect(bar.now()).toEqual({ busy: false, error: null, noted: ["sent", "told"] });
  bar.askToGoLive();
  const [first, second] = bar.messages();
  expect(second?.messageId).not.toBe(first?.messageId);
});

it("keeps in mind what was sent when the connection is lost before the answer", async () => {
  using bar = setup();
  bar.askToGoLive();
  await bar.answer(AsyncResult.failure(Cause.die(new Error("Socket closed."))));
  expect(bar.now()).toMatchObject({ busy: false, noted: ["sent"] });
  expect(bar.now().error).toContain("The connection was lost before the answer.");
  bar.askToGoLive();
  const [first, second] = bar.messages();
  expect(second?.messageId).toBe(first?.messageId);
});

it("has the chat ask with the command that stopped its live step, and allows nothing itself", () => {
  using bar = setup();
  bar.askAgain();
  expect(bar.messages()).toEqual([
    {
      messageId: "message:wrap-up:id-1",
      role: "user",
      text: "The live step stopped at a command I had not allowed. Ask me your question about going live again, with that command in it.",
      attachments: [],
    },
  ]);
});

it("tells the chat what is not right in the owner's own words", async () => {
  using bar = setup();
  bar.sayNotRight("  The badge is blue. ");
  expect(bar.messages()).toEqual([
    {
      messageId: "id-1",
      role: "user",
      text: "Not right: The badge is blue.",
      attachments: [],
    },
  ]);
  await bar.answer(AsyncResult.success({}));
  expect(bar.now()).toMatchObject({ error: null, noted: ["remark", "told"] });
});

it("sends no empty words, and the same message again after it failed", async () => {
  using bar = setup();
  bar.sayNotRight("  ");
  expect(bar.messages()).toEqual([]);
  bar.askToGoLive();
  await bar.answer(AsyncResult.failure(Cause.fail(new Error("It did not arrive."))));
  expect(bar.now()).toMatchObject({ busy: false, noted: ["sent", "refused"] });
  expect(bar.now().error).toContain("It did not arrive.");
  bar.askToGoLive();
  const [first, second] = bar.messages();
  expect(second?.messageId).toBe(first?.messageId);
});

it("is off without a connection or the right to write", () => {
  using bar = setup({ canWrite: false });
  expect(bar.isOff()).toBe(true);
});
