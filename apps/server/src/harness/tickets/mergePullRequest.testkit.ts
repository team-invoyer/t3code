import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { PullRequestActionInput } from "@t3tools/contracts/pullRequest";
import {
  TICKET_WS_METHODS as M,
  type TicketPullRequestHead,
  TicketRpcs,
} from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { type PullRequestError, PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { LiveSteps } from "../tests/LiveSteps.ts";
import { TestStore } from "../tests/TestStore.ts";
import { HarnessEngine, HarnessEngineError } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { BaseChanges, BaseUnreadError, type SecurityReview } from "./BaseChanges.ts";
import { mergeTicketPullRequest } from "./mergePullRequest.ts";
import { mintOwnerConfirmation } from "./ownerConfirmation.ts";
import { ticketRpcHandlers } from "./rpcHandlers.ts";
import * as HarnessSessionRule from "./sessionRule.ts";
import { type TicketReading, TicketService } from "./TicketService.ts";

const shell = (pullRequests: ReadonlyArray<unknown>) => ({
  id: "thread-coord",
  projectId: "project-1",
  archivedAt: null,
  lineage: { rootThreadId: "thread-coord", parentThreadId: null, relationshipToParent: null },
  issues: [
    {
      tracker: IssueTrackerKind.make("invoyer"),
      host: "invoyer.cloud",
      scope: "today",
      key: "JKLM-595",
    },
  ],
  pullRequests,
});
export const link = {
  host: "github.com",
  repository: "team/app",
  number: 42,
  source: "agent",
  snapshot: null as object | null,
};

/** What the dialog shows of it. */
export const SHOWN: TicketPullRequestHead = {
  host: link.host,
  repository: link.repository,
  baseBranch: "main",
  headSha: "abc123",
};

export const TREE = "aaaaaaaaaaaa1111111111111111111111111111";
/** What a security review was compared with. */
export const BASE = "eeeeeeeeeeee3333333333333333333333333333";
/** The commit a merge makes. */
export const MERGED = "def4560000000000000000000000000000000000";

/** The owner's merge over stand-ins for the host, the ticket, the chats and git. */
export const mergeSetup = (input: {
  readonly stage: number;
  readonly state?: "open" | "merged" | "closed";
  readonly links?: ReadonlyArray<unknown>;
  readonly owner?: boolean;
  /** What GitHub does with a merge, after `merged` when it goes through. */
  readonly github?: (merged: Effect.Effect<void>, number: number) => Effect.Effect<void, Error>;
  /** The chat refuses this many notes. */
  readonly deaf?: number;
  /** In place of the stand-in below. */
  readonly pullRequests?: PullRequestService["Service"];
}) => {
  const recorded = recordingEngine();
  const actions: Array<PullRequestActionInput> = [];
  const synced: Array<unknown> = [];
  /** What went to the chat as an answer, and how many merges came before it. */
  const answered: Array<{ readonly command: unknown; readonly merges: number }> = [];
  const shippedChanges = Effect.runSync(Queue.unbounded<void>());
  const live = {
    state: input.state ?? "open",
    /** The chat refuses this many notes. */
    deaf: input.deaf ?? 0,
    headSha: "abc123",
    links: input.links ?? [link],
    /** What the other chats have. */
    elsewhere: [] as ReadonlyArray<unknown>,
    baseBranch: "main",
    /** What the commit holds. */
    tree: TREE,
    checks: [] as ReadonlyArray<{ readonly status: string }>,
    /** The files main changed as well; null when that can't be read. */
    onBoth: [] as ReadonlyArray<string> | null,
    /** What is risky about the files the pull request changes. */
    risks: [] as ReadonlyArray<string>,
    /** What the owner's gate keeps of its security review; null without one for this content. */
    review: { state: "clear", run: "0a1b2c3d", base: BASE, aside: [] } as SecurityReview | null,
    /** The base's commit that is there now, or an earlier one that the review still holds for. */
    sameSince: BASE,
    /** The tests of the new kind that are on this computer. */
    tests: [] as ReadonlyArray<{ readonly ticket: string; readonly record: null }>,
    /** The comparison never ends. */
    comparesForever: false,
    stack: null as object | null,
    chat: {} as object | null,
    /** The server can't read its own chat this many times. */
    chatUnread: 0,
    /** This many answers do not reach the chat. */
    unheard: 0,
    /** What else happens with an answer, once the chat has it. */
    onAnswer: () => Effect.void as Effect.Effect<void>,
    /** The server reads its own chat. */
    chats: Effect.void as Effect.Effect<void>,
    /** Where Invoyer has the ticket when it was live before. */
    shipped: null as TicketReading | null,
    reads: Effect.void as Effect.Effect<void, PullRequestError>,
    /** The host has the merge, and has not answered yet. */
    merging: Effect.void as Effect.Effect<void>,
  };
  const compared: Array<unknown> = [];
  const reviewed: Array<unknown> = [];
  const services = Layer.mergeAll(
    // The rule that keeps agents from merging holds here too: the owner's click passes it.
    HarnessSessionRule.layer,
    Layer.succeed(HarnessEngine, {
      ...recorded.engine,
      sendMessage: (message) =>
        Effect.suspend(() =>
          live.deaf-- > 0
            ? Effect.fail(new HarnessEngineError({ operation: "send", detail: "busy" }))
            : recorded.engine.sendMessage(message),
        ),
      ticketCoordinators: () =>
        Effect.succeed([{ code: "JKLM-595", threadId: "thread-newer", state: "idle" }]),
    }),
    Layer.succeed(TicketService, {
      get: (code: string) =>
        Effect.sync(() => ({ code, stage: live.shipped?.stage ?? input.stage })),
      shipped: () => Effect.sync(() => live.shipped),
      shippedChanges: Stream.fromEffectRepeat(Queue.take(shippedChanges)),
    } as never),
    Layer.succeed(PullRequestSyncReactor, {
      requestSync: (key: unknown) => Effect.sync(() => void synced.push(key)),
    } as never),
    Layer.succeed(ThreadManagementService, {
      getThreadShell: () =>
        Effect.suspend(() => live.chats).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              live.chatUnread-- > 0
                ? Effect.fail(new HarnessEngineError({ operation: "read", detail: "locked" }))
                : Effect.succeed(live.chat && { ...shell(live.links), ...live.chat }),
            ),
          ),
        ),
      getShellSnapshot: () =>
        Effect.sync(() => ({ threads: [shell(live.links), shell(live.elsewhere)] })),
      dispatch: (command: unknown) =>
        Effect.suspend(() => {
          if (live.unheard > 0) {
            live.unheard -= 1;
            return Effect.fail(new HarnessEngineError({ operation: "answer", detail: "busy" }));
          }
          answered.push({ command, merges: actions.length });
          return live.onAnswer();
        }),
    } as never),
    Layer.succeed(
      PullRequestService,
      input.pullRequests ??
        ({
          invalidate: () => Effect.void,
          stack: () => Effect.sync(() => live.stack),
          mergeLandsStack: () => Effect.succeed(false),
          detail: () =>
            Effect.suspend(() => live.reads).pipe(
              Effect.map(() => ({
                state: live.state,
                headSha: live.headSha,
                baseBranch: live.baseBranch,
                mergeCommitSha: MERGED,
                checks: live.checks,
                workspaceRoot: "/repo",
              })),
              Effect.tap(Effect.yieldNow),
            ),
          runAction: (action: PullRequestActionInput) =>
            Effect.suspend(() => {
              actions.push(action);
              const merged = Effect.sync(() => void (live.state = "merged"));
              return Effect.andThen(live.merging, input.github?.(merged, action.number) ?? merged);
            }),
        } as never),
    ),
    Layer.succeed(BaseChanges, {
      compare: (asked) =>
        Effect.suspend(() => {
          compared.push(asked);
          if (live.comparesForever) return Effect.never;
          return live.onBoth === null
            ? Effect.fail(new BaseUnreadError({ detail: "no route to host" }))
            : Effect.succeed({
                tree: live.tree,
                onBoth: live.onBoth,
                risks: live.risks,
                isSameSince: (seen) => Effect.sync(() => seen === live.sameSince),
              });
        }),
      review: (asked) =>
        Effect.sync(() => {
          reviewed.push(asked);
          return live.review;
        }),
    }),
  );
  const session = {
    sessionId: "client",
    scopes: input.owner === false ? [AuthOrchestrationReadScope] : [AuthAccessWriteScope],
  };
  const servicesOfButton = Layer.mergeAll(
    services,
    Layer.succeed(TestStore, { refresh: Effect.sync(() => live.tests) } as never),
    Layer.succeed(LiveSteps, { all: Effect.succeed([]) } as never),
    Layer.succeed(HarnessGate, {} as never),
    // Nobody was asked anything.
    Layer.succeed(
      SqlClient.SqlClient,
      Object.assign(() => Effect.succeed([]), { or: () => "" }) as never,
    ),
  );
  const handlers = ticketRpcHandlers(session).pipe(Layer.provide(servicesOfButton));
  const chat = { code: "JKLM-595", threadId: "thread-coord" };
  const client = RpcTest.makeClient(TicketRpcs);
  /** The Merge click on what a dialog showed. */
  const mergeShown = (number: number, shown: Partial<TicketPullRequestHead> = {}) =>
    client.pipe(
      Effect.flatMap((rpc) =>
        rpc[M.ticketsMergePullRequest]({ ...chat, number, ...SHOWN, ...shown }),
      ),
      Effect.provide(handlers),
    );
  const head = client.pipe(
    Effect.flatMap((rpc) => rpc[M.ticketsPullRequestHead]({ ...chat, number: 42 })),
    Effect.provide(handlers),
  );
  const mergeAt = (headSha: string) => mergeShown(42, { headSha });
  /** The owner's OK for a tested content, in place of the button. */
  const mergeTested = (tested: { tree?: string; baseBranch?: string; headSha?: string } = {}) =>
    mergeTicketPullRequest(mintOwnerConfirmation(session)!, {
      ...chat,
      number: 42,
      headSha: tested.headSha ?? "abc123",
      baseBranch: tested.baseBranch ?? "main",
      in: SHOWN,
      tested: {
        tree: tested.tree ?? TREE,
        secondOk: false,
        commands: false,
        stops: Effect.succeed(null),
        there: null,
      },
    }).pipe(Effect.provide(servicesOfButton));
  const merge = mergeShown(42);
  return {
    recorded,
    actions,
    synced,
    live,
    /** Invoyer has another stage now. */
    ships: (shipped: TicketReading | null) =>
      Effect.andThen(
        Effect.sync(() => void (live.shipped = shipped)),
        Queue.offer(shippedChanges, undefined),
      ),
    compared,
    reviewed,
    merge,
    mergeShown,
    mergeAt,
    mergeTested,
    head,
    answered,
    services,
    session,
  };
};
