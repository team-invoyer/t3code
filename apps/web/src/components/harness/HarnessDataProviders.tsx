import { RegistryContext } from "@effect/atom-react";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { CREDENTIALS_WS_METHODS } from "@t3tools/contracts/credentialVault";
import type { EnvironmentId } from "@t3tools/contracts";
import { HARNESS_ACCOUNT_WS_METHODS } from "@t3tools/contracts/harnessAccounts";
import { HARNESS_GATE_WS_METHODS } from "@t3tools/contracts/harnessGate";
import { HARNESS_PROJECT_WS_METHODS } from "@t3tools/contracts/harnessProjects";
import { HARNESS_TOOLS_WS_METHODS } from "@t3tools/contracts/harnessTools";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { useNavigate } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { useContext, type ReactNode } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";

import {
  HarnessAccountsClientContext,
  type HarnessAccountsClient,
  type HarnessDataState,
} from "./accounts/harnessAccountsClient";
import { HarnessGateClientContext, type HarnessGateClient } from "./servers/harnessGateClient";
import {
  HarnessSettingsClientContext,
  HarnessSettingsLiveProvider,
  type HarnessSettingsClient,
} from "./settings/harnessSettingsClient";
import {
  HarnessSourceError,
  HarnessSourceProvider,
  type HarnessSource,
} from "./tools/harnessSource";
import { mockHarnessSource } from "./tools/mockHarnessSource";

// The Harness screens' data over the primary environment's RPCs. Screens keep their own client
// interfaces (tests pass fakes); this file is the only place they meet the wire.

const label = (tag: string) => `environment-data:${tag}`;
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
  sessionStart: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: label(HARNESS_TOOLS_WS_METHODS.sessionStart),
    tag: HARNESS_TOOLS_WS_METHODS.sessionStart,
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
const gateQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(HARNESS_GATE_WS_METHODS.snapshot),
  tag: HARNESS_GATE_WS_METHODS.snapshot,
  refreshIntervalMs: 30_000,
});
const projectsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: `${label(HARNESS_PROJECT_WS_METHODS.list)}:root`,
  tag: HARNESS_PROJECT_WS_METHODS.list,
  staleTimeMs: 30_000,
});
const credentialsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: label(CREDENTIALS_WS_METHODS.credentialsStatus),
  tag: CREDENTIALS_WS_METHODS.credentialsStatus,
  refreshIntervalMs: 30_000,
});

/** A refusal keeps the server's `reason` so screens can pick their copy. */
function sourceError(failure: unknown): Error {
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
  throw sourceError(squashAtomCommandFailure(result));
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
type Projects = ReturnType<typeof useProjects>;

function makeSource(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  live: () => { readonly shells: ThreadShells; readonly projects: Projects },
  open: (threadId: string) => void,
): HarnessSource {
  const run = <W, A, E>(
    atomCommand: AtomCommand<W, A, E>,
    input: W extends { input: infer I } ? I : never,
  ) => call(registry, atomCommand, { environmentId, input } as W);
  const shellsWithCode = (code: string) =>
    live().shells.filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.archivedAt === null &&
        (shell.issues ?? []).some((issue) => issue.displayKey === code),
    );
  return {
    ...mockHarnessSource,
    today: (date) => run(command.ticketsToday, { date }),
    ticket: (code) => run(command.ticketsGet, { code }),
    invoyerProjects: () => run(command.ticketsProjects, {}),
    createTask: (input) => run(command.createTask, input),
    createSubtask: (input) => run(command.createSubtask, input),
    sessionPreview: (code) => run(command.sessionPreview, { code }),
    runningSession: async (code) =>
      shellsWithCode(code).find((shell) => resolveThreadListStatus(shell) === "working")?.id ??
      null,
    startSession: (code) => run(command.sessionStart, { code }),
    openSession: open,
    projects: () => run(command.projectsList, {}),
    linkProject: (invoyerProjectId) => run(command.projectsLink, { invoyerProjectId }),
    unlinkProject: (invoyerProjectId) => run(command.projectsUnlink, { invoyerProjectId }),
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
    approveDraft: (id, text) => run(command.draftsApprove, { id, text }),
    discardDraft: async (id) => {
      await run(command.draftsDiscard, { id });
    },
  };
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
  const open = useStableCallback((threadId: string) => {
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  });

  const accounts = useEnvironmentQuery(accountsQuery({ environmentId, input: {} }));
  const gate = useEnvironmentQuery(gateQuery({ environmentId, input: {} }));
  const projectList = useEnvironmentQuery(projectsQuery({ environmentId, input: {} }));
  const credentials = useEnvironmentQuery(credentialsQuery({ environmentId, input: {} }));

  // Stable while the environment is: screens re-read whenever the source changes.
  const source = makeSource(registry, environmentId, live, open);

  const write = async <W, A, E>(
    atomCommand: AtomCommand<W, A, E>,
    value: W,
    refresh: () => void,
  ) => {
    const result = await call(registry, atomCommand, value);
    refresh();
    return result;
  };

  const accountsClient: HarnessAccountsClient = {
    accounts: dataState(accounts),
    add: (input) => write(command.accountsAdd, { environmentId, input }, accounts.refresh),
    remove: async (accountId) => {
      await write(
        command.accountsRemove,
        { environmentId, input: { accountId } },
        accounts.refresh,
      );
    },
    setIdentity: async (accountId, identity) => {
      await write(
        command.accountsSetIdentity,
        { environmentId, input: { accountId, identity } },
        accounts.refresh,
      );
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
    sessionTitle: (threadId) => shells.find((shell) => shell.id === threadId)?.title ?? null,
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
          <HarnessSourceProvider source={source}>{props.children}</HarnessSourceProvider>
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
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? (
    children
  ) : (
    <HarnessLiveProviders environmentId={environmentId}>{children}</HarnessLiveProviders>
  );
}
