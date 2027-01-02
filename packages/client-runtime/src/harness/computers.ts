import {
  AuthAccessWriteScope,
  type AuthSessionState,
  EnvironmentAuthorizationError,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TOOLS_WS_METHODS,
  type HarnessSessionPreview,
  type HarnessTicketCoordinator,
} from "@t3tools/contracts/harnessTools";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { errorDisplayMessage } from "../errors/translatable.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { EnvironmentConnectionSummary } from "../state/presentation.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";
import { sessionDeniesScope } from "../state/session.ts";
import { leftOutEnvironmentIds, type WorkspaceEnvironment } from "../state/workspace.ts";
import { ticketCodeOf } from "./ticketCode.ts";

/** A computer that runs Resolver's server, as this client knows it. */
export interface Computer {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly connected: boolean;
  /**
   * The owner's own: this device holds owner rights there. Only such a computer is told ticket
   * codes, has a ticket's home or helps to read one. Null while that is not known.
   */
  readonly isOwn: boolean | null;
  /** `isOwn` is false only because its rights can't be read: nothing denied them. */
  readonly isUnread?: boolean;
}

/**
 * The switched-on computers that the owner confirmed on this device. Only these become a
 * `Computer`: a server says itself what this device may do there, so its word alone must not make
 * it the owner's. Until then it is asked nothing about tickets and told none.
 */
export const confirmedEnvironments = <E extends EnvironmentState>(
  environments: ReadonlyArray<E>,
): ReadonlyArray<E> =>
  environments.filter(({ isEnabled, isConfirmed }) => isEnabled && isConfirmed);

/** The switched-on ones that wait for that word. */
export const newEnvironments = <E extends EnvironmentState>(
  environments: ReadonlyArray<E>,
): ReadonlyArray<E> =>
  environments.filter(({ isEnabled, isConfirmed }) => isEnabled && !isConfirmed);

type EnvironmentState = Pick<EnvironmentConnectionSummary, "isEnabled" | "isConfirmed">;

/** What `Computer.isOwn` says, from this device's session on that computer. */
export const isOwnComputer = (
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
): boolean | null =>
  sessionDeniesScope(session, AuthAccessWriteScope)
    ? false
    : // Of a reading that did not work the last one counts, as after a computer slept.
      Option.getOrNull(
        Option.map(AsyncResult.value(session), (rights) =>
          sessionGrantsScope(rights, AuthAccessWriteScope),
        ),
      );

/** After this many failed reads in a row the others wait no longer. The first one is asked again. */
const UNREAD_AFTER = 2;

/**
 * Whether a connected computer can't say what this device may do there. It counts as not the
 * owner's own then, until it answers: one that never does would hold up all others.
 */
export function createUnreadRightsAtom(from: {
  readonly connectedAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
}): (environmentId: EnvironmentId) => Atom.Atom<boolean> {
  interface Failed {
    readonly times: number;
    readonly last: Cause.Cause<unknown> | null;
  }
  const never: Failed = { times: 0, last: null };
  const failedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): Failed => {
      const session = get(from.sessionStateAtom(environmentId));
      const isConnected = get(from.connectedAtom(environmentId));
      const before = Option.getOrElse(get.self<Failed>(), () => never);
      const last = AsyncResult.isFailure(session) && !session.waiting ? session.cause : null;
      if (AsyncResult.isSuccess(session)) return never;
      if (!isConnected) return { times: 0, last };
      if (last === null || last === before.last || Cause.hasInterruptsOnly(last)) return before;
      return { times: before.times + 1, last };
    }).pipe(Atom.withLabel(`harness:failed-rights:${environmentId}`)),
  );
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(failedAtom(environmentId)).times >= UNREAD_AFTER).pipe(
      Atom.withLabel(`harness:unread-rights:${environmentId}`),
    ),
  );
}

/** Never told whose it is, one that is off may still be the owner's. Nothing can reach it either. */
const mayBeOwn = ({ connected, isOwn }: Computer) =>
  isOwn === true || (isOwn === null && !connected);

/**
 * Whose chats are listed. A computer leaves only once its rights were read and deny it, or its rows
 * would jump with each start and each lost reading; the only one there is never leaves.
 */
export const listedComputerIds = (computers: ReadonlyArray<Computer>): ReadonlySet<EnvironmentId> =>
  new Set(
    computers
      .filter(
        ({ isOwn, isUnread }) => isOwn !== false || isUnread === true || computers.length === 1,
      )
      .map(({ environmentId }) => environmentId),
  );

/** Whose chats can be a ticket's next step: the same computers that can have its home. */
export const ownComputerIds = (computers: ReadonlyArray<Computer>): ReadonlySet<EnvironmentId> =>
  new Set(computers.filter(mayBeOwn).map(({ environmentId }) => environmentId));

/**
 * The computers whose silence says nothing about the owner's chats: not connected, or often off.
 * One that is connecting for the first time counts, or every launch would start with "lost".
 */
export function awayComputers(
  environments: ReadonlyArray<WorkspaceEnvironment>,
): ReadonlySet<EnvironmentId> {
  const leftOut = leftOutEnvironmentIds(environments);
  return new Set(
    environments.flatMap(({ environmentId, connectionState }) =>
      leftOut.has(environmentId) ||
      (connectionState !== "connected" && connectionState !== "connecting")
        ? [environmentId]
        : [],
    ),
  );
}

/** The computers that are there and still can't tell one of their lists. */
export const unreadComputers = (
  computers: ReadonlyArray<Computer>,
  answersOf: (
    environmentId: EnvironmentId,
  ) => ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>,
): ReadonlyArray<Computer> =>
  computers.filter(
    ({ environmentId, connected }) =>
      connected &&
      answersOf(environmentId).some(
        (answer) =>
          AsyncResult.isFailure(answer) &&
          !answer.waiting &&
          // One that a lost connection cut off is asked again.
          !Cause.hasInterruptsOnly(answer.cause),
      ),
  );

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/** Whether the computer answers that this device may not read this, or no longer. */
export const isRefused = (answer: AsyncResult.AsyncResult<unknown, unknown>): boolean =>
  AsyncResult.isFailure(answer) &&
  isAuthorizationError(Option.getOrNull(Cause.findErrorOption(answer.cause)));

/** What a computer told last, also while it can't be asked; nothing once it refuses to tell it. */
export const lastAnswer = <A>(answer: AsyncResult.AsyncResult<A, unknown>): Option.Option<A> =>
  isRefused(answer) ? Option.none() : AsyncResult.value(answer);

/** What each computer answered to `harnessSessions.coordinators`. Left out: it has not answered. */
export type OpenTickets = ReadonlyMap<
  EnvironmentId,
  ReadonlyArray<Pick<HarnessTicketCoordinator, "code" | "threadId">>
>;

export type TicketHome =
  | { readonly kind: "none" }
  | { readonly kind: "on"; readonly computer: Computer; readonly threadId: ThreadId }
  | { readonly kind: "unsure"; readonly notConnected: ReadonlyArray<Computer> };

/** The ticket whose chat this is, by the rule of the servers (`ticketCoordinators`). */
export const ticketOfChat = (shell: EnvironmentThreadShell): string | null =>
  shell.archivedAt === null &&
  shell.lineage.parentThreadId === null &&
  isListedThreadLineage(shell.lineage)
    ? ticketCodeOf(shell)
    : null;

/** The ticket's newest open chat among these. */
export const ticketChat = (
  code: string,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): EnvironmentThreadShell | null =>
  shells.reduce<EnvironmentThreadShell | null>(
    (newest, shell) =>
      ticketOfChat(shell) === code && (newest === null || shell.createdAt > newest.createdAt)
        ? shell
        : newest,
    null,
  );

/**
 * Where the ticket's open chat is: the newest one over all computers' shells, also remembered ones.
 * Nothing on the servers stops a second chat for one ticket on another computer, so "none" needs
 * every computer's own word: a remembered list proves only that a chat is there, and a server
 * leaves older settled chats out of the list it sends.
 */
export function ticketHome(
  code: string,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  computers: ReadonlyArray<Computer>,
  openTickets: OpenTickets,
): TicketHome {
  const computerOf = (shell: EnvironmentThreadShell) =>
    computers.find(({ environmentId }) => environmentId === shell.environmentId);
  const newest = ticketChat(
    code,
    shells.filter((shell) => computerOf(shell) !== undefined),
  );
  if (newest !== null) {
    return { kind: "on", computer: computerOf(newest)!, threadId: newest.id };
  }
  const notConnected: Computer[] = [];
  for (const computer of computers) {
    const open = computer.connected ? openTickets.get(computer.environmentId) : undefined;
    const chat = open?.find((ticket) => ticket.code === code);
    if (chat !== undefined) {
      return { kind: "on", computer, threadId: chat.threadId as ThreadId };
    }
    if (open === undefined) notConnected.push(computer);
  }
  return notConnected.length === 0 ? { kind: "none" } : { kind: "unsure", notConnected };
}

export type StartChoice =
  | { readonly kind: "ready"; readonly computer: Computer; readonly folder: string }
  | { readonly kind: "noFolder" | "notConnected"; readonly computer: Computer }
  | { readonly kind: "failed"; readonly computer: Computer; readonly detail: string };

/** One `harnessSessions.preview` per connected computer, in the computers' order. */
export const startChoices = <E>(
  computers: ReadonlyArray<Computer>,
  preview: (environmentId: EnvironmentId) => Effect.Effect<HarnessSessionPreview, E>,
): Effect.Effect<ReadonlyArray<StartChoice>> =>
  Effect.forEach(
    computers,
    (computer): Effect.Effect<StartChoice> =>
      computer.connected
        ? preview(computer.environmentId).pipe(
            Effect.map(({ folder, cannotStart }): StartChoice =>
              cannotStart !== undefined
                ? { kind: "failed", computer, detail: cannotStart }
                : folder === null
                  ? { kind: "noFolder", computer }
                  : { kind: "ready", computer, folder },
            ),
            Effect.catchCause((cause) => {
              const error = Cause.squash(cause);
              return Effect.succeed({
                kind: "failed" as const,
                computer,
                detail: errorDisplayMessage(error) ?? String(error),
              });
            }),
          )
        : Effect.succeed({ kind: "notConnected", computer }),
    { concurrency: "unbounded" },
  );

/** The last used one if it is ready, else the only ready one, else null: the owner picks. */
export function presetChoice(
  choices: ReadonlyArray<StartChoice>,
  lastUsed: EnvironmentId | null,
): Extract<StartChoice, { kind: "ready" }> | null {
  const ready = choices.filter((choice) => choice.kind === "ready");
  return (
    ready.find(({ computer }) => computer.environmentId === lastUsed) ??
    (ready.length === 1 ? ready[0]! : null)
  );
}

/** What the owner may do about starting a ticket. */
export interface StartPlan {
  /** Where it would start; null while the owner has to pick, or nothing is ready. */
  readonly on: Computer | null;
  /** Others that may have the ticket already and can't be asked, while one could start it. */
  readonly mayHaveIt: ReadonlyArray<Computer>;
  /** `anyway` needs the owner's own word for `mayHaveIt`; null: nothing may be started. */
  readonly may: "start" | "anyway" | null;
}

export function startPlan(state: {
  readonly home: TicketHome | null;
  readonly choices: ReadonlyArray<StartChoice> | null;
  /** Never swapped for another one, not even when it goes away. */
  readonly picked: EnvironmentId | null;
  readonly lastUsed: EnvironmentId | null;
  /** A start there got no answer: it may be at work where nobody sees its chat yet. */
  readonly unanswered: Computer | null;
}): StartPlan {
  const { home, picked, unanswered } = state;
  const ready = (state.choices ?? []).filter((choice) => choice.kind === "ready");
  const choice =
    picked === null
      ? presetChoice(ready, state.lastUsed)
      : ready.find(({ computer }) => computer.environmentId === picked);
  const on = choice?.computer ?? null;
  const unsure = new Map<EnvironmentId, Computer>();
  if (ready.length > 0) {
    if (unanswered !== null) unsure.set(unanswered.environmentId, unanswered);
    if (home?.kind === "unsure") {
      for (const computer of home.notConnected) unsure.set(computer.environmentId, computer);
    }
    // The computer it starts on opens the chat it has.
    if (on !== null) unsure.delete(on.environmentId);
  }
  const mayHaveIt = [...unsure.values()];
  const canStart = on !== null && home !== null && home.kind !== "on";
  return { on, mayHaveIt, may: !canStart ? null : mayHaveIt.length > 0 ? "anyway" : "start" };
}

/** Finds and starts a ticket's chat over all of the owner's computers. */
export function createComputerAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  from: {
    readonly computersAtom: Atom.Atom<ReadonlyArray<Computer>>;
    /** Every chat the client holds, hidden and remembered ones too. */
    readonly shellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  },
) {
  /** Changes when a ticket's chat opens or is archived there: what it answered before is old. */
  const ticketChats = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(from.shellsAtom)
        .flatMap((shell) =>
          shell.environmentId === environmentId && ticketOfChat(shell) !== null ? [shell.id] : [],
        )
        .sort()
        .join(" "),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`harness:ticket-chats:${environmentId}`)),
  );
  const openTickets = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: `environment-data:${HARNESS_TOOLS_WS_METHODS.ticketCoordinators}`,
    tag: HARNESS_TOOLS_WS_METHODS.ticketCoordinators,
    // A kept answer could say "no" for a chat that was opened since.
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId }) => ticketChats(environmentId),
  });
  const sessionPreview = createEnvironmentRpcCommand(runtime, {
    label: `environment-data:${HARNESS_TOOLS_WS_METHODS.sessionPreview}`,
    tag: HARNESS_TOOLS_WS_METHODS.sessionPreview,
  });
  const continueSession = createEnvironmentRpcCommand(runtime, {
    label: `environment-data:${HARNESS_TOOLS_WS_METHODS.sessionContinue}`,
    tag: HARNESS_TOOLS_WS_METHODS.sessionContinue,
  });

  /** Null while a connected computer has not answered yet and nobody else has the ticket. */
  const ticketHomeAtom = Atom.family((code: string) =>
    Atom.make((get): TicketHome | null => {
      const all = get(from.computersAtom);
      const computers = all.filter(mayBeOwn);
      const answered = new Map<EnvironmentId, ReadonlyArray<HarnessTicketCoordinator>>();
      let asking = all.some(({ connected, isOwn }) => connected && isOwn === null);
      for (const { environmentId, connected } of computers) {
        if (!connected) continue;
        const answer = get(openTickets({ environmentId, input: {} }));
        if (answer.waiting || AsyncResult.isInitial(answer)) asking = true;
        else if (AsyncResult.isSuccess(answer)) answered.set(environmentId, answer.value);
      }
      const home = ticketHome(code, get(from.shellsAtom), computers, answered);
      return asking && home.kind !== "on" ? null : home;
    }).pipe(
      Atom.withEquality(Equal.equals),
      Atom.setIdleTTL(0),
      Atom.withLabel(`harness:ticket-home:${code}`),
    ),
  );

  const askedChoices = Atom.family((code: string) =>
    runtime
      .atom((get) =>
        startChoices(get(from.computersAtom).filter(mayBeOwn), (environmentId) =>
          sessionPreview.run(get.registry, { environmentId, input: { code } }),
        ),
      )
      .pipe(Atom.setIdleTTL(0)),
  );
  /** Null while the computers are asked. */
  const startChoicesAtom = Atom.family((code: string) =>
    Atom.make((get): ReadonlyArray<StartChoice> | null => {
      const asked = get(askedChoices(code));
      return AsyncResult.isSuccess(asked) && !asked.waiting ? asked.value : null;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`harness:start-choices:${code}`)),
  );

  return { sessionPreview, continueSession, ticketHomeAtom, startChoicesAtom };
}
