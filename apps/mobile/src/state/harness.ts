import { createAskedAtoms } from "@t3tools/client-runtime/harness/asked-again";
import {
  awayComputers,
  confirmedEnvironments,
  createComputerAtoms,
  createUnreadRightsAtom,
  type Computer,
  isOwnComputer,
  listedComputerIds,
  newEnvironments,
  ownComputerIds,
  unreadComputers,
} from "@t3tools/client-runtime/harness/computers";
import {
  type ChatAtStep,
  createNextStepAtoms,
  keyOf,
  ownersChats,
} from "@t3tools/client-runtime/harness/next-steps";
import { postCommentOnce, setStageForSure } from "@t3tools/client-runtime/harness/ticket-detail";
import { createTicketSessionsAtom } from "@t3tools/client-runtime/harness/ticket-code";
import { ticketStepsOn } from "@t3tools/client-runtime/harness/ticket-groups";
import { createTestAtoms, testOfTicket } from "@t3tools/client-runtime/harness/tests";
import type { WaitingSource } from "@t3tools/client-runtime/harness/waiting-items";
import { createChildThreadApprovalsAtom } from "@t3tools/client-runtime/state/thread-requests";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_ACCOUNT_WS_METHODS } from "@t3tools/contracts/harnessAccounts";
import { HARNESS_TESTS_WS_METHODS } from "@t3tools/contracts/harnessTests";
import { HARNESS_UNIT_WS_METHODS } from "@t3tools/contracts/harnessUnits";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react-native";

import { connectionAtomRuntime } from "../connection/runtime";
import { ticketsDay } from "../features/harness/ticketsDay";
import { keepLast } from "../features/harness/useTicketPlace";
import { activityNews, widgetNews } from "../widgets/widgetNews";
import { lastList } from "./query";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  foregroundReturnsAtom,
} from "./threads";
import { workspaceConnections } from "./workspace";

const confirmedEnvironmentsAtom = Atom.make((get) =>
  confirmedEnvironments(get(workspaceConnections.environmentsAtom)),
);

/** The paired computers that are asked nothing until the owner says that they are theirs. */
export const newEnvironmentsAtom = Atom.make((get) =>
  newEnvironments(get(workspaceConnections.environmentsAtom)),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:new-environments"));

const unreadRightsAtom = createUnreadRightsAtom({
  connectedAtom: Atom.family((id: EnvironmentId) =>
    Atom.make((get) =>
      get(confirmedEnvironmentsAtom).some(
        ({ environmentId, connectionState }) =>
          environmentId === id && connectionState === "connected",
      ),
    ),
  ),
  sessionStateAtom: environmentSession.sessionStateAtom,
});

/** Every switched-on computer that the owner confirmed, under the name the rest of the app shows. */
export const computersAtom = Atom.make((get): ReadonlyArray<Computer> =>
  get(confirmedEnvironmentsAtom).map(({ environmentId, environmentLabel, connectionState }) => {
    const isOwn = isOwnComputer(get(environmentSession.sessionStateAtom(environmentId)));
    const isUnread = isOwn === null && get(unreadRightsAtom(environmentId));
    return {
      environmentId,
      name: environmentLabel,
      connected: connectionState === "connected",
      ...(isUnread ? { isOwn: false, isUnread } : { isOwn }),
    };
  }),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:computers"));

/** Whether a write can go to this computer now. */
export const connectedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(computersAtom).some(
      (computer) => computer.environmentId === environmentId && computer.connected,
    ),
  ).pipe(Atom.withLabel(`mobile:harness:connected:${environmentId}`)),
);

export const { sessionPreview, continueSession, ticketHomeAtom, startChoicesAtom } =
  createComputerAtoms(connectionAtomRuntime, {
    computersAtom,
    shellsAtom: environmentThreadShells.threadShellsAtom,
  });

/** Every switched-on computer. */
export const environmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  get(computersAtom).map(({ environmentId }) => environmentId),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:environments"));

const awayAtom = Atom.make((get) => awayComputers(get(confirmedEnvironmentsAtom))).pipe(
  Atom.withEquality(Equal.equals),
  Atom.withLabel("mobile:harness:away"),
);

/** The names of the computers whose chats may wait unseen. */
export const awayComputersAtom = Atom.make((get): ReadonlyArray<string> =>
  get(computersAtom).flatMap(({ environmentId, name }) =>
    get(awayAtom).has(environmentId) ? [name] : [],
  ),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:away-computers"));

const shellsLoadedAtom = Atom.make((get) => {
  const away = get(awayAtom);
  return (
    get(workspaceConnections.isReadyAtom) &&
    get(environmentIdsAtom).every(
      (environmentId) =>
        away.has(environmentId) || get(environmentShell.hasSnapshotAtom(environmentId)),
    )
  );
}).pipe(Atom.withLabel("mobile:harness:shells-loaded"));

export const {
  chatStepsAtom,
  stepsAnswerAtom,
  answersAtom,
  refusedAtom,
  chatStepAtom,
  carriedAtom,
} = createNextStepAtoms(connectionAtomRuntime, { environmentIdsAtom, awayAtom, shellsLoadedAtom });

const listedAtom = Atom.make((get) => listedComputerIds(get(computersAtom))).pipe(
  Atom.withEquality(Equal.equals),
  Atom.withLabel("mobile:harness:listed"),
);

/** What the widgets and live activities speak for. One that refuses is as good as removed there. */
const tellingAtom = Atom.make((get) => {
  const refused = get(refusedAtom);
  const listed = get(listedAtom);
  return get(computersAtom).filter(
    ({ environmentId }) => listed.has(environmentId) && !refused.has(environmentId),
  );
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:telling"));
export const tellingIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  get(tellingAtom).map(({ environmentId }) => environmentId),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:telling-ids"));

/** The sessions of a ticket on one computer, its chat among them. */
export const ticketSessionsAtom = createTicketSessionsAtom(
  environmentThreadShells.quietThreadShellsAtom,
);

/** Whether a ticket's chat was asked to go live, or to ask again, and is at it. */
export const askedAtom = createAskedAtoms({
  chatStepAtom,
  shellAtom: (key) => environmentThreadShells.quietThreadShellAtom(parseThreadKey(key)),
});

/** The approval cards a chat shows for others: its children, and its ticket's sub-sessions. */
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
  carriedAtom,
});

/** Each ticket's newest test, over all computers. */
export const { testsAtom } = createTestAtoms(connectionAtomRuntime, { environmentIdsAtom });

/** Changes when a ticket's test was written again, or its question came or went. */
const testSignal = Atom.family((key: string) => {
  const [environmentId, ticket] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const test = testOfTicket(get(testsAtom).tests, environmentId, ticket)?.test;
    return `${test?.revision} ${test?.question?.requestId}`;
  }).pipe(Atom.withLabel(`mobile:harness:test-signal:${key}`));
});

/** The chats that wait on the owner, over all listed computers, and those put aside. */
export const ownersChatsAtom = Atom.make((get) =>
  ownersChats(
    get(environmentThreadShells.quietThreadShellsAtom),
    get(chatStepsAtom),
    get(listedAtom),
  ),
).pipe(Atom.withLabel("mobile:harness:owners-chats"));

/** The badge of the Waiting tab. */
export const waitingCountAtom = Atom.make((get) => get(ownersChatsAtom).waiting.length).pipe(
  Atom.withLabel("mobile:harness:waiting-count"),
);

const label = (tag: string) => `environment-data:${tag}`;
const onForeground = () => foregroundReturnsAtom;

/** Changes when a chat of the computer fails, as one held by unapproved settings does. */
const failedChatsSignal = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    [
      get(foregroundReturnsAtom),
      ...get(environmentThreadShells.quietThreadShellsAtom)
        .flatMap((shell) =>
          shell.environmentId === environmentId && shell.runtime?.status === "failed"
            ? [`${shell.id}:${shell.latestRun?.runId ?? ""}`]
            : [],
        )
        .sort(),
    ].join(),
  ).pipe(Atom.withLabel(`mobile:harness:failed-chats:${environmentId}`)),
);

const noticesChanged = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_WAITING_WS_METHODS.itemsChanged),
  tag: HARNESS_WAITING_WS_METHODS.itemsChanged,
});

/** Changes with the computer's notices and cards. */
const noticesSignal = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    [
      get(foregroundReturnsAtom),
      Option.getOrNull(AsyncResult.value(get(noticesChanged({ environmentId, input: {} })))),
    ].join(),
  ).pipe(Atom.withLabel(`mobile:harness:notices-signal:${environmentId}`)),
);

/** The same, and when a chat starts or ends a turn. */
const itemsSignal = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    [
      get(noticesSignal(environmentId)),
      ...[...get(chatStepsAtom)]
        .flatMap(([key, { step }]) => (step.kind === "working" ? [key] : []))
        .sort(),
    ].join(),
  ).pipe(Atom.withLabel(`mobile:harness:items-signal:${environmentId}`)),
);

/** What one computer knows. Each takes `{ environmentId, input }`. */
export const harnessQueries = {
  ticketsToday: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsToday),
    tag: TICKET_WS_METHODS.ticketsToday,
    refreshIntervalMs: 60_000,
    refreshTrigger: onForeground,
  }),
  ticket: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsGet),
    tag: TICKET_WS_METHODS.ticketsGet,
    staleTimeMs: 15_000,
    refreshTrigger: onForeground,
  }),
  comments: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsComments),
    tag: TICKET_WS_METHODS.ticketsComments,
    staleTimeMs: 15_000,
    refreshTrigger: onForeground,
  }),
  units: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_UNIT_WS_METHODS.ticket),
    tag: HARNESS_UNIT_WS_METHODS.ticket,
    staleTimeMs: 15_000,
    refreshTrigger: onForeground,
  }),
  test: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_TESTS_WS_METHODS.get),
    tag: HARNESS_TESTS_WS_METHODS.get,
    staleTimeMs: 15_000,
    refreshTrigger: ({ environmentId, input }) =>
      testSignal(JSON.stringify([environmentId, input.ticket])),
  }),
  cards: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_WAITING_WS_METHODS.cards),
    tag: HARNESS_WAITING_WS_METHODS.cards,
    staleTimeMs: 15_000,
    refreshTrigger: ({ environmentId }) => noticesSignal(environmentId),
  }),
  settingsCards: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_WAITING_WS_METHODS.settingsCards),
    tag: HARNESS_WAITING_WS_METHODS.settingsCards,
    staleTimeMs: 15_000,
    refreshTrigger: ({ environmentId }) => failedChatsSignal(environmentId),
  }),
  items: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_WAITING_WS_METHODS.items),
    tag: HARNESS_WAITING_WS_METHODS.items,
    staleTimeMs: 15_000,
    refreshTrigger: ({ environmentId }) => itemsSignal(environmentId),
  }),
  accounts: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.list),
    tag: HARNESS_ACCOUNT_WS_METHODS.list,
    refreshIntervalMs: 30_000,
    refreshTrigger: onForeground,
  }),
  /** Each question starts Codex on that computer, so only the accounts screen asks. */
  openAi: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.openAi),
    tag: HARNESS_ACCOUNT_WS_METHODS.openAi,
    refreshIntervalMs: 60_000,
    refreshTrigger: onForeground,
  }),
};

/** What agents ask the owner to decide on one computer, the sessions they suggest with it. */
export const cardsAtom = (environmentId: EnvironmentId) =>
  harnessQueries.cards({ environmentId, input: { withSuggestions: true } });

/** The owner's writes. Each goes to the computer named by its `environmentId`. */
export const harnessCommands = {
  mergePullRequest: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsMergePullRequest),
    tag: TICKET_WS_METHODS.ticketsMergePullRequest,
  }),
  looksRight: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsSetStage),
    tag: TICKET_WS_METHODS.ticketsSetStage,
    execute: setStageForSure,
  }),
  pullRequestHead: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsPullRequestHead),
    tag: TICKET_WS_METHODS.ticketsPullRequestHead,
  }),
  actOnCard: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_WAITING_WS_METHODS.actOnCard),
    tag: HARNESS_WAITING_WS_METHODS.actOnCard,
  }),
  dismissNotice: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_WAITING_WS_METHODS.dismissNotice),
    tag: HARNESS_WAITING_WS_METHODS.dismissNotice,
  }),
  answerTest: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TESTS_WS_METHODS.answer),
    tag: HARNESS_TESTS_WS_METHODS.answer,
  }),
  takeBackTest: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TESTS_WS_METHODS.takeBack),
    tag: HARNESS_TESTS_WS_METHODS.takeBack,
  }),
  postComment: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsPostComment),
    tag: TICKET_WS_METHODS.ticketsPostComment,
    execute: postCommentOnce(getMessages),
  }),
  answerParked: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_UNIT_WS_METHODS.answerParked),
    tag: HARNESS_UNIT_WS_METHODS.answerParked,
  }),
};

/** The answers and the computers behind them, in one value: a screen can hold it as a whole. */
export const connectionAtom = Atom.make((get) => ({
  answer: get(stepsAnswerAtom),
  away: get(awayComputersAtom),
  notConnected: get(computersAtom).filter(({ connected }) => !connected),
})).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:connection"));

/** The chats at work, over all computers, the longest first. */
export const workingChatsAtom = Atom.make((get): ReadonlyArray<ChatAtStep> => {
  const steps = get(chatStepsAtom);
  return get(environmentThreadShells.quietThreadShellsAtom)
    .flatMap((shell): ReadonlyArray<ChatAtStep> => {
      const chat = shell.archivedAt === null ? steps.get(keyOf(shell)) : undefined;
      return chat?.step.kind === "working" ? [{ shell, chat }] : [];
    })
    .sort((a, b) => a.chat.since.localeCompare(b.chat.since));
}).pipe(Atom.withLabel("mobile:harness:working-chats"));

/** What each computer holds beside its chats' next steps. */
export const waitingSourcesAtom = Atom.make((get): ReadonlyArray<WaitingSource> =>
  get(computersAtom).map(({ environmentId, name }) => ({
    environmentId,
    computer: name,
    items: lastList(get(harnessQueries.items({ environmentId, input: {} }))),
    cards: lastList(get(cardsAtom(environmentId))),
    settings: lastList(get(harnessQueries.settingsCards({ environmentId, input: {} }))),
  })),
).pipe(Atom.withLabel("mobile:harness:waiting-sources"));

/** Where each ticket's chat runs; keeps its last answer while the computers are asked again. */
export const lastTicketHomeAtom = Atom.family((code: string) =>
  keepLast(ticketHomeAtom(code)).pipe(Atom.withLabel(`mobile:harness:last-ticket-home:${code}`)),
);

/** One day's plan (`YYYY-MM-DD`), read by one computer. */
export const ticketsDayAtom = Atom.family((date: string) =>
  Atom.make((get) =>
    ticketsDay(get(computersAtom), get(awayAtom), (environmentId) =>
      get(harnessQueries.ticketsToday({ environmentId, input: { date } })),
    ),
  ).pipe(Atom.withLabel(`mobile:harness:tickets-day:${date}`)),
);

const ticketStepsIn = (get: Atom.AtomContext, computers: ReadonlySet<EnvironmentId>) =>
  ticketStepsOn(computers, get(environmentThreadShells.quietThreadShellsAtom), get(chatStepsAtom));

/** What comes next in each ticket's chat, by ticket code, on the owner's own computers. */
export const ticketStepsAtom = Atom.make((get) =>
  ticketStepsIn(get, ownComputerIds(get(computersAtom))),
).pipe(Atom.withLabel("mobile:harness:ticket-steps"));

/** The same on one computer, for the page that opens the ticket's chat there. */
export const computerTicketStepsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => ticketStepsIn(get, new Set([environmentId]))).pipe(
    Atom.withLabel(`mobile:harness:ticket-steps:${environmentId}`),
  ),
);

/** The computers whose cards, notices or setup on Waiting can't be read, though they are there. */
export const unreadComputersAtom = Atom.make((get) =>
  unreadComputers(get(computersAtom), (environmentId) => [
    get(harnessQueries.items({ environmentId, input: {} })),
    get(cardsAtom(environmentId)),
    get(harnessQueries.settingsCards({ environmentId, input: {} })),
  ]),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness:unread-computers"));

/** The accounts for the widgets: no page shows them, so they are read less often. */
const widgetAccounts = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: `${label(HARNESS_ACCOUNT_WS_METHODS.list)}:widgets`,
  tag: HARNESS_ACCOUNT_WS_METHODS.list,
  refreshIntervalMs: 5 * 60_000,
  refreshTrigger: onForeground,
});

/** What the widgets are told: null while the app still reads what waits. */
export const widgetNewsAtom = Atom.make((get) =>
  widgetNews({
    ready: get(workspaceConnections.isReadyAtom),
    computers: get(tellingAtom),
    away: get(awayAtom),
    answer: get(stepsAnswerAtom),
    answers: get(answersAtom),
    shells: get(environmentThreadShells.quietThreadShellsAtom),
    steps: get(chatStepsAtom),
    tests: get(testsAtom).tests,
    accountsOf: (environmentId) => get(widgetAccounts({ environmentId, input: {} })),
  }),
).pipe(Atom.withLabel("mobile:harness:widget-news"));

export const activityNewsAtom = Atom.make((get) =>
  activityNews({
    loaded: get(shellsLoadedAtom),
    computers: get(tellingIdsAtom).length,
    shells: get(environmentThreadShells.quietThreadShellsAtom),
    tests: get(testsAtom),
  }),
).pipe(Atom.withLabel("mobile:harness:activity-news"));
