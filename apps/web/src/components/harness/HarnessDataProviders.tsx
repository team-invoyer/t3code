import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { CREDENTIALS_WS_METHODS } from "@t3tools/contracts/credentialVault";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import {
  HARNESS_ACCOUNT_WS_METHODS,
  HarnessAccountError,
} from "@t3tools/contracts/harnessAccounts";
import { HARNESS_ARCHIVE_WS_METHODS } from "@t3tools/contracts/harnessArchive";
import { HARNESS_CHROME_WS_METHODS } from "@t3tools/contracts/harnessChrome";
import { HARNESS_GATE_WS_METHODS } from "@t3tools/contracts/harnessGate";
import { HARNESS_PROJECT_WS_METHODS } from "@t3tools/contracts/harnessProjects";
import { HARNESS_TOOLS_WS_METHODS, harnessTaskCode } from "@t3tools/contracts/harnessTools";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useContext, type ReactNode } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { useThreadActions } from "~/hooks/useThreadActions";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";

import { readProviderAuthCallbackMode } from "../settings/providerSignInRouting";
import {
  HarnessAccountsClientContext,
  type HarnessAccountsClient,
  type HarnessDataState,
  type HarnessLoginsClient,
  type HarnessOpenAiSignIn,
} from "./accounts/harnessAccountsClient";
import {
  askedComputersAtom,
  computersAtom,
  connectionsAtom,
  continueSession,
  invoyerReadersAtom,
  startChoicesAtom,
  ticketHomeAtom,
  ticketHomesAtom,
  useChosenComputerId,
} from "./computers";
import { HarnessGateClientContext, type HarnessGateClient } from "./servers/harnessGateClient";
import { ChromeMirrorSourceContext, type ChromeMirrorSource } from "./smoke/LiveChromeMirror";
import {
  HarnessSettingsClientContext,
  HarnessSettingsLiveProvider,
  type HarnessSettingsClient,
} from "./settings/harnessSettingsClient";
import { archivedThreads, searchHits } from "./tools/harnessSearch";
import {
  HarnessSourceError,
  HarnessSourceProvider,
  todayIsoDate,
  type HarnessSource,
} from "./tools/harnessSource";

// The Harness screens' data over the chosen computer's RPCs. Screens keep their own client
// interfaces (tests pass fakes); this file is the only place they meet the wire.

const label = (tag: string) => `environment-data:${tag}`;
const OLD_HARNESS_PAGE = 50;
// idleTtlMs 0: the stream must end when the last viewer leaves, or Chrome keeps capturing.
export const chromeMirror = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-chrome:mirror",
  tag: HARNESS_CHROME_WS_METHODS.mirror,
  idleTtlMs: 0,
});
// idleTtlMs 0: the state holds the sign-in link, which must not outlive the dialog that shows it.
const loginState = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_ACCOUNT_WS_METHODS.watchLogin),
  tag: HARNESS_ACCOUNT_WS_METHODS.watchLogin,
  idleTtlMs: 0,
});
const openAiSignInState = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn),
  tag: HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn,
  idleTtlMs: 0,
});
const command = {
  ticketsToday: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsToday),
    tag: TICKET_WS_METHODS.ticketsToday,
  }),
  ticketsGet: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsGet),
    tag: TICKET_WS_METHODS.ticketsGet,
  }),
  ticketsProjects: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsProjects),
    tag: TICKET_WS_METHODS.ticketsProjects,
  }),
  createTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsCreateTask),
    tag: TICKET_WS_METHODS.ticketsCreateTask,
  }),
  createSubtask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(TICKET_WS_METHODS.ticketsCreateSubtask),
    tag: TICKET_WS_METHODS.ticketsCreateSubtask,
  }),
  sessionPreview: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.sessionPreview),
    tag: HARNESS_TOOLS_WS_METHODS.sessionPreview,
  }),
  ticketCoordinators: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.ticketCoordinators),
    tag: HARNESS_TOOLS_WS_METHODS.ticketCoordinators,
  }),
  projectsList: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_PROJECT_WS_METHODS.list),
    tag: HARNESS_PROJECT_WS_METHODS.list,
  }),
  projectsLink: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_PROJECT_WS_METHODS.link),
    tag: HARNESS_PROJECT_WS_METHODS.link,
  }),
  projectsUnlink: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_PROJECT_WS_METHODS.unlink),
    tag: HARNESS_PROJECT_WS_METHODS.unlink,
  }),
  projectsAddRepository: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_PROJECT_WS_METHODS.addRepository),
    tag: HARNESS_PROJECT_WS_METHODS.addRepository,
  }),
  projectsSetRoot: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_PROJECT_WS_METHODS.setRoot),
    tag: HARNESS_PROJECT_WS_METHODS.setRoot,
  }),
  queueRows: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.queueRows),
    tag: HARNESS_TOOLS_WS_METHODS.queueRows,
  }),
  queueStart: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.queueStart),
    tag: HARNESS_TOOLS_WS_METHODS.queueStart,
  }),
  queueRuns: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.queueRuns),
    tag: HARNESS_TOOLS_WS_METHODS.queueRuns,
  }),
  unitsBoard: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.unitsBoard),
    tag: HARNESS_TOOLS_WS_METHODS.unitsBoard,
  }),
  scheduledList: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.scheduledList),
    tag: HARNESS_TOOLS_WS_METHODS.scheduledList,
  }),
  scheduledView: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.scheduledView),
    tag: HARNESS_TOOLS_WS_METHODS.scheduledView,
  }),
  scheduledApprove: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.scheduledApprove),
    tag: HARNESS_TOOLS_WS_METHODS.scheduledApprove,
  }),
  scheduledRevoke: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.scheduledRevoke),
    tag: HARNESS_TOOLS_WS_METHODS.scheduledRevoke,
  }),
  draftsList: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.draftsList),
    tag: HARNESS_TOOLS_WS_METHODS.draftsList,
  }),
  draftsApprove: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.draftsApprove),
    tag: HARNESS_TOOLS_WS_METHODS.draftsApprove,
  }),
  draftsDiscard: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.draftsDiscard),
    tag: HARNESS_TOOLS_WS_METHODS.draftsDiscard,
  }),
  runList: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.runList),
    tag: HARNESS_TOOLS_WS_METHODS.runList,
  }),
  runStart: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.runStart),
    tag: HARNESS_TOOLS_WS_METHODS.runStart,
  }),
  runStop: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.runStop),
    tag: HARNESS_TOOLS_WS_METHODS.runStop,
  }),
  runLog: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.runLog),
    tag: HARNESS_TOOLS_WS_METHODS.runLog,
  }),
  searchThreads: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: `${label(ORCHESTRATION_V2_WS_METHODS.searchThreads)}:harness`,
    tag: ORCHESTRATION_V2_WS_METHODS.searchThreads,
  }),
  archivedSnapshot: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: `${label(ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot)}:harness`,
    tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  }),
  oldHarnessArchive: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ARCHIVE_WS_METHODS.list),
    tag: HARNESS_ARCHIVE_WS_METHODS.list,
  }),
  accountsAdd: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.add),
    tag: HARNESS_ACCOUNT_WS_METHODS.add,
  }),
  accountsRemove: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.remove),
    tag: HARNESS_ACCOUNT_WS_METHODS.remove,
  }),
  accountsSetIdentity: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.setIdentity),
    tag: HARNESS_ACCOUNT_WS_METHODS.setIdentity,
  }),
  accountsMarkSignedIn: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.markSignedIn),
    tag: HARNESS_ACCOUNT_WS_METHODS.markSignedIn,
  }),
  accountsList: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: `${label(HARNESS_ACCOUNT_WS_METHODS.list)}:now`,
    tag: HARNESS_ACCOUNT_WS_METHODS.list,
  }),
  accountsAddLogin: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.addLogin),
    tag: HARNESS_ACCOUNT_WS_METHODS.addLogin,
  }),
  accountsStartLogin: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.startLogin),
    tag: HARNESS_ACCOUNT_WS_METHODS.startLogin,
  }),
  accountsCompleteLogin: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.completeLogin),
    tag: HARNESS_ACCOUNT_WS_METHODS.completeLogin,
  }),
  accountsCancelLogin: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.cancelLogin),
    tag: HARNESS_ACCOUNT_WS_METHODS.cancelLogin,
  }),
  accountsConfirmLogin: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.confirmLogin),
    tag: HARNESS_ACCOUNT_WS_METHODS.confirmLogin,
  }),
  openAiStart: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn),
    tag: HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn,
  }),
  openAiCancel: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn),
    tag: HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn,
  }),
  openAiSignOut: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi),
    tag: HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi,
  }),
  gateDistrust: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_GATE_WS_METHODS.distrust),
    tag: HARNESS_GATE_WS_METHODS.distrust,
  }),
  gateRevokeSession: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_GATE_WS_METHODS.revokeSession),
    tag: HARNESS_GATE_WS_METHODS.revokeSession,
  }),
  credentialsLock: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(CREDENTIALS_WS_METHODS.credentialsLock),
    tag: CREDENTIALS_WS_METHODS.credentialsLock,
  }),
};

const accountsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_ACCOUNT_WS_METHODS.list),
  tag: HARNESS_ACCOUNT_WS_METHODS.list,
  refreshIntervalMs: 30_000,
});
const openAiQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_ACCOUNT_WS_METHODS.openAi),
  tag: HARNESS_ACCOUNT_WS_METHODS.openAi,
  refreshIntervalMs: 60_000,
});
const gateQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_GATE_WS_METHODS.snapshot),
  tag: HARNESS_GATE_WS_METHODS.snapshot,
  refreshIntervalMs: 30_000,
});
const projectsRevision = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel(`${label(HARNESS_PROJECT_WS_METHODS.list)}:revision`),
);
const projectsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: `${label(HARNESS_PROJECT_WS_METHODS.list)}:root`,
  tag: HARNESS_PROJECT_WS_METHODS.list,
  staleTimeMs: 30_000,
  refreshTrigger: () => projectsRevision,
});

/** Fetches the projects list again, e.g. once the Invoyer token changed. */
export function refreshProjects(): void {
  appAtomRegistry.update(projectsRevision, (revision) => revision + 1);
}
const credentialsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(CREDENTIALS_WS_METHODS.credentialsStatus),
  tag: CREDENTIALS_WS_METHODS.credentialsStatus,
  refreshIntervalMs: 30_000,
});

const isAccountError = Schema.is(HarnessAccountError);

/** A refusal keeps the server's `reason` so screens can pick their copy. */
function sourceError(failure: unknown): Error {
  // Account refusals are whole sentences for the owner; the message puts the operation in front.
  if (isAccountError(failure)) return new Error(failure.detail);
  if (failure instanceof Error && "reason" in failure && typeof failure.reason === "string") {
    return new HarnessSourceError(
      failure.reason as ConstructorParameters<typeof HarnessSourceError>[0],
      failure.message,
    );
  }
  return failure instanceof Error ? failure : new Error(String(failure));
}

async function call<W, A, E>(
  registry: AtomRegistry.AtomRegistry,
  atomCommand: AtomCommand<W, A, E>,
  value: W,
): Promise<A> {
  const result = await runAtomCommand(registry, atomCommand, value, {
    label: atomCommand.label,
    reportFailure: false,
    reportDefect: true,
  });
  if (result._tag === "Success") return result.value;
  const error = sourceError(squashAtomCommandFailure(result));
  throw isAtomCommandOutcomeUnknown(result)
    ? new HarnessSourceError("no-answer", error.message)
    : error;
}

function dataState<A>(query: EnvironmentQueryView<A, unknown>): HarnessDataState<A> {
  if (query.data !== null) return { kind: "ready", value: query.data };
  if (query.error !== null) return { kind: "failed", detail: String(query.error) };
  return { kind: "loading" };
}

function mapState<A, B>(state: HarnessDataState<A>, f: (value: A) => B): HarnessDataState<B> {
  return state.kind === "ready" ? { kind: "ready", value: f(state.value) } : state;
}

type ThreadShells = ReturnType<typeof useQuietThreadShells>;

// Search reads archived sessions on every query; one snapshot serves a typing burst.
const ARCHIVED_CACHE_MS = 30_000;
const archivedCache = new Map<
  EnvironmentId,
  { readonly at: number; readonly shells: ReadonlyArray<ReturnType<typeof presentThreadShell>> }
>();
type Projects = ReturnType<typeof useProjects>;

function makeSource(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  live: () => { readonly shells: ThreadShells; readonly projects: Projects },
  open: HarnessSource["openSession"],
  unarchive: (threadId: string) => Promise<{ readonly _tag: string }>,
): HarnessSource {
  const run = <W, A, E>(
    atomCommand: AtomCommand<W, A, E>,
    input: W extends { input: infer I } ? I : never,
  ) => call(registry, atomCommand, { environmentId, input } as W);
  /** Invoyer reads the same from everywhere, so the next computer is asked where one refuses. */
  const readInvoyer = async <W, A, E>(
    atomCommand: AtomCommand<W, A, E>,
    input: W extends { input: infer I } ? I : never,
  ): Promise<A> => {
    const [first, ...others] = registry.get(invoyerReadersAtom);
    if (first === undefined) throw new Error("None of your computers is connected.");
    const ask = (reader: EnvironmentId) =>
      call(registry, atomCommand, { environmentId: reader, input } as W);
    return others.reduce(
      (answer, reader) =>
        answer.catch((refused) => ask(reader).catch(() => Promise.reject(refused))),
      ask(first),
    );
  };
  const liveShells = () => live().shells.filter((shell) => shell.environmentId === environmentId);
  const shellsWithCode = (code: string) =>
    live().shells.filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.archivedAt === null &&
        ticketCodeOf(shell) === code,
    );
  const archivedShells = async (fresh: boolean) => {
    const cached = archivedCache.get(environmentId);
    if (!fresh && cached !== undefined && Date.now() - cached.at < ARCHIVED_CACHE_MS) {
      return cached.shells;
    }
    const shells = (await run(command.archivedSnapshot, {})).threads.map((thread) =>
      presentThreadShell(environmentId, thread),
    );
    archivedCache.set(environmentId, { at: Date.now(), shells });
    return shells;
  };
  // Invoyer's side of a search: a task code, or today's plan titles. Unreachable Invoyer adds nothing.
  const invoyerCodes = async (query: string) => {
    const today = await readInvoyer(command.ticketsToday, { date: todayIsoDate() }).catch(() => []);
    const lower = query.toLowerCase();
    return [
      ...today.filter((ticket) => ticket.title.toLowerCase().includes(lower)).map((t) => t.code),
      ...(harnessTaskCode(query) === null ? [] : [harnessTaskCode(query)!]),
    ];
  };
  return {
    connectionsAtom,
    today: (date) => readInvoyer(command.ticketsToday, { date }),
    ticket: (code) => readInvoyer(command.ticketsGet, { code }),
    invoyerProjects: () => readInvoyer(command.ticketsProjects, {}),
    createTask: (input) => run(command.createTask, input),
    createSubtask: (input) => run(command.createSubtask, input),
    sessionPreview: (code) => readInvoyer(command.sessionPreview, { code }),
    runningSession: async (code) =>
      shellsWithCode(code).find((shell) => resolveThreadListStatus(shell) === "working")?.id ??
      null,
    continueSession: (code, on = environmentId) =>
      call(registry, continueSession, { environmentId: on, input: { code } }),
    coordinators: async () => {
      const connected = registry.get(askedComputersAtom).filter((computer) => computer.connected);
      if (registry.get(computersAtom).length < 2) return run(command.ticketCoordinators, {});
      const answers = await Promise.allSettled(
        connected.map((computer) =>
          call(registry, command.ticketCoordinators, {
            environmentId: computer.environmentId,
            input: {},
          }),
        ),
      );
      return answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
    },
    openSession: open,
    ticketHomeAtom,
    ticketHomesAtom,
    startChoicesAtom,
    projects: () => run(command.projectsList, {}),
    linkProject: (invoyerProjectId, folder) =>
      run(
        command.projectsLink,
        folder === undefined ? { invoyerProjectId } : { invoyerProjectId, folder },
      ),
    unlinkProject: (invoyerProjectId) => run(command.projectsUnlink, { invoyerProjectId }),
    addRepository: (shown) => run(command.projectsAddRepository, shown),
    folderSessions: async (folder) => {
      const projectIds = new Set(
        live()
          .projects.filter(
            (project) =>
              project.environmentId === environmentId && project.workspaceRoot === folder,
          )
          .map((project) => project.id),
      );
      return live()
        .shells.filter(
          (shell) =>
            shell.environmentId === environmentId &&
            shell.archivedAt === null &&
            projectIds.has(shell.projectId) &&
            resolveThreadListStatus(shell) === "working",
        )
        .map((shell) => ({ threadId: shell.id, title: shell.title, branch: shell.branch }));
    },
    queueRows: (date) => run(command.queueRows, { date }),
    queueStart: (date, codes) => run(command.queueStart, { date, codes }),
    queueRuns: (dates) => run(command.queueRuns, { dates }),
    board: () => run(command.unitsBoard, {}),
    scheduled: () => run(command.scheduledList, {}),
    scheduledView: async (taskId, code) =>
      (await run(command.scheduledView, { taskId, code })).seen,
    scheduledApprove: async (input) => {
      await run(command.scheduledApprove, input);
    },
    scheduledRevoke: async (taskId) => {
      await run(command.scheduledRevoke, { taskId });
    },
    drafts: () => run(command.draftsList, {}),
    approveDraft: (draft, text) =>
      run(command.draftsApprove, { id: draft.id, text, seen: draft.seen }),
    discardDraft: async (draft) => {
      await run(command.draftsDiscard, { id: draft.id, seen: draft.seen });
    },
    runCommands: () => run(command.runList, {}),
    startRun: async (id) => {
      await run(command.runStart, { id });
    },
    stopRun: async (id) => {
      await run(command.runStop, { id });
    },
    runLog: (id) => run(command.runLog, { id }),
    search: async (query) => {
      const [found, archived, ticketCodes] = await Promise.all([
        run(command.searchThreads, { query, limit: 50 }),
        archivedShells(false),
        invoyerCodes(query),
      ]);
      const live = liveShells();
      return searchHits({
        query,
        matches: found.matches,
        shells: [...live, ...archived],
        ticketCodes,
      });
    },
    archived: async () => archivedThreads(await archivedShells(true)),
    unarchive: async (threadIds) => {
      for (const threadId of threadIds) {
        const result = await unarchive(threadId);
        if (result._tag === "Failure") throw new Error(`Could not unarchive ${threadId}.`);
      }
    },
    oldHarnessArchive: (cursor) =>
      run(command.oldHarnessArchive, { cursor, limit: OLD_HARNESS_PAGE }),
  };
}

/** A chat's tab is in the Chrome of the computer it runs on, whichever one the pages show. */
export function ChromeMirrorProvider(props: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const registry = useContext(RegistryContext);
  const environmentId = useThreadRouteRef()?.environmentId ?? props.environmentId;
  const source: ChromeMirrorSource = (tabId, onEvent) =>
    registry.subscribe(chromeMirror({ environmentId, input: { tabId } }), (result) => {
      if (result._tag === "Success") onEvent(result.value);
    });
  return <ChromeMirrorSourceContext value={source}>{props.children}</ChromeMirrorSourceContext>;
}

function HarnessLiveProviders(props: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const { environmentId } = props;
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const shells = useQuietThreadShells();
  const projects = useProjects();
  const live = useStableCallback(() => ({ shells, projects }));
  const open = useStableCallback((threadId: string, on: EnvironmentId = environmentId) => {
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId: on, threadId } });
  });

  const accounts = useEnvironmentQuery(accountsQuery({ environmentId, input: {} }));
  // One right for every account write and every login method.
  const canWriteAccounts = useAtomValue(command.accountsMarkSignedIn.permissionAtom(environmentId));
  const gate = useEnvironmentQuery(gateQuery({ environmentId, input: {} }));
  const projectList = useEnvironmentQuery(projectsQuery({ environmentId, input: {} }));
  const credentials = useEnvironmentQuery(credentialsQuery({ environmentId, input: {} }));

  // Stable while the environment is: screens re-read whenever the source changes.
  const { unarchiveThread } = useThreadActions();
  const unarchive = useStableCallback((threadId: string) =>
    unarchiveThread(scopeThreadRef(environmentId, threadId as ThreadId)),
  );
  const source = makeSource(registry, environmentId, live, open, unarchive);

  const write = async <W, A, E>(
    atomCommand: AtomCommand<W, A, E>,
    value: W,
    refresh: () => void,
  ) => {
    const result = await call(registry, atomCommand, value);
    refresh();
    return result;
  };

  const watchLogin: HarnessLoginsClient["watch"] = useStableCallback(
    (accountId, onState, onFailed) =>
      registry.subscribe(
        loginState({ environmentId, input: { accountId } }),
        (result) => {
          if (result._tag === "Success") onState(result.value);
          if (result._tag === "Failure") onFailed(sourceError(Cause.squash(result.cause)).message);
        },
        { immediate: true },
      ),
  );
  const fetchAccounts: HarnessLoginsClient["fetchList"] = useStableCallback(async () => {
    const list = await write(command.accountsList, { environmentId, input: {} }, accounts.refresh);
    return list.accounts;
  });
  const servesLogins =
    accounts.data?.accounts.some((account) => account.signedInAs !== undefined) ?? false;
  const loginsClient: HarnessLoginsClient = {
    add: (input) => write(command.accountsAddLogin, { environmentId, input }, accounts.refresh),
    start: async (accountId) => {
      const callbackMode = readProviderAuthCallbackMode(environmentId);
      await write(
        command.accountsStartLogin,
        { environmentId, input: { accountId, callbackMode } },
        accounts.refresh,
      );
    },
    complete: async (accountId, flowId, callbackUrl) => {
      await call(registry, command.accountsCompleteLogin, {
        environmentId,
        input: { accountId, flowId, callbackUrl },
      });
    },
    cancel: async (accountId, flowId) => {
      await write(
        command.accountsCancelLogin,
        { environmentId, input: { accountId, flowId } },
        accounts.refresh,
      );
    },
    confirm: async (accountId, email) => {
      await write(
        command.accountsConfirmLogin,
        { environmentId, input: { accountId, email } },
        accounts.refresh,
      );
    },
    watch: watchLogin,
    fetchList: fetchAccounts,
  };

  const watchOpenAi: HarnessOpenAiSignIn["watch"] = useStableCallback((onState, onFailed) =>
    registry.subscribe(
      openAiSignInState({ environmentId, input: {} }),
      (result) => {
        if (result._tag === "Success") onState(result.value);
        if (result._tag === "Failure") onFailed(sourceError(Cause.squash(result.cause)).message);
      },
      { immediate: true },
    ),
  );
  const openAiSignIn: HarnessOpenAiSignIn = {
    start: async () => {
      const callbackMode = readProviderAuthCallbackMode(environmentId);
      await call(registry, command.openAiStart, { environmentId, input: { callbackMode } });
    },
    cancel: async (flowId) => {
      await call(registry, command.openAiCancel, { environmentId, input: { flowId } });
    },
    watch: watchOpenAi,
    signOut: async () => {
      await call(registry, command.openAiSignOut, { environmentId, input: {} });
    },
  };

  const accountsClient: HarnessAccountsClient = {
    accounts: dataState(accounts),
    measure: () =>
      write(command.accountsList, { environmentId, input: { measure: true } }, accounts.refresh),
    add: canWriteAccounts
      ? (input) => write(command.accountsAdd, { environmentId, input }, accounts.refresh)
      : null,
    remove: canWriteAccounts
      ? async (accountId) => {
          await write(
            command.accountsRemove,
            { environmentId, input: { accountId } },
            accounts.refresh,
          );
        }
      : null,
    setIdentity: canWriteAccounts
      ? async (accountId, identity) => {
          await write(
            command.accountsSetIdentity,
            { environmentId, input: { accountId, identity } },
            accounts.refresh,
          );
        }
      : null,
    markSignedIn: canWriteAccounts
      ? async (accountId) => {
          await write(
            command.accountsMarkSignedIn,
            { environmentId, input: { accountId } },
            accounts.refresh,
          );
        }
      : null,
    logins: canWriteAccounts && servesLogins ? loginsClient : null,
    openAi: {
      account: openAiQuery({ environmentId, input: {} }),
      signIn: canWriteAccounts ? openAiSignIn : null,
    },
  };

  const gateClient: HarnessGateClient = {
    snapshot: dataState(gate),
    distrust: async (host) => {
      await write(command.gateDistrust, { environmentId, input: host }, gate.refresh);
    },
    revokeSession: async (threadId) => {
      await write(command.gateRevokeSession, { environmentId, input: { threadId } }, gate.refresh);
    },
    sessionTitle: (threadId) =>
      shells.find((shell) => shell.environmentId === environmentId && shell.id === threadId)
        ?.title ?? null,
  };

  return (
    <HarnessAccountsClientContext value={accountsClient}>
      <HarnessGateClientContext value={gateClient}>
        <HarnessSettingsBase
          projectsRoot={mapState(dataState(projectList), (list) => list.root)}
          setProjectsRoot={async (root) => {
            await write(
              command.projectsSetRoot,
              { environmentId, input: { root } },
              projectList.refresh,
            );
          }}
          credentials={dataState(credentials)}
          lockCredentials={async () => {
            await write(command.credentialsLock, { environmentId, input: {} }, credentials.refresh);
          }}
        >
          <HarnessSourceProvider source={source}>
            <ChromeMirrorProvider environmentId={environmentId}>
              {props.children}
            </ChromeMirrorProvider>
          </HarnessSourceProvider>
        </HarnessSettingsBase>
      </HarnessGateClientContext>
    </HarnessAccountsClientContext>
  );
}

/** Projects root and 1Password here; Invoyer layers on top through the issue-tracker RPCs. */
function HarnessSettingsBase(
  props: Pick<
    HarnessSettingsClient,
    "projectsRoot" | "setProjectsRoot" | "credentials" | "lockCredentials"
  > & { readonly children: ReactNode },
) {
  const outer = useContext(HarnessSettingsClientContext);
  const { children, ...settings } = props;
  return (
    <HarnessSettingsClientContext value={{ ...outer, ...settings }}>
      <HarnessSettingsLiveProvider>{children}</HarnessSettingsLiveProvider>
    </HarnessSettingsClientContext>
  );
}

/** Mounted once around the app's routes; without an environment the screens keep their defaults. */
export function HarnessDataProviders({ children }: { readonly children: ReactNode }) {
  const environmentId = useChosenComputerId();
  return environmentId === null ? (
    children
  ) : (
    // Another computer is another page: no tick, dialog or error of the last one stays.
    <HarnessLiveProviders key={environmentId} environmentId={environmentId}>
      {children}
    </HarnessLiveProviders>
  );
}
