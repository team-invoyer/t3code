import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";

import { type ChatSteps, keyOf } from "../src/components/harness/steps/nextSteps";

export const chatStep = (
  threadId: string,
  step: HarnessNextStep,
  rest: Partial<Pick<HarnessChatStep, "since" | "asideUntil">> = {},
): HarnessChatStep => ({
  threadId,
  since: "2026-12-22T09:00:00.000Z",
  asideUntil: null,
  ...rest,
  step,
});

/** The steps as every place reads them, of chats in one environment. */
export const chatStepMap = (
  chats: ReadonlyArray<HarnessChatStep>,
  environmentId = "environment-test",
): ChatSteps =>
  new Map(
    chats.map((chat) => [
      keyOf({
        environmentId: EnvironmentId.make(environmentId),
        id: ThreadId.make(chat.threadId),
      }),
      chat,
    ]),
  );
