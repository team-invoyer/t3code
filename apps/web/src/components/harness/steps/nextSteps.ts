import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessChatStep,
  type HarnessNextSteps,
  isOwnersStep,
  waitsOnOwner,
} from "@t3tools/contracts/harnessSessions";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useQuietThreadShells } from "~/state/entities";
import { environmentThreadShells } from "~/state/threads";

export type ChatSteps = ReadonlyMap<string, HarnessChatStep>;
const NO_STEPS: ChatSteps = new Map();

/** The steps a client holds after one more message from the server. */
export function applySteps(held: ChatSteps, change: HarnessNextSteps): ChatSteps {
  const next = new Map(change.reset ? [] : held);
  for (const chat of change.steps) next.set(chat.threadId, chat);
  for (const threadId of change.gone) next.delete(threadId);
  return next;
}

const liveSteps = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:next-steps",
  tag: HARNESS_SESSIONS_WS_METHODS.nextSteps,
  transform: Stream.mapAccum(
    () => NO_STEPS,
    (held, change: HarnessNextSteps) => {
      const next = applySteps(held, change);
      return [next, [next]] as const;
    },
  ),
});

/** Every open chat's next step by thread key. All places that show one read it here. */
export const chatStepsAtom = Atom.make((get): ChatSteps => {
  const environmentIds = new Set(
    get(environmentThreadShells.quietThreadShellsAtom).map((shell) => shell.environmentId),
  );
  const all = new Map<string, HarnessChatStep>();
  for (const environmentId of environmentIds) {
    const steps = AsyncResult.getOrElse(
      get(liveSteps({ environmentId, input: {} })),
      () => NO_STEPS,
    );
    for (const chat of steps.values()) {
      all.set(
        threadKey({ environmentId, threadId: chat.threadId as ScopedThreadRef["threadId"] }),
        chat,
      );
    }
  }
  return all;
}).pipe(Atom.withLabel("environment-data:harness-sessions:chat-steps"));

const chatStepAtom = Atom.family((key: string) =>
  Atom.make((get) => get(chatStepsAtom).get(key) ?? null).pipe(
    Atom.withLabel(`environment-data:harness-sessions:chat-step:${key}`),
  ),
);
const NO_STEP = Atom.make((): HarnessChatStep | null => null);

export const useChatStep = (threadRef: ScopedThreadRef | null): HarnessChatStep | null =>
  useAtomValue(threadRef === null ? NO_STEP : chatStepAtom(threadKey(threadRef)));

export const useChatSteps = (): ChatSteps => useAtomValue(chatStepsAtom);

export interface ChatAtStep {
  readonly shell: EnvironmentThreadShell;
  readonly chat: HarnessChatStep;
}

/** The chats that wait on the owner, longest wait first, and those put aside. */
export function ownersChats(shells: ReadonlyArray<EnvironmentThreadShell>, steps: ChatSteps) {
  const chats = shells
    .flatMap((shell): ReadonlyArray<ChatAtStep> => {
      const chat = shell.archivedAt === null ? steps.get(keyOf(shell)) : undefined;
      return chat === undefined ? [] : [{ shell, chat }];
    })
    .toSorted((a, b) => a.chat.since.localeCompare(b.chat.since));
  return {
    waiting: chats.filter(({ chat }) => waitsOnOwner(chat)),
    aside: chats.filter(({ chat }) => chat.asideUntil !== null && isOwnersStep(chat.step)),
  };
}

export const keyOf = (shell: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  threadKey({ environmentId: shell.environmentId, threadId: shell.id });

export const useOwnersChats = () => ownersChats(useQuietThreadShells(), useChatSteps());
