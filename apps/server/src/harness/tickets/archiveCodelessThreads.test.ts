import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type ThreadIssueKey } from "@t3tools/contracts/issue";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { archiveCodelessThreads } from "./archiveCodelessThreads.ts";
import * as SessionRule from "./sessionRule.ts";

interface FakeThread {
  readonly id: ThreadId;
  readonly parentThreadId: ThreadId | null;
  readonly issues: ReadonlyArray<ThreadIssueKey>;
  archived: boolean;
  deleted: boolean;
}

const invoyer = (key: string): ThreadIssueKey =>
  ({
    tracker: IssueTrackerKind.make("invoyer"),
    host: "invoyer.cloud",
    scope: "today",
    key,
  }) as ThreadIssueKey;
const linear = { ...invoyer("ENG-7"), tracker: IssueTrackerKind.make("linear") } as ThreadIssueKey;

const fakeThreads = () => {
  const thread = (
    id: string,
    issues: ReadonlyArray<ThreadIssueKey>,
    parent: string | null = null,
  ) => ({
    id: ThreadId.make(id),
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    issues,
    archived: false,
    deleted: false,
  });
  const threads: Array<FakeThread> = [
    thread("coded", [invoyer("JKLM-595")]),
    thread("free", []),
    thread("linear-only", [linear]),
    thread("child", [], "coded"),
  ];
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const service = {
    listActiveShellIndex: () =>
      Effect.succeed(
        threads
          .filter((entry) => !entry.archived && !entry.deleted)
          .map((entry) => ({ id: entry.id, lineage: { parentThreadId: entry.parentThreadId } })),
      ),
    getThreadShell: (id: ThreadId) =>
      Effect.sync(() => {
        const entry = threads.find((candidate) => candidate.id === id)!;
        return {
          id,
          issues: entry.issues,
          archivedAt: entry.archived ? "2026-12-19T00:00:00Z" : null,
        };
      }),
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        dispatched.push(command);
        if (command.type === "thread.archive") {
          threads.find((candidate) => candidate.id === command.threadId)!.archived = true;
        }
        return {};
      }),
  };
  return {
    threads,
    dispatched,
    layer: Layer.succeed(
      ThreadManagementService,
      service as unknown as ThreadManagementService["Service"],
    ),
  };
};

it.effect("archives only root sessions without a task code, and a second run does nothing", () =>
  Effect.gen(function* () {
    const fake = fakeThreads();
    const run = archiveCodelessThreads().pipe(
      Effect.provide(Layer.merge(fake.layer, SessionRule.layer)),
    );

    assert.strictEqual(yield* run, 2);
    assert.deepStrictEqual(
      fake.threads.filter((entry) => entry.archived).map((entry) => entry.id),
      ["free", "linear-only"],
    );
    assert.isTrue(fake.dispatched.every((command) => command.type === "thread.archive"));
    assert.isTrue(fake.threads.every((entry) => !entry.deleted));

    assert.strictEqual(yield* run, 0);
    assert.lengthOf(fake.dispatched, 2);
  }),
);

it.effect("does nothing on a server without the Resolver rule", () =>
  Effect.gen(function* () {
    const fake = fakeThreads();
    assert.strictEqual(yield* archiveCodelessThreads().pipe(Effect.provide(fake.layer)), 0);
    assert.lengthOf(fake.dispatched, 0);
  }),
);
