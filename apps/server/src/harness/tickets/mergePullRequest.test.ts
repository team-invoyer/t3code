import { assert, describe, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  IssueTrackerKind,
  ProjectId,
  type PullRequestActionInput,
} from "@t3tools/contracts";
import { TICKET_WS_METHODS as M, TicketRpcs } from "@t3tools/contracts/tickets";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as TestClock from "effect/testing/TestClock";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessEngine, HarnessEngineError } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { ticketRpcHandlers } from "./rpcHandlers.ts";
import { TicketService } from "./TicketService.ts";

const shell = (pullRequests: ReadonlyArray<unknown>) => ({
  id: "thread-coord",
  projectId: "project-1",
  archivedAt: null,
  issues: [
    {
      tracker: IssueTrackerKind.make("invoyer"),
      host: "invoyer.cloud",
      scope: "today",
      key: "INVR-595",
    },
  ],
  pullRequests,
});
const link = { host: "github.com", repository: "team/app", number: 42, source: "agent" };

const setup = (input: {
  readonly stage: number;
  readonly state?: "open" | "merged" | "closed";
  readonly links?: ReadonlyArray<unknown>;
  readonly owner?: boolean;
  /** What GitHub does with a merge, after `merged` when it goes through. */
  readonly github?: (merged: Effect.Effect<void>, number: number) => Effect.Effect<void, Error>;
  /** The chat refuses this many notes. */
  readonly deaf?: number;
}) => {
  const recorded = recordingEngine();
  const actions: Array<PullRequestActionInput> = [];
  const synced: Array<unknown> = [];
  const live = {
    state: input.state ?? "open",
    headSha: "abc123",
    links: input.links ?? [link],
    chat: {} as object | null,
    reads: Effect.void as Effect.Effect<void>,
  };
  let deaf = input.deaf ?? 0;
  const handlers = ticketRpcHandlers({
    sessionId: "client",
    scopes: input.owner === false ? [AuthOrchestrationReadScope] : [AuthAccessWriteScope],
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HarnessEngine, {
          ...recorded.engine,
          sendMessage: (message) =>
            Effect.suspend(() =>
              deaf-- > 0
                ? Effect.fail(new HarnessEngineError({ operation: "send", detail: "busy" }))
                : recorded.engine.sendMessage(message),
            ),
          ticketCoordinators: () =>
            Effect.succeed([{ code: "INVR-595", threadId: "thread-newer", state: "idle" }]),
        }),
        Layer.succeed(TicketService, {
          get: (code: string) => Effect.succeed({ code, stage: input.stage }),
        } as never),
        Layer.succeed(PullRequestSyncReactor, {
          requestSync: (key: unknown) => Effect.sync(() => void synced.push(key)),
        } as never),
        Layer.succeed(ThreadManagementService, {
          getThreadShell: () =>
            Effect.sync(() => live.chat && { ...shell(live.links), ...live.chat }),
        } as never),
        Layer.succeed(PullRequestService, {
          summary: () =>
            Effect.suspend(() => live.reads).pipe(
              Effect.map(() => ({ state: live.state, headSha: live.headSha })),
              Effect.tap(Effect.yieldNow),
            ),
          runAction: (action: PullRequestActionInput) =>
            Effect.suspend(() => {
              actions.push(action);
              const merged = Effect.sync(() => void (live.state = "merged"));
              return input.github?.(merged, action.number) ?? merged;
            }),
          detail: () => Effect.succeed({ mergeCommitSha: "def456" }),
        } as never),
      ),
    ),
  );
  const chat = { code: "INVR-595", threadId: "thread-coord" };
  const client = RpcTest.makeClient(TicketRpcs);
  const mergeShown = (number: number) =>
    client.pipe(
      Effect.flatMap((rpc) =>
        rpc[M.ticketsMergePullRequest]({ ...chat, number, headSha: "abc123" }),
      ),
      Effect.provide(handlers),
    );
  const head = client.pipe(
    Effect.flatMap((rpc) => rpc[M.ticketsPullRequestHead]({ ...chat, number: 42 })),
    Effect.provide(handlers),
  );
  return { recorded, actions, synced, live, merge: mergeShown(42), mergeShown, head };
};

describe("tickets.mergePullRequest", () => {
  it.effect("merges the open PR once from stage 8 and tells its chat it is approved", () => {
    const { recorded, actions, synced, merge } = setup({ stage: 8 });
    return Effect.gen(function* () {
      // Two windows, or a double click.
      const [first, second] = yield* Effect.all([Effect.exit(merge), Effect.exit(merge)], {
        concurrency: 2,
      });
      assert.deepStrictEqual(first, Exit.succeed({ number: 42, sha: "def456", told: true }));
      assert.isTrue(Exit.isFailure(second));
      assert.deepStrictEqual(actions, [
        {
          projectId: ProjectId.make("project-1"),
          host: "github.com",
          repository: "team/app",
          number: 42,
          action: "merge",
          mergeMethod: "merge",
          expectedHeadSha: "abc123",
        },
      ]);
      assert.deepStrictEqual(recorded.sent, [
        {
          threadId: "thread-coord",
          text: "The owner merged PR #42 (def456) with the Merge button. That is the owner's approval of this pull request, so don't ask for it again. Walk the ticket through 9 Accepted, 10 Ready for shipping and 11 Shipped as each one applies, and go on with shipping.",
          kind: "ownerMerged",
        },
      ]);
      // The session badge reads the merge now, not at the next sweep.
      assert.deepStrictEqual(synced, [{ host: "github.com", repository: "team/app", number: 42 }]);
    }).pipe(Effect.scoped);
  });

  it.effect.each([
    {
      name: "a client without access:write",
      options: { stage: 9, owner: false },
      reason: "owner-confirmation-required",
    },
    { name: "stage 7", options: { stage: 7 }, reason: "rejected" },
    { name: "stage 11", options: { stage: 11 }, reason: "rejected" },
    { name: "no PR", options: { stage: 10, links: [] }, reason: "not-found" },
    { name: "a merged PR", options: { stage: 10, state: "merged" as const }, reason: "rejected" },
  ])("refuses $name and merges nothing", ({ options, reason }) => {
    const { recorded, actions, synced, merge } = setup(options);
    return Effect.gen(function* () {
      const error = yield* merge.pipe(Effect.flip);
      assert.strictEqual(error.reason, reason);
      assert.deepStrictEqual(actions, []);
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(synced, []);
    }).pipe(Effect.scoped);
  });

  it.effect("merges only the pull request and the commit that the owner was shown", () => {
    const { actions, live, merge, head } = setup({ stage: 9 });
    const changed = "Pull request 42 changed since you opened this. Look at it again.";
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* head, { headSha: "abc123" });
      // The agent pushes while the dialog is open.
      live.headSha = "0ff1ce";
      assert.strictEqual((yield* Effect.flip(merge)).detail, changed);
      // It links another pull request, which stands at the same commit.
      live.headSha = "abc123";
      live.links = [link, { ...link, number: 43 }];
      assert.strictEqual((yield* Effect.flip(merge)).detail, changed);
      assert.strictEqual((yield* Effect.flip(head)).detail, changed);
      assert.deepStrictEqual(actions, []);
    }).pipe(Effect.scoped);
  });

  it.effect("a merge GitHub never answers ends, says what happened and holds up no other", () => {
    let goesThrough = false;
    const { actions, live, recorded, merge } = setup({
      stage: 9,
      github: (merged) => (goesThrough ? merged.pipe(Effect.andThen(Effect.never)) : Effect.never),
    });
    const other = setup({ stage: 9, links: [{ ...link, number: 43 }] });
    return Effect.gen(function* () {
      const hung = yield* Effect.forkChild(Effect.flip(merge), { startImmediately: true });
      assert.include(yield* other.mergeShown(43), { number: 43 });
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual(
        (yield* Fiber.join(hung)).detail,
        "github.com did not answer in time. Pull request 42 is still open.",
      );
      // GitHub merged it and only its answer got lost.
      goesThrough = true;
      const lost = yield* Effect.forkChild(merge, { startImmediately: true });
      yield* TestClock.adjust("2 minutes");
      assert.deepStrictEqual(yield* Fiber.join(lost), { number: 42, sha: "def456", told: true });
      assert.lengthOf(recorded.sent, 1);
      // Not even the pull request can be read afterwards.
      live.state = "open";
      const blind = yield* Effect.forkChild(Effect.flip(merge), { startImmediately: true });
      yield* TestClock.adjust("1 second");
      assert.lengthOf(actions, 3);
      live.reads = Effect.never;
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual(
        (yield* Fiber.join(blind)).detail,
        "github.com did not answer in time. It isn't known whether pull request 42 was merged: look at it on github.com.",
      );
    }).pipe(Effect.scoped);
  });

  it.effect.each([
    { name: "deleted", chat: null },
    { name: "archived", chat: { archivedAt: DateTime.makeUnsafe(0) } },
  ])("tells the ticket's newest coordinator once the chat itself was $name", ({ chat }) => {
    const { live, recorded, merge } = setup({
      stage: 9,
      // It goes while GitHub merges.
      github: (merged) => merged.pipe(Effect.tap(() => Effect.sync(() => (live.chat = chat)))),
    });
    return Effect.gen(function* () {
      assert.include(yield* merge, { told: true });
      assert.deepStrictEqual(
        recorded.sent.map(({ threadId }) => threadId),
        ["thread-newer"],
      );
    }).pipe(Effect.scoped);
  });

  it.effect.each([
    { deaf: 1, told: true, sent: 1 },
    { deaf: 2, told: false, sent: 0 },
  ])("tells the chat again when $deaf notes fail, and the owner when it can't", (input) => {
    const { recorded, merge } = setup({ stage: 9, deaf: input.deaf });
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* merge, { number: 42, sha: "def456", told: input.told });
      assert.lengthOf(recorded.sent, input.sent);
    }).pipe(Effect.scoped);
  });
});
