import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessChatStep,
  type HarnessNextStep,
  type HarnessNextSteps,
  type HarnessSubSessionApproval,
} from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { createEnvironmentSubscriptionAtomFamily } from "../state/runtime.ts";
import { isRefused, lastAnswer } from "./computers.ts";
import { asksAboutStop, isForOwner, isLiveBroken, liveRank, waitsForOwner } from "./stepCopy.ts";

export type ChatSteps = ReadonlyMap<string, HarnessChatStep>;
const NO_STEPS: ChatSteps = new Map();
const NO_APPROVALS: ReadonlyArray<HarnessSubSessionApproval> = [];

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
const WORST_FIRST = ["lost", "silent", "reading", "partial"] as const;

/**
 * The steps with their worth, over the connection's sessions and what each one told. `unreadable`
 * names a session that sent a step this app does not know: it tells no more, and what it told
 * before is old.
 */
export function followSteps<Session, E, R>(
  sessions: Stream.Stream<Option.Option<Session>>,
  changes: Stream.Stream<readonly [Session, HarnessNextSteps], E, R>,
  unreadable: Stream.Stream<Session> = Stream.empty,
): Stream.Stream<LiveSteps, E, R> {
  type News =
    | { readonly kind: "session"; readonly session: Session | null }
    | { readonly kind: "late" }
    | { readonly kind: "change"; readonly session: Session; readonly change: HarnessNextSteps }
    | { readonly kind: "unreadable"; readonly session: Session };
  const news: Stream.Stream<News, E, R> = Stream.mergeAll(
    [
      sessions.pipe(
        Stream.map(Option.getOrNull),
        Stream.switchMap((session) =>
          Stream.concat(
            Stream.succeed<News>({ kind: "session", session }),
            Stream.fromEffect(Effect.as(Effect.sleep(SILENT_AFTER), { kind: "late" } as const)),
          ),
        ),
      ),
      changes.pipe(
        Stream.map(([session, change]) => ({ kind: "change", session, change }) as const),
      ),
      unreadable.pipe(Stream.map((session) => ({ kind: "unreadable", session }) as const)),
    ],
    { concurrency: "unbounded" },
  );
  return news.pipe(
    Stream.mapAccum(
      () => ({
        steps: NO_STEPS,
        session: null as Session | null,
        late: false,
        toldBy: null as Session | null,
        unreadBy: null as Session | null,
      }),
      (held, event) => {
        const now =
          event.kind === "session"
            ? { ...held, session: event.session, late: false }
            : event.kind === "late"
              ? { ...held, late: true }
              : event.kind === "unreadable"
                ? { ...held, unreadBy: event.session }
                : {
                    ...held,
                    steps: applySteps(held.steps, event.change),
                    toldBy: event.session,
                    unreadBy: null,
                  };
        const answer: LiveSteps["answer"] =
          now.session === null
            ? now.late || now.toldBy !== null
              ? "lost"
              : "reading"
            : now.unreadBy === now.session
              ? "silent"
              : now.toldBy === now.session
                ? "told"
                : now.late
                  ? "silent"
                  : "reading";
        return [now, [{ steps: now.steps, answer }]] as const;
      },
    ),
  );
}

/** Every open chat's next step, and what the computers' answers are worth. */
export function createNextStepAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  from: {
    /** Every computer to ask, also one without chats. */
    readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
    /** Those whose silence does not count: switched off, or known to be often away. */
    readonly awayAtom: Atom.Atom<ReadonlySet<EnvironmentId>>;
    readonly shellsLoadedAtom: Atom.Atom<boolean>;
  },
) {
  const liveSteps = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:harness-sessions:next-steps",
    subscribe: (input: Record<string, never>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const unreadable = yield* Queue.unbounded<RpcSession>();
          let asked: RpcSession | null = null;
          return followSteps(
            SubscriptionRef.changes(supervisor.session),
            subscribeDynamicWithSession(
              HARNESS_SESSIONS_WS_METHODS.nextSteps,
              (session) =>
                Effect.sync(() => {
                  asked = session;
                  return input;
                }),
              // Without this the client asks for the same unreadable step for ever, while the
              // rows it holds still look current.
              {
                onDefect: () =>
                  Effect.suspend(() =>
                    asked === null ? Effect.void : Queue.offer(unreadable, asked),
                  ),
              },
            ),
            Stream.fromQueue(unreadable),
          );
        }),
      ),
  });
  const liveOf = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
    get(liveSteps({ environmentId, input: {} }));

  /** By thread key. All places that show a step read it here. */
  const chatStepsAtom = Atom.make((get): ChatSteps => {
    const all = new Map<string, HarnessChatStep>();
    for (const environmentId of get(from.environmentIdsAtom)) {
      const live = lastAnswer(liveOf(get, environmentId));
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

  /** Of every computer, also one that is away. */
  const answersAtom = Atom.make(
    (get): ReadonlyMap<EnvironmentId, StepsAnswer> =>
      new Map(
        get(from.environmentIdsAtom).map((environmentId) => {
          const live = liveOf(get, environmentId);
          if (AsyncResult.isFailure(live)) return [environmentId, "silent"];
          if (!AsyncResult.isSuccess(live)) return [environmentId, "reading"];
          const { steps, answer } = live.value;
          return [environmentId, answer === "told" ? ticketsAnswer(steps) : answer];
        }),
      ),
  ).pipe(Atom.withLabel("environment-data:harness-sessions:answers"));

  /** Those that no longer let this device read, unlike one that is only lost. */
  const refusedAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(get(from.environmentIdsAtom).filter((id) => isRefused(liveOf(get, id)))),
  ).pipe(
    Atom.withEquality(Equal.equals),
    Atom.withLabel("environment-data:harness-sessions:refused"),
  );

  /** The worst answer of the computers that are not away; without any, nobody said a thing. */
  const stepsAnswerAtom = Atom.make((get): StepsAnswer => {
    const answers = get(answersAtom);
    const away = get(from.awayAtom);
    const loaded = get(from.shellsLoadedAtom);
    if (answers.size === 0 && !loaded) return "reading";
    const counted = [...answers].flatMap(([id, answer]) => (away.has(id) ? [] : [answer]));
    if (counted.length === 0) return "lost";
    const worst = WORST_FIRST.find((answer) => counted.includes(answer)) ?? "told";
    // Steps without their chats would read as nothing too.
    return (worst === "told" || worst === "partial") && !loaded ? "reading" : worst;
  }).pipe(Atom.withLabel("environment-data:harness-sessions:steps-answer"));

  const chatStepAtom = Atom.family((key: string) =>
    Atom.make((get) => get(chatStepsAtom).get(key) ?? null).pipe(
      Atom.withLabel(`environment-data:harness-sessions:chat-step:${key}`),
    ),
  );

  /** The threads whose approval cards a ticket's chat shows, for `createChildThreadApprovalsAtom`. */
  const carriedAtom = Atom.family((key: string) =>
    Atom.make((get) =>
      (get(chatStepAtom(key))?.approvals ?? NO_APPROVALS).map(({ threadId, session }) => ({
        threadId: threadId as ScopedThreadRef["threadId"],
        title: session.title,
      })),
    ).pipe(Atom.withLabel(`environment-data:harness-sessions:carried:${key}`)),
  );
  return {
    chatStepsAtom,
    stepsAnswerAtom,
    answersAtom,
    refusedAtom,
    chatStepAtom,
    carriedAtom: (ref: ScopedThreadRef) => carriedAtom(threadKey(ref)),
  };
}

/** A chat whose ticket is not read yet, or could not be, may wait on the owner as well. */
export function ticketsAnswer(steps: ChatSteps): "told" | "partial" | "reading" {
  const failed = [...steps.values()].flatMap(({ step }) =>
    step.kind === "unread" ? [step.failed] : [],
  );
  return failed.length === 0 ? "told" : failed.includes(false) ? "reading" : "partial";
}

/**
 * The chat draws its own card for these, and that card is the bar. Of a sub-session's, only
 * approvals. A live step that stopped keeps its bar beside any question but the one about it.
 */
export const hasOwnCard = (step: HarnessNextStep) =>
  step.kind === "request" &&
  (step.liveStopped === undefined || asksAboutStop(step)) &&
  (step.from === undefined
    ? !["settings", "action"].includes(step.request)
    : step.request === "command");

/** The bar says until when the chat is put aside and brings it back: T3's own line would repeat it. */
export const barShowsAside = (chat: HarnessChatStep | null) =>
  chat !== null &&
  chat.asideUntil !== null &&
  chat.step.liveStopped === undefined &&
  !hasOwnCard(chat.step);

export interface ChatAtStep {
  readonly shell: EnvironmentThreadShell;
  readonly chat: HarnessChatStep;
}

/** What is wrong live, a test or going live, then what the chat itself asks, then any other step. */
const urgencyOf = (step: HarnessNextStep) =>
  isLiveBroken(step)
    ? liveRank(step)
    : step.kind === "request" && step.signoff !== null
      ? 2
      : step.kind === "request" || step.kind === "ask"
        ? 3
        : 4;

/**
 * The chats that wait on the owner, and those put aside: what needs the owner most first, and of
 * the same kind the longest wait. The widgets show only the first few of this list.
 */
export function ownersChats(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  steps: ChatSteps,
  /** The computers whose chats are listed beside them. */
  computers: ReadonlySet<EnvironmentId>,
) {
  const chats = shells
    .flatMap((shell): ReadonlyArray<ChatAtStep> => {
      const isListed = shell.archivedAt === null && computers.has(shell.environmentId);
      const chat = isListed ? steps.get(keyOf(shell)) : undefined;
      return chat === undefined ? [] : [{ shell, chat }];
    })
    .sort(
      (a, b) =>
        urgencyOf(a.chat.step) - urgencyOf(b.chat.step) || a.chat.since.localeCompare(b.chat.since),
    );
  return {
    waiting: chats.filter(({ chat }) => waitsForOwner(chat)),
    aside: chats.filter(({ chat }) => isForOwner(chat.step) && !waitsForOwner(chat)),
  };
}

export const keyOf = (shell: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  threadKey({ environmentId: shell.environmentId, threadId: shell.id });
