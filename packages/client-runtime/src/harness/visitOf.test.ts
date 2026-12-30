import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type HarnessChatStep, LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";
import { expect, it } from "vite-plus/test";

import { threadKey } from "../state/entities.ts";
import { chatStep } from "./fixtures.ts";
import { chatsToVisit, visitOf } from "./visitOf.ts";

it("counts as an open: a visit alone is dated by the chat's last change", () => {
  const shell = {
    environmentId: EnvironmentId.make("env-a"),
    id: ThreadId.make("thread-1"),
    updatedAt: "2026-12-29T10:00:00.000Z",
  };
  expect(visitOf(shell)).toEqual({
    environmentId: shell.environmentId,
    input: { threadId: shell.id, visitedAt: shell.updatedAt, opened: true },
  });
});

it("visits the chat of the ticket for its sub-sessions, once", () => {
  const environmentId = EnvironmentId.make("env-a");
  const ref = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });
  const part = (id: string) =>
    [threadKey(ref(id)), { threadId: id, asksIn: "ticket" } as HarnessChatStep] as const;
  // It reports to the ticket, but its alerts are its own.
  const live = `${LIVE_STEP_THREAD}1`;
  const step = { kind: "none", recap: null, reportsTo: "ABC-160" } as const;
  const steps = new Map([
    part("part-1"),
    part("part-2"),
    [threadKey(ref(live)), chatStep(live, step)],
  ]);
  expect(chatsToVisit(steps, environmentId, ["part-1", "part-2", "ticket", live])).toEqual([
    ref("ticket"),
    ref(live),
  ]);
});
