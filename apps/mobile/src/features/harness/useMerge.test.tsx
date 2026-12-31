import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TicketError,
  type TicketMergeResult,
  type TicketPullRequestHead,
} from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useMerge } from "./useMerge";

const pullRequest = {
  environmentId: EnvironmentId.make("env-b"),
  code: "ABC-160",
  threadId: ThreadId.make("thread-1"),
  number: 48,
};
const { environmentId, ...shown } = pullRequest;
const COMMIT = "0123456789abcdef";

async function setup(input: { readonly connected?: boolean } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const reads: unknown[] = [];
  const merges: unknown[] = [];
  const readAnswers: ((result: AtomCommandResult<TicketPullRequestHead, unknown>) => void)[] = [];
  const mergeAnswers: ((result: AtomCommandResult<TicketMergeResult, unknown>) => void)[] = [];
  let connected = input.connected ?? true;
  let finished = 0;
  let visits = 0;
  let current: ReturnType<typeof useMerge>;
  function Probe() {
    current = useMerge(pullRequest, {
      connected,
      readHead: (target) => {
        reads.push(target);
        return new Promise((resolve) => readAnswers.push(resolve));
      },
      merge: (target) => {
        merges.push(target);
        return new Promise((resolve) => mergeAnswers.push(resolve));
      },
      recordVisit: () => {
        visits += 1;
      },
      onMerged: () => {
        finished += 1;
      },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const draw = () => act(async () => root.render(<Probe />));
  await draw();
  return {
    reads,
    merges,
    finished: () => finished,
    visits: () => visits,
    state: () => current.state,
    canMerge: () => current.merge !== null,
    canReadAgain: () => current.readAgain !== null,
    /** Taps in one task, before React draws again. */
    tapMerge: (times = 1) => {
      const { merge } = current;
      act(() => {
        for (let count = 0; count < times; count++) merge?.();
      });
    },
    readAgain: (times = 1) => {
      const { readAgain } = current;
      act(() => {
        for (let count = 0; count < times; count++) readAgain?.();
      });
    },
    head: (result: AtomCommandResult<TicketPullRequestHead, unknown>) =>
      act(async () => readAnswers.shift()!(result)),
    merged: (result: AtomCommandResult<TicketMergeResult, unknown>) =>
      act(async () => mergeAnswers.shift()!(result)),
    connect: async (next: boolean) => {
      connected = next;
      await draw();
    },
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}
const headOf = (headSha: string, baseBranch = "main") => ({
  host: "github.com",
  repository: "example/shop",
  baseBranch,
  headSha,
});
const head = (...args: Parameters<typeof headOf>) => AsyncResult.success(headOf(...args));
const lost = AsyncResult.failure<never>(Cause.interrupt());
const done = (told: boolean) => AsyncResult.success({ number: 48, sha: "merge-sha", told });

it("merges the commit it showed, into the branch and the repository it showed", async () => {
  await using sheet = await setup();
  expect(sheet.reads).toEqual([{ environmentId, input: shown }]);
  await sheet.head(head(COMMIT));
  expect(sheet.state()).toEqual({ kind: "ready", head: headOf(COMMIT) });
  sheet.tapMerge(2);
  expect(sheet.merges).toEqual([{ environmentId, input: { ...shown, ...headOf(COMMIT) } }]);
  await sheet.merged(done(true));
  expect(sheet.finished()).toBe(1);
  expect(sheet.visits()).toBe(1);
});

it("keeps Merge off until the commit is read, and without a connection", async () => {
  await using sheet = await setup();
  expect(sheet.canMerge()).toBe(false);
  await sheet.head(head(COMMIT));
  expect(sheet.canMerge()).toBe(true);
  await sheet.connect(false);
  expect(sheet.canMerge()).toBe(false);
});

it("says that it is not known whether it merged when the answer is lost", async () => {
  await using sheet = await setup();
  await sheet.head(head(COMMIT));
  sheet.tapMerge();
  await sheet.merged(lost);
  expect(sheet.state()).toEqual({
    kind: "failed",
    message: "The answer was lost. Look at the pull request before you try again.",
  });
  expect(sheet.canMerge()).toBe(false);
  expect(sheet.merges).toHaveLength(1);
  // Trying again starts with the pull request as it is now, never with a second merge.
  sheet.readAgain();
  expect(sheet.reads).toHaveLength(2);
  await sheet.head(AsyncResult.failure(Cause.fail(new Error("PR #48 is merged, not open."))));
  expect(sheet.state()).toEqual({ kind: "failed", message: "PR #48 is merged, not open." });
  expect(sheet.canMerge()).toBe(false);
  expect(sheet.merges).toHaveLength(1);
});

it("says that checks still run, which is no failure", async () => {
  await using sheet = await setup();
  const detail = "Its checks still run. Merge it once they are green.";
  const error = { operation: "pullRequestHead", reason: "rejected", detail } as const;
  await sheet.head(AsyncResult.failure(Cause.fail(new TicketError({ ...error, checksRun: true }))));
  expect(sheet.state()).toEqual({ kind: "failed", message: detail, waits: true });
  sheet.readAgain();
  await sheet.head(AsyncResult.failure(Cause.fail(new TicketError(error))));
  expect(sheet.state()).toEqual({ kind: "failed", message: detail });
});

it("asks for the new commit after a refusal, and merges only that one", async () => {
  await using sheet = await setup();
  await sheet.head(head(COMMIT));
  sheet.tapMerge();
  await sheet.merged(AsyncResult.failure(Cause.fail(new Error("Pull request 48 changed."))));
  expect(sheet.state()).toEqual({ kind: "failed", message: "Pull request 48 changed." });
  expect(sheet.finished()).toBe(0);
  expect(sheet.visits()).toBe(0);
  sheet.readAgain();
  expect(sheet.canMerge()).toBe(false);
  await sheet.head(head("fedcba9876543210", "staging"));
  sheet.tapMerge();
  expect(sheet.merges.at(-1)).toEqual({
    environmentId,
    input: { ...shown, ...headOf("fedcba9876543210", "staging") },
  });
});

it("stays open when the merge worked but its chat was not told", async () => {
  await using sheet = await setup();
  await sheet.head(head(COMMIT));
  sheet.tapMerge();
  await sheet.merged(done(false));
  expect(sheet.state()).toEqual({ kind: "notTold" });
  expect(sheet.visits()).toBe(1);
  expect(sheet.canMerge()).toBe(false);
  expect(sheet.finished()).toBe(0);
});

it("reads nothing again without a connection", async () => {
  await using sheet = await setup({ connected: false });
  await sheet.head(lost);
  expect(sheet.state().kind).toBe("failed");
  expect(sheet.canReadAgain()).toBe(false);
  await sheet.connect(true);
  expect(sheet.canReadAgain()).toBe(true);
});

it("keeps the commit on screen when a second read answers late", async () => {
  await using sheet = await setup();
  await sheet.head(lost);
  sheet.readAgain(2);
  await sheet.head(head(COMMIT));
  sheet.tapMerge();
  await sheet.head(head("fedcba9876543210"));
  expect(sheet.state()).toEqual({ kind: "merging", head: headOf(COMMIT) });
});
