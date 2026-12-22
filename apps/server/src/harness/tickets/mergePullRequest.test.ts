import { assert, describe, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  IssueTrackerKind,
  ProjectId,
  type PullRequestActionInput,
} from "@t3tools/contracts";
import { TICKET_WS_METHODS as M, TicketRpcs } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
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
}) => {
  const recorded = recordingEngine();
  const actions: Array<PullRequestActionInput> = [];
  const synced: Array<unknown> = [];
  let state = input.state ?? "open";
  const handlers = ticketRpcHandlers({
    sessionId: "client",
    scopes: input.owner === false ? [AuthOrchestrationReadScope] : [AuthAccessWriteScope],
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HarnessEngine, {
          ...recorded.engine,
          ticketCoordinators: () =>
            Effect.succeed([{ code: "INVR-595", threadId: "thread-coord", state: "idle" }]),
        }),
        Layer.succeed(TicketService, {
          get: (code: string) => Effect.succeed({ code, stage: input.stage }),
        } as never),
        Layer.succeed(PullRequestSyncReactor, {
          requestSync: (key: unknown) => Effect.sync(() => void synced.push(key)),
        } as never),
        Layer.succeed(ThreadManagementService, {
          getThreadShell: () => Effect.succeed(shell(input.links ?? [link])),
        } as never),
        Layer.succeed(PullRequestService, {
          summary: () =>
            Effect.sync(() => ({ state, headSha: "abc123" })).pipe(Effect.tap(Effect.yieldNow)),
          runAction: (action: PullRequestActionInput) =>
            Effect.sync(() => {
              actions.push(action);
              state = "merged";
            }),
          detail: () => Effect.succeed({ mergeCommitSha: "def456" }),
        } as never),
      ),
    ),
  );
  const merge = Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(TicketRpcs);
    return yield* client[M.ticketsMergePullRequest]({
      code: "INVR-595",
      threadId: "thread-coord",
    });
  }).pipe(Effect.provide(handlers));
  return { recorded, actions, synced, merge };
};

describe("tickets.mergePullRequest", () => {
  it.effect("merges the open PR once from stage 8 and tells the coordinator it is approved", () => {
    const { recorded, actions, synced, merge } = setup({ stage: 8 });
    return Effect.gen(function* () {
      // Two windows, or a double click.
      const [first, second] = yield* Effect.all([Effect.exit(merge), Effect.exit(merge)], {
        concurrency: 2,
      });
      assert.deepStrictEqual(first, Exit.succeed({ number: 42, sha: "def456" }));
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
});
