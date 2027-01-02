import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CredentialsStatus } from "@t3tools/contracts/credentialVault";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { createContext, useContext, type ReactNode } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { HarnessDataState } from "../accounts/harnessAccountsClient";
import { askedComputersAtom, useChosenComputerId } from "../computers";
import { refreshProjects } from "../HarnessDataProviders";
import { refreshTicketsToday } from "../tickets/ticketsQuery";
import { refreshWaitingItems } from "../waiting/harnessWaitingData";

export interface InvoyerConnection {
  readonly connected: boolean;
  /** Who the stored token signs in as; null when it was refused. */
  readonly account: string | null;
  readonly detail: string | null;
}

/** The model ticket sessions start on; `selected: null` is "Claude default". */
export interface ClaudeModelChoice {
  readonly selected: string | null;
  readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}

/** Secrets only travel client → server here; no read returns a token. */
export interface HarnessSettingsClient {
  readonly invoyer: HarnessDataState<InvoyerConnection>;
  /** Null on a computer that is not the owner's: whoever runs it could read the token. */
  readonly replaceInvoyerToken: ((token: string) => Promise<void>) | null;
  readonly projectsRoot: HarnessDataState<string>;
  readonly setProjectsRoot: (root: string) => Promise<void>;
  readonly credentials: HarnessDataState<CredentialsStatus>;
  readonly lockCredentials: () => Promise<void>;
  readonly claudeModel: HarnessDataState<ClaudeModelChoice>;
  readonly setClaudeModel: (model: string | null) => void;
}

const notWired = () => Promise.reject(new Error("This server does not serve it yet."));

const UNWIRED_SETTINGS_CLIENT: HarnessSettingsClient = {
  invoyer: { kind: "unwired" },
  replaceInvoyerToken: notWired,
  projectsRoot: { kind: "unwired" },
  setProjectsRoot: notWired,
  credentials: { kind: "unwired" },
  lockCredentials: notWired,
  claudeModel: { kind: "unwired" },
  setClaudeModel: () => undefined,
};

export const HarnessSettingsClientContext =
  createContext<HarnessSettingsClient>(UNWIRED_SETTINGS_CLIENT);

export function useHarnessSettingsClient(): HarnessSettingsClient {
  return useContext(HarnessSettingsClientContext);
}

const INVOYER_TRACKER = "invoyer";

/** What a new Invoyer token changes: each was read with the old token, or with none. */
export const INVOYER_REFRESHERS: ReadonlyArray<() => void> = [
  refreshProjects,
  refreshWaitingItems,
  refreshTicketsToday,
];

export async function connectThenRefresh<R extends { readonly _tag: string }>(
  connect: () => Promise<R>,
  refreshers: ReadonlyArray<() => void>,
): Promise<R> {
  const result = await connect();
  if (result._tag === "Success") for (const refresh of refreshers) refresh();
  return result;
}

function InvoyerProvider(props: { environmentId: EnvironmentId; children: ReactNode }) {
  const outer = useHarnessSettingsClient();
  const query = useEnvironmentQuery(
    issueTrackerEnvironment.connections({ environmentId: props.environmentId, input: {} }),
  );
  const isAsked = useAtomValue(askedComputersAtom).some(
    ({ environmentId }) => environmentId === props.environmentId,
  );
  const connect = useAtomCommand(issueTrackerEnvironment.connect, { label: "connect Invoyer" });
  const tracker = query.data?.trackers.find((entry) => entry.tracker === INVOYER_TRACKER);
  const invoyer: HarnessDataState<InvoyerConnection> =
    query.data === null
      ? query.error !== null
        ? { kind: "failed", detail: String(query.error) }
        : { kind: "loading" }
      : tracker === undefined
        ? { kind: "unwired" }
        : {
            kind: "ready",
            value: {
              connected: tracker.connected,
              account: tracker.account,
              detail: tracker.detail,
            },
          };
  const replaceInvoyerToken = async (token: string) => {
    if (tracker === undefined) throw new Error("This server has no Invoyer connection.");
    const result = await connectThenRefresh(
      () =>
        connect({
          environmentId: props.environmentId,
          input: { tracker: tracker.tracker, token: token.trim() },
        }),
      INVOYER_REFRESHERS,
    );
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  };
  return (
    <HarnessSettingsClientContext.Provider
      value={{ ...outer, invoyer, replaceInvoyerToken: isAsked ? replaceInvoyerToken : null }}
    >
      {props.children}
    </HarnessSettingsClientContext.Provider>
  );
}

const CLAUDE_INSTANCE = defaultInstanceIdForDriver(ProviderDriverKind.make("claudeAgent"));

/** The server's own default model setting, offered with the models its Claude instance lists. */
function ClaudeModelProvider(props: { environmentId: EnvironmentId; children: ReactNode }) {
  const outer = useHarnessSettingsClient();
  const selection = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.defaultModelSelection,
  );
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(props.environmentId);
  const claude = providers?.find((provider) => provider.instanceId === CLAUDE_INSTANCE);
  const claudeModel: HarnessDataState<ClaudeModelChoice> =
    providers === undefined
      ? { kind: "loading" }
      : {
          kind: "ready",
          value: {
            selected: selection?.model ?? null,
            models: (claude?.models ?? []).map(({ slug, name }) => ({ slug, name })),
          },
        };
  const setClaudeModel = (model: string | null) =>
    updateSettings({
      defaultModelSelection: model === null ? null : { instanceId: CLAUDE_INSTANCE, model },
    });
  return (
    <HarnessSettingsClientContext.Provider value={{ ...outer, claudeModel, setClaudeModel }}>
      {props.children}
    </HarnessSettingsClientContext.Provider>
  );
}

/** Invoyer rides on the issue-tracker RPCs that already exist; the rest waits for wiring. */
export function HarnessSettingsLiveProvider({ children }: { readonly children: ReactNode }) {
  const environmentId = useChosenComputerId();
  return environmentId === null ? (
    children
  ) : (
    <InvoyerProvider environmentId={environmentId}>
      <ClaudeModelProvider environmentId={environmentId}>{children}</ClaudeModelProvider>
    </InvoyerProvider>
  );
}
