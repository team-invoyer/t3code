import type { HarnessProjectList, HarnessProjectRow } from "@t3tools/contracts/harnessProjects";
import type {
  HarnessClientDraft,
  HarnessQueueRow,
  HarnessQueueRun,
  HarnessQueueStarted,
  HarnessScheduledRow,
  HarnessSessionPreview,
  HarnessTicketBoard,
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
import { createContext, use, useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import { mockHarnessSource } from "./mockHarnessSource";

/** A refusal the screen shows as a state; `reason` picks the copy. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- Screens read the source through promises, not Effect.
export class HarnessSourceError extends Error {
  readonly reason: HarnessToolsErrorReason | "not-linked";
  constructor(reason: HarnessToolsErrorReason | "not-linked", message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface HarnessFolderSession {
  readonly threadId: string;
  readonly title: string;
  readonly branch: string | null;
}

export interface HarnessRunCommand {
  readonly id: string;
  readonly project: string;
  readonly name: string;
  readonly command: string;
  readonly address: string | null;
  readonly heavy: boolean;
  readonly status: "running" | "failed" | "stopped";
  readonly statusText: string;
}

export interface HarnessRunEnvironment {
  readonly lockFile: string;
  readonly lockHeld: boolean;
  readonly lockNote: string;
  readonly mailCount: number | null;
  readonly mailUrl: string;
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
  /** Null for a session without a task code; Harness never groups those. */
  readonly ticketCode: string | null;
  readonly ticketTitle: string | null;
  readonly archivedAt: string;
}

/**
 * Everything the Harness tool screens read and write. Writes are called only from click
 * handlers. The mock stands in until the coordinator wires the RPC-backed source (U14 P1).
 */
export interface HarnessSource {
  readonly today: (date: string) => Promise<ReadonlyArray<TicketSummary>>;
  readonly ticket: (code: string) => Promise<TicketDetail>;
  readonly invoyerProjects: () => Promise<ReadonlyArray<TicketProject>>;
  readonly createTask: (input: TicketsCreateTaskInput) => Promise<TicketWriteResult>;
  readonly createSubtask: (input: TicketsCreateSubtaskInput) => Promise<TicketWriteResult>;

  readonly sessionPreview: (code: string) => Promise<HarnessSessionPreview>;
  /** The running session of this task, if any (client thread shells). */
  readonly runningSession: (code: string) => Promise<string | null>;
  readonly startSession: (code: string) => Promise<{ readonly threadId: string }>;
  readonly openSession: (threadId: string) => void;

  readonly projects: () => Promise<HarnessProjectList>;
  readonly linkProject: (invoyerProjectId: number) => Promise<HarnessProjectRow>;
  readonly unlinkProject: (
    invoyerProjectId: number,
  ) => Promise<{ readonly stoppedSessions: number }>;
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
  readonly approveDraft: (id: string, text: string) => Promise<TicketWriteResult>;
  readonly discardDraft: (id: string) => Promise<void>;

  readonly runCommands: () => Promise<{
    readonly commands: ReadonlyArray<HarnessRunCommand>;
    readonly environment: HarnessRunEnvironment;
  }>;

  readonly search: (query: string) => Promise<ReadonlyArray<HarnessSearchHit>>;

  readonly archived: () => Promise<ReadonlyArray<HarnessArchivedThread>>;
  readonly unarchive: (threadIds: ReadonlyArray<string>) => Promise<void>;
}

const HarnessSourceContext = createContext<HarnessSource>(mockHarnessSource);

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

/** Reads once per `key` and again on `reload`; a stale answer never replaces a newer one. */
export function useHarnessRead<T>(
  key: string,
  read: (source: HarnessSource) => Promise<T>,
): readonly [Loaded<T>, () => void] {
  const source = useHarnessSource();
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
    readSource(source).then(
      (data) => current && setState({ key, round, loaded: { status: "ready", data } }),
      (error: unknown) =>
        current &&
        setState({
          key,
          round,
          loaded: {
            status: "failed",
            error: error instanceof Error ? error : new Error(String(error)),
          },
        }),
    );
    return () => {
      current = false;
    };
  }, [readSource, source, key, round]);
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
