import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CredentialsStatus } from "@t3tools/contracts/credentialVault";
import type { EnvironmentId } from "@t3tools/contracts";
import { createContext, useContext, type ReactNode } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { HarnessDataState } from "../accounts/harnessAccountsClient";
import { refreshProjects } from "../HarnessDataProviders";
import { refreshWaitingItems } from "../waiting/harnessWaitingData";

export interface InvoyerConnection {
  readonly connected: boolean;
  /** Who the stored token signs in as; null when it was refused. */
  readonly account: string | null;
  readonly detail: string | null;
}

/** Secrets only travel client → server here; no read returns a token. */
export interface HarnessSettingsClient {
  readonly invoyer: HarnessDataState<InvoyerConnection>;
  readonly replaceInvoyerToken: (token: string) => Promise<void>;
  readonly projectsRoot: HarnessDataState<string>;
  readonly setProjectsRoot: (root: string) => Promise<void>;
  readonly credentials: HarnessDataState<CredentialsStatus>;
  readonly lockCredentials: () => Promise<void>;
}

const notWired = () => Promise.reject(new Error("This server does not serve it yet."));

const UNWIRED_SETTINGS_CLIENT: HarnessSettingsClient = {
  invoyer: { kind: "unwired" },
  replaceInvoyerToken: notWired,
  projectsRoot: { kind: "unwired" },
  setProjectsRoot: notWired,
  credentials: { kind: "unwired" },
  lockCredentials: notWired,
};

export const HarnessSettingsClientContext =
  createContext<HarnessSettingsClient>(UNWIRED_SETTINGS_CLIENT);

export function useHarnessSettingsClient(): HarnessSettingsClient {
  return useContext(HarnessSettingsClientContext);
}

const INVOYER_TRACKER = "invoyer";

/** What a new Invoyer token changes: both lists were read with the old token, or with none. */
export const INVOYER_REFRESHERS: ReadonlyArray<() => void> = [refreshProjects, refreshWaitingItems];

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
    <HarnessSettingsClientContext.Provider value={{ ...outer, invoyer, replaceInvoyerToken }}>
      {props.children}
    </HarnessSettingsClientContext.Provider>
  );
}

/** Invoyer rides on the issue-tracker RPCs that already exist; the rest waits for wiring. */
export function HarnessSettingsLiveProvider({ children }: { readonly children: ReactNode }) {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? (
    children
  ) : (
    <InvoyerProvider environmentId={environmentId}>{children}</InvoyerProvider>
  );
}
