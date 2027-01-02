import type { HarnessTicketCoordinator } from "@t3tools/contracts/harnessTools";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { CopyGitData } from "../repositories/gitData.ts";
import type { CutReason, CutRun } from "./CutRuns.ts";

// The T3 side of the Harness supervisor: what it asks the engine to do. The coordinator
// implements it with T3's thread, orchestrator and notification services when wiring.

export class HarnessEngineError extends Schema.TaggedError<HarnessEngineError>()(
  "HarnessEngineError",
  { operation: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Resolver engine ${this.operation} failed: ${this.detail}.`;
  }
}

/** The Waiting-on-you item a session's PushNotification raises; the owner's next turn there ends it. */
export const pushNoticeTopic = (threadId: string) => `push:${threadId}`;

/** Where an injected message came from; the gate tags it so it is never taken as the owner's. */
export type InjectedKind =
  | "handoffRequest"
  | "scheduled"
  | "nightQueue"
  | "ownerMerged"
  | "liveStep";

/** A live step handed over from another computer. */
export interface LiveStepChat {
  readonly threadId: string;
  /** The ticket it runs under. Its chat is not the ticket's own: `isLiveStepChat`. */
  readonly ticket: string;
  readonly folder: string;
  readonly title: string;
  readonly prompt: string;
  /** It works in a folder of its own that holds this commit; null: in the project's folder. */
  readonly commit: string | null;
}

export interface QueuedUnit {
  readonly id: string;
  readonly ticket: string;
  readonly folder: string;
  readonly title: string;
  readonly coordinatorThreadId: string;
  readonly brief: string;
}

export interface WaitingItem {
  /** One open item per topic: a new one with the same topic replaces it. */
  readonly topic: string;
  readonly title: string;
  readonly body: string;
  readonly threadId: string | null;
  /** Puts the chat's name behind the title: its caller knows only the thread's id. */
  readonly nameChat?: boolean;
}

/** A folder with a ticket's copies, in a project with several repositories. */
export interface TicketFolder {
  /** The project's folder: a repository's main folder is `<projectFolder>/<name>`. */
  readonly projectFolder: string;
  /** Every repository of the project, by name. */
  readonly repositories: ReadonlyArray<string>;
  /** The copies made for this sub-session alone, at `./<name>`; none in its coordinator's folder. */
  readonly ownCopies: ReadonlyArray<string>;
  /** Of each copy in the folder: what git writes for it lies in its main repository. */
  readonly gitData: ReadonlyArray<CopyGitData>;
}

/**
 * Whether a cut run may go on: not yet while its turn is still ending (`ending`) or its thread
 * waits on the owner (`held`), and never once the thread was stopped, closed or moved on without
 * it (`over`).
 */
export type CutStanding = "ready" | "ending" | "held" | "over";

type Run<A = void> = Effect.Effect<A, HarnessEngineError>;

/** The app's own words in a chat, told apart from the owner's and an agent's. */
export const noteText = (text: string) => `[Resolver: app note] ${text}`;
export const isNote = (text: string) => text.startsWith(noteText(""));

export class HarnessEngine extends Context.Service<
  HarnessEngine,
  {
    /** False for a note whose `once` was said before, in this process or an earlier one. */
    readonly sendMessage: (input: {
      readonly threadId: string;
      readonly text: string;
      readonly kind: InjectedKind;
      readonly once?: string;
    }) => Run<boolean>;
    /**
     * Puts `text` in place of the note that `begins` like this, while the chat has yet to read it;
     * false when it has.
     */
    readonly replaceNote: (input: {
      readonly threadId: string;
      readonly begins: string;
      readonly text: string;
    }) => Run<boolean>;
    /**
     * Closes the thread's live provider query between turns, so the next one opens under its
     * new account placement; the provider session (and transcript) resumes, as Harness did.
     */
    readonly reopenSession: (threadId: string) => Run;
    /**
     * Ends the thread's Claude process, so its next turn is placed and verified anew. Without
     * `force` it answers false, and ends nothing, while a run is active or starting.
     */
    readonly closeSession: (input: {
      readonly threadId: string;
      readonly force: boolean;
    }) => Run<boolean>;
    /** A fresh thread for the same ticket, folder, pin and parent, first message `prompt`. */
    readonly startRolledThread: (input: {
      readonly fromThreadId: string;
      readonly prompt: string;
    }) => Run<string>;
    readonly stopThread: (threadId: string) => Run;
    /**
     * Why no chat can start on this computer, as the owner reads it; null when one can. Every start
     * below asks it itself. Asked before a start, nothing else is made for it either.
     */
    readonly whyNoStart: () => Run<string | null>;
    /** Starts a unit that waited in the queue, as `delegate_task` would have. */
    readonly launchUnit: (unit: QueuedUnit) => Run;
    /**
     * A coordinator session for a ticket with the ticket code as its prompt. `unattended` (the
     * night queue) runs it without Chrome until the owner writes in it; the owner's own New
     * session keeps Chrome.
     */
    readonly startTicketSession: (input: {
      readonly code: string;
      readonly title: string;
      readonly folder: string;
      readonly unattended: boolean;
    }) => Run<string>;
    /** The chat of a live step. It runs under its ticket's code and is never the ticket's own chat. */
    readonly startLiveStep: (input: LiveStepChat) => Run;
    /** Each ticket's open coordinator: its newest unarchived root session. */
    readonly ticketCoordinators: () => Run<ReadonlyArray<HarnessTicketCoordinator>>;
    /**
     * The ticket's open coordinator (`reopened`), else a new owner session as
     * `startTicketSession` starts one. Serialised per ticket, so two clicks never start two.
     */
    readonly continueTicketSession: (input: {
      readonly code: string;
      readonly title: string;
      readonly folder: string;
      /** What a new session starts with instead of its code; it goes out as the owner's words. */
      readonly firstMessage?: string;
    }) => Run<{ readonly threadId: string; readonly reopened: boolean }>;
    /** Lists the item under Waiting on you; it never goes into a thread. */
    readonly notifyOwner: (item: WaitingItem) => Run;
    /** The item's wait is over: it leaves Waiting on you. */
    readonly withdrawOwnerNotice: (topic: string) => Run;
    readonly cutStanding: (cut: CutRun) => Run<CutStanding>;
    /** Continues the cut run with one message; asked again for the same run, it sends no second. */
    readonly continueCut: (cut: CutRun, reason: CutReason) => Run;
    /** The thread's last run when it failed, for a wait stored without its run; null otherwise. */
    readonly lastFailedRun: (threadId: string) => Run<string | null>;
    /** The run waits no longer: unless it goes on, its coordinator hears how it ended. */
    readonly releaseCut: (cut: CutRun) => Run;
    /**
     * What a chat in a ticket folder is told about it; null for a chat that works in the project's
     * folder, and in every project without several repositories.
     */
    readonly ticketFolder: (threadId: string) => Run<TicketFolder | null>;
    /**
     * The Invoyer tickets that the owner linked to a chat, to the one it was started from and to its
     * sub-sessions. A title, a brief or a branch says nothing: agents write those.
     */
    readonly linkedTickets: (threadId: string) => Run<ReadonlyArray<string>>;
    /** The `.git` of each repository in the project's folder, for a chat that works right there. */
    readonly mainRepositories: (threadId: string) => Run<ReadonlyArray<string>>;
    /** The local folder linked to an Invoyer project, if any. */
    readonly projectFolder: (invoyerProjectId: number) => Run<string | null>;
  }
>()("t3/harness/units/HarnessEngine") {}
