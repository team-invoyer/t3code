import type { WaitingItem } from "@t3tools/client-runtime/harness/waiting-items";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useDismissNotice } from "./useDismissNotice";

const environmentId = EnvironmentId.make("env-b");
const ref = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });
const ofChat = (id: string): Pick<WaitingItem, "environmentId" | "action" | "dismissNotice"> => ({
  environmentId,
  action: { type: "thread", label: "Open chat", thread: ref(id) },
  dismissNotice: "push:1",
});

async function setup(item: Parameters<typeof useDismissNotice>[0]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const sent: unknown[] = [];
  const visits: unknown[] = [];
  // Once dismissed, the server no longer lists the part's wait.
  let steps = new Map([
    [threadKey(ref("part")), { threadId: "part", asksIn: "ticket" } as HarnessChatStep],
  ]);
  let answer = (_result: AtomCommandResult<unknown, unknown>) => {};
  let current: ReturnType<typeof useDismissNotice>;
  function Probe() {
    current = useDismissNotice(item, {
      dismiss: (target) => {
        sent.push(target);
        return new Promise((resolve) => (answer = resolve));
      },
      steps: () => steps,
      recordVisit: (threadRef) => visits.push(threadRef),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return {
    sent,
    visits,
    press: () => act(() => current.dismiss?.()),
    settle: (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag === "Success") steps = new Map();
      return act(async () => answer(result));
    },
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it.each([
  ["its own chat", "alone", "alone"],
  ["the ticket's chat for a part of it", "part", "ticket"],
])("a dismissed notice counts as a visit in %s, once that worked", async (_where, chat, seen) => {
  await using row = await setup(ofChat(chat));
  row.press();
  expect(row.sent).toEqual([{ environmentId, input: { id: "push:1" } }]);
  expect(row.visits).toEqual([]);
  await row.settle(AsyncResult.failure(Cause.fail(new Error("Offline."))));
  expect(row.visits).toEqual([]);
  row.press();
  await row.settle(AsyncResult.success(undefined));
  expect(row.visits).toEqual([ref(seen)]);
});

it("a notice without a chat visits none", async () => {
  await using row = await setup({
    environmentId,
    action: { type: "notice", label: "Dismiss", id: "push:2" },
  });
  row.press();
  await row.settle(AsyncResult.success(undefined));
  expect(row.sent).toEqual([{ environmentId, input: { id: "push:2" } }]);
  expect(row.visits).toEqual([]);
});
