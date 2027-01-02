import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { driver as gitHubDriver } from "@t3tools/source-control-github/server/driver";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { makePullRequestServiceHarness } from "../../../testkit/PullRequestServiceHarness.ts";
import { mergedNote } from "./mergePullRequest.ts";
import { link, MERGED, mergeSetup as setup, SHOWN, TREE } from "./mergePullRequest.testkit.ts";

/** Resolver's own GitHub code over a GitHub that, like the real one, sends only what a query names. */
const gitHubAt = Effect.fnUntraced(function* (pullRequest: Readonly<Record<string, unknown>>) {
  const at = "2026-12-22T12:00:00Z";
  const live = {
    pullRequest,
    refuses: false,
    merges: [] as Array<unknown>,
    /** The numbers of its stack, bottom first; each but those merged is open. */
    stack: [] as ReadonlyArray<number>,
    landed: [] as ReadonlyArray<number>,
  };
  const node = () => ({
    __typename: "PullRequest",
    id: "PR_42",
    number: 42,
    title: "Greet two",
    url: "https://github.com/team/app/pull/42",
    body: "",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    latestReviews: { nodes: [] },
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
    mergeCommit: null,
    mergedBy: null,
    closedAt: null,
    headRefName: "greet-two",
    baseRefName: "main",
    isCrossRepository: false,
    maintainerCanModify: false,
    headRepositoryOwner: { __typename: "User", login: "team" },
    headRepository: null,
    headRef: null,
    author: null,
    autoMergeRequest: null,
    isMergeQueueEnabled: false,
    isInMergeQueue: false,
    mergeQueueEntry: null,
    viewerCanUpdate: true,
    viewerDidAuthor: true,
    viewerCanUpdateBranch: false,
    reviewRequests: { nodes: [] },
    labels: { nodes: [] },
    commits: { nodes: [] },
    stack: null,
    stackEntry: null,
    baseRef: null,
    mergeQueueRemovals: { nodes: [] },
    headRefOid: "",
    ...live.pullRequest,
  });
  const named = (query: string) =>
    Object.fromEntries(Object.entries(node()).filter(([field]) => query.includes(field)));
  const repository = (query: string) => ({
    mergeCommitAllowed: true,
    squashMergeAllowed: false,
    rebaseMergeAllowed: false,
    autoMergeAllowed: false,
    viewerPermission: "WRITE",
    ref: null,
    defaultBranchRef: null,
    pullRequest: named(query),
  });
  const merge = () => {
    live.pullRequest = {
      ...live.pullRequest,
      state: "MERGED",
      mergedAt: at,
      mergeCommit: { oid: MERGED },
    };
  };
  const answer = (
    path: string,
    body: { query: string; variables: Record<string, unknown>; sha?: string },
  ) => {
    if (path === "/user") return { id: 1, login: "team" };
    if (path.endsWith("/actions/runs")) return { total_count: 0, workflow_runs: [] };
    if (path.endsWith("/stacks")) {
      return live.stack.length === 0
        ? []
        : [
            {
              id: 5639206,
              number: 3,
              url: "https://api.github.com/repos/team/app/stacks/3",
              base: { ref: "main" },
              pull_requests: live.stack.map((number) => ({
                number,
                state: live.landed.includes(number) ? "closed" : "open",
                draft: false,
                merged_at: live.landed.includes(number) ? at : null,
                head: { ref: `branch-${number}`, sha: number === 42 ? node().headRefOid : "beef" },
              })),
            },
          ];
    }
    if (path.endsWith("/merge-async")) {
      live.merges.push({ path, sha: body.sha });
      merge();
      return { status: "merged", details: {} };
    }
    if (!body.query.includes("mergePullRequest(")) {
      return {
        data: { repository: repository(body.query), _0_repository: repository(body.query) },
      };
    }
    live.merges.push(body.variables.input);
    if (live.refuses) return { data: null, errors: [{ message: "Pull Request is not mergeable" }] };
    merge();
    return { data: { mergePullRequest: { pullRequest: named(body.query) } } };
  };
  const { pullRequests } = yield* gitHubDriver.make.pipe(
    Effect.provideService(HostProcess.Environment, { GH_TOKEN: "test" }),
    Effect.provide(
      Layer.mergeAll(
        TestSourceControlHost.layer({
          process: { run: () => Effect.succeed(TestSourceControlHost.processOutput("")) },
        }),
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request, url) =>
            Effect.sync(() => {
              const sent =
                request.body._tag === "Uint8Array"
                  ? JSON.parse(new TextDecoder().decode(request.body.body))
                  : { query: "" };
              return HttpClientResponse.fromWeb(request, Response.json(answer(url.pathname, sent)));
            }),
          ),
        ),
      ),
    ),
  );
  assert.isNotNull(pullRequests);
  const { service } = yield* makePullRequestServiceHarness({
    providers: [pullRequests],
    projects: [
      {
        id: ProjectId.make("project-1"),
        title: "app",
        workspaceRoot: "/repo",
        repositoryIdentity: {
          canonicalKey: "github.com/team/app",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://github.com/team/app.git",
          },
          provider: SourceControlProviderKind.make("github"),
        },
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    ],
  });
  return { live, service };
});

describe("tickets.mergePullRequest", () => {
  it.live("merges a GitHub pull request at the commit GitHub says it stands at now", () =>
    Effect.gen(function* () {
      const { live, service } = yield* gitHubAt({ headRefOid: "227be71cc6" });
      const { head, mergeAt } = setup({ stage: 9, pullRequests: service });
      assert.deepStrictEqual(yield* head, { ...SHOWN, headSha: "227be71cc6" });
      // The agent pushes seconds later, while Resolver still holds the read above.
      live.pullRequest = { headRefOid: "0ff1ce0000" };
      assert.deepStrictEqual(yield* head, { ...SHOWN, headSha: "0ff1ce0000" });
      assert.strictEqual(
        (yield* Effect.flip(mergeAt("227be71cc6"))).detail,
        "Pull request 42 changed since you opened this. Look at it again.",
      );
      assert.deepStrictEqual(live.merges, []);

      // The dialog and the toast show the message.
      live.refuses = true;
      assert.strictEqual(
        (yield* Effect.flip(mergeAt("0ff1ce0000"))).message,
        "GitHub returned an error: Pull Request is not mergeable. Pull request 42 is still open.",
      );
      live.refuses = false;
      assert.deepStrictEqual(yield* mergeAt("0ff1ce0000"), {
        number: 42,
        sha: MERGED,
        told: true,
      });
      const pinned = {
        pullRequestId: "PR_42",
        mergeMethod: "MERGE",
        expectedHeadOid: "0ff1ce0000",
      };
      assert.deepStrictEqual(live.merges, [pinned, pinned]);
    }).pipe(Effect.scoped),
  );

  it.live("merges a chat's own layer of a stack, and never another ticket's below it", () =>
    Effect.gen(function* () {
      const upper = { headRefOid: "227be71cc6", baseRefName: "branch-41" };
      const { live, service } = yield* gitHubAt(upper);
      const neighbour = { ...link, number: 43, source: "stack" };
      const { head, mergeAt } = setup({
        stage: 9,
        pullRequests: service,
        // GitHub stacked another chat's pull request with this one, after it.
        links: [link, neighbour],
      });
      live.stack = [41, 42, 43];
      for (const [landed, message] of [
        [[], "It builds on pull request 41, which must be merged first."],
        [[41], "Its base is a branch that is already merged."],
      ] as const) {
        live.landed = landed;
        assert.strictEqual((yield* Effect.flip(head)).message, message);
        assert.strictEqual((yield* Effect.flip(mergeAt("227be71cc6"))).message, message);
      }
      assert.deepStrictEqual(live.merges, []);

      // GitHub points it at main once 41 is merged.
      live.pullRequest = { ...upper, baseRefName: "main" };
      assert.deepStrictEqual(yield* head, { ...SHOWN, headSha: "227be71cc6" });
      assert.deepStrictEqual(yield* mergeAt("227be71cc6"), {
        number: 42,
        sha: MERGED,
        told: true,
      });
      // GitHub's plain merge refuses a stacked pull request.
      assert.deepStrictEqual(live.merges, [
        { path: "/repos/team/app/pulls/42/merge-async", sha: "227be71cc6" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("merges the open PR once from stage 8 and tells its chat it is approved", () => {
    const { recorded, actions, synced, merge } = setup({ stage: 8 });
    return Effect.gen(function* () {
      // Two windows, or a double click.
      const [first, second] = yield* Effect.all([Effect.exit(merge), Effect.exit(merge)], {
        concurrency: 2,
      });
      assert.deepStrictEqual(first, Exit.succeed({ number: 42, sha: MERGED, told: true }));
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
          text: "The owner merged PR #42 (def4560) with the Merge button. That is the owner's approval of this pull request, so don't ask for it again. Walk the ticket through 9 Accepted, 10 Ready for shipping and 11 Shipped as each one applies, and go on with shipping. The merge can put it live: register it as deployed now, with the note “PR #42”, then check the live version.",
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

  it("a ticket is shipped once the last of its commands ran, not with its merge", () => {
    const noteFor = (commands: boolean) =>
      mergedNote({ number: 42, sha: "def4560", tested: { commands, there: null } });
    assert.include(noteFor(false), "10 Ready for shipping and 11 Shipped as each one applies,");
    const waits = noteFor(true);
    assert.include(waits, "through 9 Accepted and 10 Ready for shipping as each one applies,");
    assert.include(waits, "11 Shipped comes only after the last of its commands ran.");
  });

  it.effect("the button merges nothing of a ticket whose test can't be read", () => {
    const { actions, live, merge } = setup({ stage: 9 });
    return Effect.gen(function* () {
      live.tests = [{ ticket: "JKLM-595", record: null }];
      const refused = yield* Effect.flip(merge);
      assert.deepInclude(refused, {
        reason: "rejected",
        detail: "JKLM-595 has a test: it is merged with your answer to its question.",
      });
      assert.deepStrictEqual(actions, []);
    }).pipe(Effect.scoped);
  });

  it.effect(
    "the button merges a ticket without a test only when it is not risky and reviewed",
    () => {
      const { actions, live, merge } = setup({ stage: 9 });
      return Effect.gen(function* () {
        live.tests = [{ ticket: "JKLM-1", record: null }];
        live.risks = ["payments (src/refund.ts)"];
        assert.deepInclude(yield* Effect.flip(merge), {
          reason: "rejected",
          ends: "other",
          detail:
            "It is risky and has no test: payments (src/refund.ts). Have its chat test it first.",
        });
        live.risks = [];
        const clear = live.review!;
        for (const review of [
          null,
          { ...clear, state: "notRun" as const },
          { ...clear, state: "open" as const },
          { ...clear, base: "0".repeat(40) },
        ]) {
          live.review = review;
          assert.deepInclude(yield* Effect.flip(merge), {
            ends: "security",
            detail: "It has no clear security review. Have its chat run one first.",
          });
        }
        assert.deepStrictEqual(actions, []);
        live.review = clear;
        assert.include(yield* merge, { number: 42 });
        assert.lengthOf(actions, 1);
      }).pipe(Effect.scoped);
    },
  );

  it.effect("has the chat take main in when main changed the same files", () => {
    const { live, merge, recorded } = setup({ stage: 9 });
    return Effect.gen(function* () {
      live.onBoth = ["menu.ts"];
      yield* Effect.flip(merge);
      assert.deepStrictEqual(
        recorded.sent.map(({ text }) => text),
        [
          "main changed the same files since the test, so nothing was merged. Take main in, test it again and ask again.",
        ],
      );
    }).pipe(Effect.scoped);
  });

  it.effect("merges only the pull request and the commit that the owner was shown", () => {
    const { actions, live, merge, head } = setup({ stage: 9 });
    const changed = "Pull request 42 changed since you opened this. Look at it again.";
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* head, SHOWN);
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

  it.effect("refuses when main changed the same files, as the host has it at that moment", () => {
    const { actions, compared, live, merge } = setup({ stage: 9 });
    return Effect.gen(function* () {
      live.onBoth = ["menu.ts"];
      const refused = yield* Effect.flip(merge);
      assert.strictEqual(refused.reason, "base-changed");
      assert.strictEqual(refused.detail, "main changed the same files. It is tested again first.");
      live.onBoth = null;
      const unread = yield* Effect.flip(merge);
      assert.strictEqual(unread.reason, "unreachable");
      assert.strictEqual(
        unread.detail,
        "What changed on main could not be read. Nothing was merged.",
      );
      live.onBoth = [];
      live.comparesForever = true;
      const late = yield* Effect.forkChild(Effect.flip(merge), { startImmediately: true });
      yield* TestClock.adjust("2 minutes");
      assert.deepInclude(yield* Fiber.join(late), {
        reason: "unreachable",
        detail: "github.com did not say in time what changed on main. Nothing was merged.",
      });
      live.comparesForever = false;
      assert.deepStrictEqual(actions, []);
      assert.include(yield* merge, { number: 42 });
      assert.lengthOf(compared, 4, "read again for each merge");
      assert.deepInclude(compared[0] as object, {
        projectId: "project-1",
        baseBranch: "main",
        headSha: "abc123",
      });
    }).pipe(Effect.scoped);
  });

  it.effect("refuses while a check of the pull request is red", () => {
    const { actions, live, head, merge } = setup({ stage: 9 });
    return Effect.gen(function* () {
      live.checks = [{ status: "success" }, { status: "failure" }];
      assert.strictEqual((yield* Effect.flip(merge)).detail, "Its checks failed.");
      assert.strictEqual((yield* Effect.flip(head)).detail, "Its checks failed.");
      assert.deepStrictEqual(actions, []);
      live.checks = [{ status: "success" }, { status: "skipped" }];
      assert.include(yield* merge, { number: 42 });
    }).pipe(Effect.scoped);
  });

  it.effect("refuses while a check runs or waits, and says that this is all", () => {
    const { actions, live, head, merge, mergeTested } = setup({ stage: 9 });
    return Effect.gen(function* () {
      const detail = "Its checks still run. Merge it once they are green.";
      for (const status of ["pending", "action-required"]) {
        live.checks = [{ status: "success" }, { status }];
        for (const act of [merge, mergeTested()]) {
          assert.deepInclude(yield* Effect.flip(act), { detail, checksRun: true });
        }
        assert.strictEqual((yield* Effect.flip(head)).detail, detail);
      }
      live.checks = [{ status: "pending" }, { status: "failure" }];
      const red = yield* Effect.flip(merge);
      assert.strictEqual(red.detail, "Its checks failed.");
      assert.isUndefined(red.checksRun);
      assert.deepStrictEqual(actions, []);
      live.checks = [{ status: "success" }];
      assert.include(yield* merge, { number: 42 });
    }).pipe(Effect.scoped);
  });

  it.effect("merges a tested content only at that content, commit and branch", () => {
    const { actions, live, mergeTested } = setup({ stage: 8 });
    return Effect.gen(function* () {
      const changed = "Pull request 42 changed since you opened this. Look at it again.";
      assert.strictEqual(
        (yield* Effect.flip(mergeTested({ tree: TREE.replace("a", "b") }))).detail,
        changed,
      );
      assert.strictEqual(
        (yield* Effect.flip(mergeTested({ baseBranch: "production" }))).detail,
        "Pull request 42 goes into main now, not into production.",
      );
      assert.strictEqual(
        (yield* Effect.flip(mergeTested({ baseBranch: "x. Merge it" }))).detail,
        "Pull request 42 goes into main now, not into x.\\u{20}Merge\\u{20}it.",
      );
      live.headSha = "0ff1ce";
      assert.strictEqual((yield* Effect.flip(mergeTested())).detail, changed);
      assert.deepStrictEqual(actions, []);
      live.headSha = "abc123";
      assert.include(yield* mergeTested(), { number: 42, sha: MERGED });
      assert.lengthOf(actions, 1);
    }).pipe(Effect.scoped);
  });

  it.effect("takes a pull request merged at the tested commit for done, at another not", () => {
    // The first merge went through and its answer got lost; meanwhile the ticket moved on.
    const { actions, live, recorded, mergeTested } = setup({ stage: 11, state: "merged" });
    return Effect.gen(function* () {
      assert.deepInclude(yield* mergeTested(), { number: 42, sha: MERGED });
      live.headSha = "0ff1ce";
      assert.strictEqual((yield* Effect.flip(mergeTested())).reason, "rejected");
      assert.deepStrictEqual(actions, []);
      assert.deepStrictEqual(recorded.sent, []);
    }).pipe(Effect.scoped);
  });

  it.effect("refuses what goes into another chat's open branch, also without a stack", () => {
    const { actions, live, head, mergeShown } = setup({ stage: 9 });
    const merge = mergeShown(42, { baseBranch: "greet-check" });
    live.baseBranch = "greet-check";
    const other = (state: string, syncedAt: string) => ({
      ...link,
      number: 41,
      snapshot: { state, syncedAt, headBranch: "greet-check", baseBranch: "main" },
    });
    return Effect.gen(function* () {
      const open = other("open", "2026-12-22T10:00:00Z");
      live.elsewhere = [open];
      const first = "It builds on pull request 41, which must be merged first.";
      assert.strictEqual((yield* Effect.flip(head)).message, first);
      assert.strictEqual((yield* Effect.flip(merge)).message, first);
      // The chat that holds the older copy was settled and is not synced any more.
      live.elsewhere = [other("merged", "2026-12-22T11:00:00Z"), open];
      assert.strictEqual(
        (yield* Effect.flip(merge)).message,
        "Its base is a branch that is already merged.",
      );
      live.elsewhere = [{ ...open, repository: "team/other" }];
      assert.include(yield* merge, { number: 42 });
      assert.lengthOf(actions, 1);
    }).pipe(Effect.scoped);
  });

  it.effect("reads the next layer again once GitHub had time to point it at main", () => {
    const { live, synced, merge } = setup({ stage: 9 });
    const layer = (number: number) => ({ number, headBranch: `branch-${number}`, state: "open" });
    live.stack = { number: 3, layers: [layer(42), layer(43)] };
    return Effect.gen(function* () {
      yield* merge;
      const key = { host: "github.com", repository: "team/app" };
      assert.deepStrictEqual(synced, [{ ...key, number: 42 }]);
      yield* TestClock.adjust("15 seconds");
      assert.deepStrictEqual(synced, [
        { ...key, number: 42 },
        { ...key, number: 43 },
      ]);
    }).pipe(Effect.scoped);
  });

  it.effect("merges only into the branch and in the repository that the owner was shown", () => {
    const { actions, live, merge, mergeShown, head } = setup({ stage: 9 });
    const detailOf = (click: typeof merge) =>
      Effect.map(Effect.flip(click), ({ detail, ends }) => [detail, ends]);
    const otherBranch = "The pull request goes to another branch now. Look again.";
    const otherRepository = "The pull request is in another repository now. Look again.";
    return Effect.gen(function* () {
      // The agent points it at another branch, at the same commit.
      live.baseBranch = "production";
      assert.deepStrictEqual(yield* detailOf(merge), [otherBranch, undefined]);
      assert.deepStrictEqual(yield* head, { ...SHOWN, baseBranch: "production" });
      live.baseBranch = "main";
      // It links the pull request of the same number somewhere else.
      for (const other of [{ repository: "team/fork" }, { host: "git.example.com" }]) {
        live.links = [{ ...link, ...other }];
        assert.deepStrictEqual(yield* detailOf(merge), [otherRepository, undefined]);
      }
      assert.deepStrictEqual(actions, []);
      assert.include(yield* mergeShown(42, { host: "git.example.com" }), { number: 42 });
    }).pipe(Effect.scoped);
  });

  it.effect("tells a host that can't be asked from one that said no", () => {
    const { actions, live, merge } = setup({ stage: 9 });
    const says = (over: Partial<ConstructorParameters<typeof PullRequestOperationError>[0]>) => {
      const error = new PullRequestOperationError({ operation: "detail", detail: "No.", ...over });
      live.reads = Effect.fail(error);
      return Effect.map(Effect.flip(merge), ({ reason, detail }) => [reason, detail]);
    };
    const because = (reason: PullRequestProviderError["reason"]) =>
      new PullRequestProviderError({
        provider: SourceControlProviderKind.make("github"),
        operation: "detail",
        reason,
        detail: "No.",
      });
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* says({ detail: "error connecting to github.com" }), [
        "unreachable",
        "error connecting to github.com.",
      ]);
      for (const reason of ["failed", "rate-limited"] as const) {
        assert.strictEqual((yield* says({ cause: because(reason) }))[0], "unreachable", reason);
      }
      assert.strictEqual((yield* says({ reason: "not-found" }))[0], "rejected");
      assert.strictEqual((yield* says({ cause: because("forbidden") }))[0], "rejected");
      live.reads = Effect.fail(new PullRequestUnavailableError({ reason: "cli-unauthenticated" }));
      assert.strictEqual((yield* Effect.flip(merge)).reason, "rejected");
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
      assert.deepInclude(yield* Fiber.join(hung), {
        reason: "unreachable",
        detail: "github.com did not answer in time. Pull request 42 is still open.",
      });
      // GitHub merged it and only its answer got lost.
      goesThrough = true;
      const lost = yield* Effect.forkChild(merge, { startImmediately: true });
      yield* TestClock.adjust("2 minutes");
      assert.deepStrictEqual(yield* Fiber.join(lost), { number: 42, sha: MERGED, told: true });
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
      assert.deepStrictEqual(yield* merge, { number: 42, sha: MERGED, told: input.told });
      assert.lengthOf(recorded.sent, input.sent);
    }).pipe(Effect.scoped);
  });
});
