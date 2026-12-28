import { useAtomValue } from "@effect/atom-react";
import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { subscribeDynamicWithSession } from "@t3tools/client-runtime/rpc";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createEnvironmentSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessChatStep,
  type HarnessNextStep,
  type HarnessNextSteps,
  isOwnersStep,
  waitsOnOwner,
} from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useQuietThreadShells } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { allEnvironmentShellsBootstrappedAtom } from "~/state/shell";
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

/**
 * What the steps a client holds are worth. Only once they are `told` does an empty list mean that
 * nothing waits; `silent` is a server that did not answer in time, and `partial` one that could
 * not read some chats' tickets.
 */
export type StepsAnswer = "told" | "partial" | "reading" | "silent" | "lost";

interface LiveSteps {
  readonly steps: ChatSteps;
  readonly answer: Exclude<StepsAnswer, "partial">;
}

const SILENT_AFTER = "15 seconds";

/** The steps with their worth, over the connection's sessions and what each one told. */
export function followSteps<Session, E, R>(
  sessions: Stream.Stream<Option.Option<Session>>,
  changes: Stream.Stream<readonly [Session, HarnessNextSteps], E, R>,
): Stream.Stream<LiveSteps, E, R> {
  const news = Stream.merge(
    sessions.pipe(
      Stream.map(Option.getOrNull),
      Stream.switchMap((session) =>
        Stream.concat(
          Stream.succeed({ session, change: null, late: false }),
          Stream.fromEffect(
            Effect.as(Effect.sleep(SILENT_AFTER), { session, change: null, late: true }),
          ),
        ),
      ),
    ),
    changes.pipe(Stream.map(([session, change]) => ({ session, change, late: false }))),
  );
  return news.pipe(
    Stream.mapAccum(
      () => ({ steps: NO_STEPS, toldBy: null as Session | null }),
      (held, { session, change, late }) => {
        const now =
          change === null
            ? held
            : { steps: applySteps(held.steps, change), toldBy: session as Session | null };
        const answer: LiveSteps["answer"] =
          session === null
            ? late || now.toldBy !== null
              ? "lost"
              : "reading"
            : now.toldBy === session
              ? "told"
              : late
                ? "silent"
                : "reading";
        return [now, [{ steps: now.steps, answer }]] as const;
      },
    ),
  );
}

const liveSteps = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:next-steps",
  subscribe: (input: Record<string, never>) =>
    Stream.unwrap(
      EnvironmentSupervisor.EnvironmentSupervisor.pipe(
        Effect.map((supervisor) =>
          followSteps(
            SubscriptionRef.changes(supervisor.session),
            subscribeDynamicWithSession(HARNESS_SESSIONS_WS_METHODS.nextSteps, () =>
              Effect.succeed(input),
            ),
          ),
        ),
      ),
    ),
});

const liveOf = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
  get(liveSteps({ environmentId, input: {} }));

const environmentsWithChatsAtom = Atom.make(
  (get) =>
    new Set(get(environmentThreadShells.quietThreadShellsAtom).map((shell) => shell.environmentId)),
).pipe(Atom.withLabel("environment-data:harness-sessions:environments-with-chats"));

/** Every open chat's next step by thread key. All places that show one read it here. */
export const chatStepsAtom = Atom.make((get): ChatSteps => {
  const all = new Map<string, HarnessChatStep>();
  for (const environmentId of get(environmentsWithChatsAtom)) {
    const live = AsyncResult.value(liveOf(get, environmentId));
    if (Option.isNone(live)) continue;
    for (const chat of live.value.steps.values()) {
      all.set(
        threadKey({ environmentId, threadId: chat.threadId as ScopedThreadRef["threadId"] }),
        chat,
      );
    }
  }
  return all;
}).pipe(Atom.withLabel("environment-data:harness-sessions:chat-steps"));

/** The least that the steps of all these environments are worth. */
const stepsAnswerAtom = Atom.make((get): StepsAnswer => {
  const primary = get(primaryEnvironmentIdAtom);
  const answers = [
    ...new Set([...get(environmentsWithChatsAtom), ...(primary === null ? [] : [primary])]),
  ].map((environmentId): StepsAnswer => {
    const result = liveOf(get, environmentId);
    if (AsyncResult.isFailure(result)) return "silent";
    return AsyncResult.isSuccess(result) ? result.value.answer : "reading";
  });
  const worst = (["lost", "silent", "reading"] as const).find((answer) => answers.includes(answer));
  if (worst !== undefined) return worst;
  // Steps without their chats would read as nothing too.
  if (!get(allEnvironmentShellsBootstrappedAtom)) return "reading";
  return ticketsAnswer(get(chatStepsAtom));
}).pipe(Atom.withLabel("environment-data:harness-sessions:steps-answer"));

/** A chat whose ticket is not read yet, or could not be, may wait on the owner as well. */
export function ticketsAnswer(steps: ChatSteps): "told" | "partial" | "reading" {
  const failed = [...steps.values()].flatMap(({ step }) =>
    step.kind === "unread" ? [step.failed] : [],
  );
  return failed.length === 0 ? "told" : failed.includes(false) ? "reading" : "partial";
}

export const useStepsAnswer = (): StepsAnswer => useAtomValue(stepsAnswerAtom);

const chatStepAtom = Atom.family((key: string) =>
  Atom.make((get) => get(chatStepsAtom).get(key) ?? null).pipe(
    Atom.withLabel(`environment-data:harness-sessions:chat-step:${key}`),
  ),
);
const NO_STEP = Atom.make((): HarnessChatStep | null => null);

export const useChatStep = (threadRef: ScopedThreadRef | null): HarnessChatStep | null =>
  useAtomValue(threadRef === null ? NO_STEP : chatStepAtom(threadKey(threadRef)));

/** The chat draws its own card for these, and that card is the bar. */
export const hasOwnCard = (step: HarnessNextStep) =>
  step.kind === "request" && !["settings", "action"].includes(step.request);

/** The bar says until when the chat is put aside and brings it back: T3's own line would repeat it. */
export const barShowsAside = (chat: HarnessChatStep | null) =>
  chat !== null && chat.asideUntil !== null && !hasOwnCard(chat.step);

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
