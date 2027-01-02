import { RegistryContext } from "@effect/atom-react";
import type { StartChoice, TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessArchivePage } from "@t3tools/contracts/harnessArchive";
import type {
  HarnessProjectList,
  HarnessProjectRepository,
  HarnessProjectRow,
} from "@t3tools/contracts/harnessProjects";
import type {
  HarnessClientDraft,
  HarnessQueueRow,
  HarnessQueueRun,
  HarnessQueueStarted,
  HarnessRunList,
  HarnessScheduledRow,
  HarnessSessionPreview,
  HarnessTicketBoard,
  HarnessTicketCoordinator,
  HarnessToolsErrorReason,
} from "@t3tools/contracts/harnessTools";
import type {
  TicketDetail,
  TicketProject,
  TicketsCreateSubtaskInput,
  TicketsCreateTaskInput,
  TicketSummary,
  TicketWriteResult,
} from "@t3tools/contracts/tickets";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";
import { createContext, use, useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import type { Connections } from "../computers";

/** `no-answer`: nobody knows whether the server did it, as its answer was lost. */
type SourceErrorReason = HarnessToolsErrorReason | "not-linked" | "no-answer";

/** A refusal the screen shows as a state; `reason` picks the copy. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- Screens read the source through promises, not Effect.
export class HarnessSourceError extends Error {
  readonly reason: SourceErrorReason;
  constructor(reason: SourceErrorReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface HarnessFolderSession {
  readonly threadId: string;
  readonly title: string;
  readonly branch: string | null;
}

export interface HarnessSearchHit {
  readonly threadId: string;
  readonly title: string;
  readonly ticketCode: string;
  readonly archived: boolean;
  readonly matches: number;
  /** Text around the first match; null when only the title or code matched. */
  readonly excerpt: {
    readonly before: string;
    readonly match: string;
    readonly after: string;
  } | null;
}

export interface HarnessArchivedThread {
  readonly threadId: string;
  readonly title: string;
  /** Null for a session without a task code. */
  readonly ticketCode: string | null;
  readonly ticketTitle: string | null;
  readonly archivedAt: string;
}

/**
 * Everything the Harness tool screens read and write. Writes are called only from click
 * handlers. `HarnessDataProviders` supplies the RPC-backed source.
 * It is one computer's, except where `on` names another one.
 */
export interface HarnessSource {
  readonly connectionsAtom: Atom.Atom<Connections>;

  readonly today: (date: string) => Promise<ReadonlyArray<TicketSummary>>;
  readonly ticket: (code: string) => Promise<TicketDetail>;
  readonly invoyerProjects: () => Promise<ReadonlyArray<TicketProject>>;
  readonly createTask: (input: TicketsCreateTaskInput) => Promise<TicketWriteResult>;
  readonly createSubtask: (input: TicketsCreateSubtaskInput) => Promise<TicketWriteResult>;

  readonly sessionPreview: (code: string) => Promise<HarnessSessionPreview>;
  /** The running session of this task, if any (client thread shells). */
  readonly runningSession: (code: string) => Promise<string | null>;
  /** Start/Continue: reopens the ticket's open coordinator, or starts one (one per ticket). */
  readonly continueSession: (
    code: string,
    on?: EnvironmentId,
  ) => Promise<{ readonly threadId: string; readonly reopened: boolean }>;
  /** Each ticket's open coordinator on every connected computer; read on demand, never polled. */
  readonly coordinators: () => Promise<ReadonlyArray<HarnessTicketCoordinator>>;
  readonly openSession: (threadId: string, on?: EnvironmentId) => void;
  /** With several computers: where the ticket's open chat is; null until each connected one said. */
  readonly ticketHomeAtom: (code: string) => Atom.Atom<TicketHome | null>;
  /** The same for all these codes, joined by spaces. */
  readonly ticketHomesAtom: (codes: string) => Atom.Atom<ReadonlyMap<string, TicketHome | null>>;
  /** With several computers: where it can start; null while they are asked. */
  readonly startChoicesAtom: (code: string) => Atom.Atom<ReadonlyArray<StartChoice> | null>;

  readonly projects: () => Promise<HarnessProjectList>;
  /** `folder` is one of the row's `choices`; without it the server takes the default. */
  readonly linkProject: (invoyerProjectId: number, folder?: string) => Promise<HarnessProjectRow>;
  readonly unlinkProject: (
    invoyerProjectId: number,
  ) => Promise<{ readonly stoppedSessions: number }>;
  /** The owner adds a new repository of a linked project, exactly as its row shows it. */
  readonly addRepository: (
    shown: { readonly invoyerProjectId: number } & Pick<
      HarnessProjectRepository,
      "name" | "folder" | "remote"
    >,
  ) => Promise<{ readonly repositories: ReadonlyArray<HarnessProjectRepository> }>;
  readonly folderSessions: (folder: string) => Promise<ReadonlyArray<HarnessFolderSession>>;

  readonly queueRows: (date: string) => Promise<ReadonlyArray<HarnessQueueRow>>;
  readonly queueStart: (
    date: string,
    codes: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<HarnessQueueStarted>>;
  readonly queueRuns: (dates: ReadonlyArray<string>) => Promise<ReadonlyArray<HarnessQueueRun>>;

  readonly board: () => Promise<ReadonlyArray<HarnessTicketBoard>>;

  readonly scheduled: () => Promise<ReadonlyArray<HarnessScheduledRow>>;
  readonly scheduledView: (taskId: string, code: string) => Promise<string>;
  readonly scheduledApprove: (input: {
    readonly taskId: string;
    readonly code: string;
    readonly seen: string;
  }) => Promise<void>;
  readonly scheduledRevoke: (taskId: string) => Promise<void>;

  readonly drafts: () => Promise<ReadonlyArray<HarnessClientDraft>>;
  readonly approveDraft: (draft: HarnessClientDraft, text: string) => Promise<TicketWriteResult>;
  /** `seen` binds the discard to the draft the owner saw. */
  readonly discardDraft: (draft: HarnessClientDraft) => Promise<void>;

  readonly runCommands: () => Promise<HarnessRunList>;
  readonly startRun: (id: string) => Promise<void>;
  /** Stops only what this server started. */
  readonly stopRun: (id: string) => Promise<void>;
  readonly runLog: (id: string) => Promise<ReadonlyArray<string>>;

  readonly search: (query: string) => Promise<ReadonlyArray<HarnessSearchHit>>;

  readonly archived: () => Promise<ReadonlyArray<HarnessArchivedThread>>;
  readonly unarchive: (threadIds: ReadonlyArray<string>) => Promise<void>;
  /** Sessions imported from old Harness, read-only, a page after `cursor` (null: first page). */
  readonly oldHarnessArchive: (cursor: number | null) => Promise<HarnessArchivePage>;
}

const refuse = async (): Promise<never> => {
  const m = await getMessages();
  throw new HarnessSourceError("unexpected", m(msg("You're not connected to a server yet.")));
};
const UNKNOWN = Atom.make(null);
const NO_HOMES = Atom.make(new Map<string, TicketHome | null>());

/** Until a computer is known there is nobody to ask, and every page says that. */
const NO_COMPUTER: HarnessSource = {
  connectionsAtom: Atom.make({ connected: "", connecting: false }),
  openSession: () => {},
  ticketHomeAtom: () => UNKNOWN,
  ticketHomesAtom: () => NO_HOMES,
  startChoicesAtom: () => UNKNOWN,
  today: refuse,
  ticket: refuse,
  invoyerProjects: refuse,
  createTask: refuse,
  createSubtask: refuse,
  sessionPreview: refuse,
  runningSession: refuse,
  continueSession: refuse,
  coordinators: refuse,
  projects: refuse,
  linkProject: refuse,
  unlinkProject: refuse,
  addRepository: refuse,
  folderSessions: refuse,
  queueRows: refuse,
  queueStart: refuse,
  queueRuns: refuse,
  board: refuse,
  scheduled: refuse,
  scheduledView: refuse,
  scheduledApprove: refuse,
  scheduledRevoke: refuse,
  drafts: refuse,
  approveDraft: refuse,
  discardDraft: refuse,
  runCommands: refuse,
  startRun: refuse,
  stopRun: refuse,
  runLog: refuse,
  search: refuse,
  archived: refuse,
  unarchive: refuse,
  oldHarnessArchive: refuse,
};

const HarnessSourceContext = createContext<HarnessSource>(NO_COMPUTER);

export function HarnessSourceProvider(props: {
  readonly source: HarnessSource;
  readonly children: ReactNode;
}) {
  return <HarnessSourceContext value={props.source}>{props.children}</HarnessSourceContext>;
}

export function useHarnessSource(): HarnessSource {
  return use(HarnessSourceContext);
}

export type Loaded<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "failed"; readonly error: Error };

/**
 * Reads once per `key` and again on `reload`; a stale answer never replaces a newer one. A page can
 * open before its computer is connected, so a read that failed is made again with the connections.
 */
export function useHarnessRead<T>(
  key: string,
  read: (source: HarnessSource) => Promise<T>,
): readonly [Loaded<T>, () => void] {
  const source = useHarnessSource();
  const registry = use(RegistryContext);
  const readSource = useStableCallback(read);
  const [state, setState] = useState<{ key: string; round: number; loaded: Loaded<T> }>({
    key,
    round: 0,
    loaded: { status: "loading" },
  });
  const [round, setRound] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the Harness source, an external system, whenever the key or a reload asks for it.
  useEffect(() => {
    let current = true;
    let failed = false;
    let connections = registry.get(source.connectionsAtom);
    const load = () => {
      const asked = connections;
      failed = false;
      readSource(source).then(
        (data) => current && setState({ key, round, loaded: { status: "ready", data } }),
        (cause: unknown) => {
          if (!current) return;
          if (asked !== connections) return load();
          failed = true;
          if (connections.connecting) return;
          const error = cause instanceof Error ? cause : new Error(String(cause));
          setState({ key, round, loaded: { status: "failed", error } });
        },
      );
    };
    const unsubscribe = registry.subscribe(source.connectionsAtom, (next) => {
      connections = next;
      if (failed) load();
    });
    load();
    return () => {
      current = false;
      unsubscribe();
    };
  }, [registry, readSource, source, key, round]);
  const reload = () => setRound((value) => value + 1);
  const loaded =
    state.key === key && state.round === round ? state.loaded : { status: "loading" as const };
  return [loaded, reload] as const;
}

export function todayIsoDate(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}
