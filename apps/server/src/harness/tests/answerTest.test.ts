import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TEST_ANSWERS as A,
  HARNESS_TESTS_WS_METHODS as M,
  type HarnessTestChanges,
  HarnessTestsRpcs,
} from "@t3tools/contracts/harnessTests";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { ServerConfig } from "../../config.ts";
import { question, seedQuestion, seedThread } from "../questions/askedQuestions.testkit.ts";
import { BASE, link, MERGED } from "../tickets/mergePullRequest.testkit.ts";
import {
  ALL,
  answeredWith,
  ask,
  CHAT,
  environment,
  GO_LIVE,
  LIVE,
  reasonOf,
  setup,
  TEST_OK,
  TICKET,
  timePasses,
  tryBegins,
  WHEN_ON,
} from "./liveStep.testkit.ts";
import { checksFailed, notLiveIn, notLiveNote } from "./notLive.ts";
import {
  CLEAR,
  COMMIT,
  RUN,
  testRecord,
  testsFolder,
  TREE,
  writeRecord,
} from "./testRecord.testkit.ts";

/** The gate's mark of a clear review of this content. */
const MARK = { state: "clear", run: RUN, base: BASE, aside: [] } as const;

/** Every answer that puts a test live now or later, and the rest: a new one has to be told apart. */
const PUTS_LIVE = [A.putLive, A.urgent, WHEN_ON, A.goLive];
const PUTS_NOTHING_LIVE = [A.works, A.notLiveYet, A.notRight, A.notYet];

type Answered = Effect.Success<ReturnType<typeof setup>>["answered"];
const saidIn = ({ command }: Answered[number]) =>
  (command as { readonly answers: { readonly ok: string } }).answers.ok;
/** What the chat got was no answer of the owner's. */
const onlyNotes = (answered: Answered) => {
  for (const one of answered) assert.isNotNull(notLiveIn(saidIn(one)), saidIn(one));
};

describe("harnessTests.answer", () => {
  it.effect("puts the tested commit live, and closes the question only after that", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup();
      const asked = yield* ask(1, TEST_OK, ALL);
      assert.deepStrictEqual(yield* answer(asked, A.putLive), {
        merged: { number: 42, sha: MERGED },
      });
      assert.strictEqual(actions[0]?.expectedHeadSha, COMMIT);
      assert.lengthOf(answered, 1);
      assert.strictEqual(answered[0]!.merges, 1);
      assert.deepInclude(answered[0]!.command as object, {
        type: "runtime-request.respond",
        threadId: CHAT,
        requestId: asked,
        answers: { ok: "Works, put it live" },
        createdBy: "user",
        creationSource: "web",
      });
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("gives every other answer to the chat and merges nothing", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup({ live: LIVE });
      const asked = yield* ask(1, TEST_OK, ALL);
      for (const label of [A.works, A.notLiveYet, WHEN_ON]) {
        assert.deepStrictEqual(yield* answer(asked, label), { merged: null });
      }
      yield* answer(asked, A.notRight, "  The menu is too wide.\nOn the phone too. ");
      const later = yield* ask(2, GO_LIVE, [A.goLive, A.notYet]);
      yield* answer(later, A.notYet);
      assert.deepStrictEqual(
        answered.map(({ command }) => (command as { answers: unknown }).answers),
        [
          { ok: "Works" },
          { ok: "Works, not live yet" },
          { ok: "Works, live when Mac B is on" },
          { ok: "Not right: The menu is too wide.\nOn the phone too." },
          { ok: "Not yet" },
        ],
      );
      assert.deepStrictEqual(actions, []);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("merges a risky test only with the second OK", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, write } = yield* setup({ record: { risky: true } });
      const first = yield* ask(1, TEST_OK, ALL);
      for (const label of [A.putLive]) {
        assert.strictEqual(yield* reasonOf(answer(first, label)), "needs-go-live", label);
      }
      // A record that does not say whether it is risky is.
      yield* write({ risky: undefined });
      assert.strictEqual(yield* reasonOf(answer(first, A.putLive)), "needs-go-live");
      assert.lengthOf(answered, 0);
      yield* answer(first, A.works);
      assert.deepStrictEqual(actions, []);
      yield* ask(2, TEST_OK, ALL, answeredWith(A.works));
      const second = yield* ask(3, GO_LIVE, [A.goLive, A.notYet]);
      assert.isNotNull((yield* answer(second, A.goLive)).merged);
      assert.lengthOf(actions, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("asks for the second OK when the files say risky and the record does not", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, live } = yield* setup();
      live.risks = ["payments (src/refund.ts)"];
      const first = yield* ask(1, TEST_OK, ALL);
      assert.deepInclude(yield* Effect.flip(answer(first, A.putLive)), {
        reason: "needs-go-live",
        detail:
          "It is risky, so it takes a second OK: payments (src/refund.ts). Answer “Works, not live yet” and tell the chat to ask for it.",
      });
      assert.deepStrictEqual([actions, answered], [[], []]);
      yield* answer(first, A.notLiveYet);
      yield* ask(2, TEST_OK, ALL, answeredWith(A.notLiveYet));
      const second = yield* ask(3, GO_LIVE, [A.goLive, A.notYet]);
      assert.isNotNull((yield* answer(second, A.goLive)).merged);
      assert.lengthOf(actions, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("merges nothing because of what the record says", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup({ record: { state: "accepted" } });
      const asked = yield* ask(9, GO_LIVE, [A.goLive]);
      const refused = () => reasonOf(answer(asked, A.goLive));
      assert.strictEqual(yield* refused(), "needs-test-ok", "nobody asked whether it is right");
      yield* seedThread("other", { ticket: "JKLM-596" });
      yield* ask(1, TEST_OK, ALL, answeredWith(A.works), "other");
      assert.strictEqual(yield* refused(), "needs-test-ok", "accepted for another ticket");
      yield* ask(2, `test-ok ${"c".repeat(12)}`, ALL, answeredWith(A.works));
      assert.strictEqual(yield* refused(), "needs-test-ok", "another content was accepted");
      yield* ask(3, TEST_OK, ALL, answeredWith(A.works));
      yield* ask(4, TEST_OK, ALL, answeredWith("Not right: the menu"));
      assert.strictEqual(yield* refused(), "needs-test-ok", "it was not right in the end");
      yield* ask(5, TEST_OK, ALL, { status: "resolved", decision: "cancel" });
      yield* ask(6, TEST_OK, ALL);
      assert.strictEqual(yield* refused(), "needs-test-ok", "the owner did not answer since");
      assert.deepStrictEqual(actions, []);
      onlyNotes(answered);
      yield* ask(7, TEST_OK, ALL, answeredWith(A.notLiveYet));
      // Asking again takes nothing back; only another answer does.
      yield* ask(8, TEST_OK, ALL, { status: "resolved", decision: "cancel" });
      assert.isNotNull((yield* answer(asked, A.goLive)).merged);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("takes an OK only for the content it was asked for", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, live, write } = yield* setup();
      const asked = yield* ask(1, TEST_OK, ALL);
      // Edited after the question: the record shows another content.
      yield* write({ tree: "c".repeat(40) });
      assert.strictEqual(yield* reasonOf(answer(asked, A.putLive)), "not-this-test");
      // Still the asked content by its own word, but the commit holds something else.
      yield* write();
      live.tree = "c".repeat(40);
      assert.strictEqual(yield* reasonOf(answer(asked, A.putLive)), "merge-refused");
      live.tree = TREE;
      live.headSha = "0ff1ce";
      assert.strictEqual(yield* reasonOf(answer(asked, A.putLive)), "merge-refused");
      const later = yield* ask(2, `go-live origin/main ${"c".repeat(12)}`, [A.goLive]);
      assert.strictEqual(yield* reasonOf(answer(later, A.goLive)), "not-this-test");
      assert.deepStrictEqual(actions, []);
      onlyNotes(answered);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("puts nothing live before the security review is done, by either question", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, shown, write } = yield* setup({ live: LIVE });
      const first = yield* ask(1, TEST_OK, ALL);
      yield* ask(2, TEST_OK, ALL, answeredWith(A.works));
      const second = yield* ask(3, GO_LIVE, [A.goLive]);
      assert.sameMembers([...PUTS_LIVE, ...PUTS_NOTHING_LIVE], [...Object.values(A), WHEN_ON]);
      const about = (label: string) => (label === A.goLive ? second : first);
      const finding = { severity: "high", title: "Any client can read any order" };
      const notFinished = "The security review is not finished.";
      for (const [security, detail] of [
        [undefined, notFinished],
        [null, notFinished],
        [{ ...CLEAR, state: "notRun" }, notFinished],
        [{ ...CLEAR, state: "fine" }, notFinished],
        [{ ...CLEAR, state: "open", open: [finding] }, "A serious finding is open."],
        // Its own words contradict each other: the finding counts.
        [{ ...CLEAR, open: [finding] }, "A serious finding is open."],
      ] as const) {
        yield* write({ security });
        for (const label of PUTS_LIVE) {
          const refused = yield* Effect.flip(answer(about(label), label));
          assert.strictEqual(refused.reason, "needs-security", label);
          assert.include(refused.detail, detail, label);
        }
      }
      yield* write({ security: null, liveJob: { steps: ["deploy"], checks: [], needs: [] } });
      // Its commands take a second question; the first answer already says that it goes live.
      assert.strictEqual(yield* reasonOf(answer(first, WHEN_ON)), "needs-security");
      // It merges nothing yet, but the owner should hear it now and not at the second question.
      assert.strictEqual(yield* reasonOf(answer(first, A.putLive)), "needs-security");
      assert.strictEqual(yield* reasonOf(answer(first, A.works)), "needs-security");
      assert.isUndefined((yield* shown).liveStep, "nothing waits for the other computer");
      assert.deepStrictEqual(actions, []);
      onlyNotes(answered);
      yield* write({ security: null, pullRequest: null });
      assert.strictEqual(
        yield* reasonOf(answer(first, A.putLive)),
        "needs-security",
        "also when the chat would push",
      );
      yield* answer(first, A.works);
      assert.strictEqual(saidIn(answered.at(-1)!), A.works, "that it works puts nothing live");
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("puts nothing live because the record calls its own review clear", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, live, reviewed } = yield* setup({ live: LIVE });
      const first = yield* ask(1, TEST_OK, ALL);
      yield* ask(2, TEST_OK, ALL, answeredWith(A.works));
      const second = yield* ask(3, GO_LIVE, [A.goLive]);
      const [notFinished, open] = [
        "The security review is not finished.",
        "A serious finding is open.",
      ];
      const clear = MARK;
      const refused = Effect.fnUntraced(function* (detail: string, why: string) {
        for (const label of PUTS_LIVE) {
          const error = yield* Effect.flip(answer(label === A.goLive ? second : first, label));
          assert.strictEqual(error.reason, "needs-security", `${why}: ${label}`);
          assert.include(error.detail, detail, `${why}: ${label}`);
        }
      });
      live.review = null;
      yield* refused(notFinished, "the gate has no mark for it");
      live.review = { ...clear, state: "notRun" };
      yield* refused(notFinished, "not run");
      live.review = { ...clear, state: "open" };
      yield* refused(open, "open");
      const finding = "3-0123abcd";
      live.review = { ...clear, aside: ["1-89abcdef", finding] };
      const no = [`Is this a hole? not-a-hole ${RUN} `, ["Not a hole", "Fix it"]] as const;
      yield* ask(4, `${no[0]}1-89abcdef`, no[1], answeredWith("Not a hole"));
      yield* refused(open, "put aside, and the owner was not asked");
      yield* ask(5, `${no[0]}${finding}`, no[1]);
      yield* refused(open, "asked, and not answered yet");
      yield* ask(6, `${no[0]}${finding}`, no[1], answeredWith("Not a hole"));
      yield* ask(7, `${no[0]}${finding}`, no[1], answeredWith("Fix it"));
      yield* refused(open, "the last word counts");
      yield* seedThread("other", { ticket: "JKLM-596" });
      yield* ask(8, `${no[0]}${finding}`, no[1], answeredWith("Not a hole"), "other");
      yield* refused(open, "said about another ticket");
      const two = `${no[0]}${finding} not-a-hole ${RUN} 2-00000000`;
      yield* ask(9, two, no[1], answeredWith("Not a hole"));
      yield* refused(open, "one click about two of them");
      assert.deepStrictEqual(actions, []);
      onlyNotes(answered);
      yield* ask(10, `${no[0]}${finding}`, no[1], answeredWith("Not a hole"));
      assert.isNotNull((yield* answer(first, A.putLive)).merged);
      assert.deepStrictEqual(reviewed.at(-1), {
        projectId: "project-1",
        tree: TREE,
        commit: COMMIT,
      });
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("goes to the branch the second question named", () =>
    Effect.gen(function* () {
      const { answer, actions } = yield* setup();
      yield* ask(1, TEST_OK, ALL, answeredWith(A.works));
      const asked = yield* ask(2, GO_LIVE.replace("origin/main", "origin/next"), [A.goLive]);
      const refused = yield* Effect.flip(answer(asked, A.goLive));
      assert.include(refused.message, "Pull request 42 goes into main now, not into next.");
      assert.deepStrictEqual(actions, []);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("refuses a question that is no longer open, or not about this test", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup();
      yield* seedThread("other", { ticket: "JKLM-596" });
      const refusals = [
        ["closed", yield* ask(1, TEST_OK, ALL, answeredWith(A.works))],
        ["closed", yield* ask(2, TEST_OK, ALL, { status: "resolved", decision: "cancel" })],
        ["closed", yield* ask(3, TEST_OK, ALL, { status: "expired" })],
        ["not-this-test", yield* ask(4, TEST_OK, ALL, { status: "pending" }, "other")],
        ["not-this-test", yield* ask(5, "Which colour?", ALL)],
        ["not-this-test", yield* ask(6, `${TEST_OK} test-ok ${"c".repeat(12)}`, ALL)],
        ["not-this-test", RuntimeRequestId.make("request:none")],
      ] as const;
      yield* seedQuestion(CHAT, 7, [question("ok", TEST_OK), question("too", "And the colour?")], {
        status: "pending",
      });
      for (const [reason, requestId] of [
        ...refusals,
        ["not-this-test", RuntimeRequestId.make(`request:${CHAT}:7`)] as const,
      ]) {
        assert.strictEqual(yield* reasonOf(answer(requestId, A.putLive)), reason, requestId);
      }
      assert.deepStrictEqual([actions, answered], [[], []]);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("takes only the offered answers, and a text only for what is not right", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup();
      const asked = yield* ask(1, TEST_OK, [A.putLive, A.notRight, A.goLive, "Looks fine"]);
      for (const [label, text] of [
        [A.works, null],
        ["works, put it live", null],
        [A.goLive, null],
        ["Looks fine", null],
        [A.notRight, null],
        [A.notRight, "  \n"],
        [A.putLive, "but fix the menu"],
      ] as const) {
        assert.strictEqual(yield* reasonOf(answer(asked, label, text)), "invalid", label);
      }
      assert.deepStrictEqual([actions, answered], [[], []]);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect.each([
    ["checks", "Its checks failed.", { checks: [{ status: "failure" }] }, {}],
    [
      "commit",
      "Pull request 42 has another commit than the tested one.",
      { headSha: "0ff1ce" },
      {},
    ],
    [
      "commit",
      "Pull request 42 has another commit than the tested one.",
      { state: "merged", headSha: "0ff1ce" },
      {},
    ],
    ["security", "A serious finding is open.", { review: { ...MARK, state: "open" } }, {}],
    ["security", "The security review is not finished.", { review: null }, {}],
    ["security", "The security review is not finished.", {}, { security: null }],
    [
      "security",
      "The security review compared it with something else than what it goes into now.",
      { sameSince: "0ff1ce" },
      {},
    ],
    [
      "security",
      "The security review looked at another commit than the tested one.",
      {},
      { securityCommit: "0ff1ce0ff1ce" },
    ],
    ["base", "main changed the same files since the test.", { onBoth: ["menu.ts"] }, {}],
    ["other", "PR #42 is closed, not open.", { state: "closed" }, {}],
  ] as const)("ends its question for %s: %s", ([reason, text, over, record]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
      const { answer, actions, answered, live, pressMerge, recorded, shown, write } =
        yield* setup();
      yield* write(record);
      const asked = yield* ask(1, TEST_OK, ALL);
      assert.notProperty(yield* shown, "notLive");
      Object.assign(live, over);
      const refused = yield* Effect.flip(answer(asked, A.putLive));
      assert.lengthOf(answered, 1);
      const says = saidIn(answered[0]!);
      assert.include(says, `[Resolver: app note] Nothing was merged. ${text} `);
      assert.match(says, /sk again\.$/u);
      const notLive = notLiveIn(says)!;
      assert.deepInclude(notLive, { reason, text });
      assert.strictEqual(refused.detail, `${text} ${notLive.next}`);
      assert.deepStrictEqual([actions, recorded.sent], [[], []]);
      yield* ask(1, TEST_OK, ALL, answeredWith(says));
      const now = yield* shown;
      assert.isNull(now.question);
      const { chat: _chat, ...told } = notLive;
      assert.deepStrictEqual(now.notLive, { ...told, since: "2026-12-22T10:02:00.000Z" });
      // It is nobody's OK, whatever is repaired meanwhile, and a late click reads the same.
      Object.assign(live, { state: "open", headSha: COMMIT, checks: [], onBoth: [] });
      assert.strictEqual(yield* reasonOf(pressMerge), "rejected");
      const late = yield* Effect.flip(answer(asked, A.putLive));
      assert.deepStrictEqual([late.reason, late.detail], ["closed", refused.detail]);
      // The next question, or a new test, is what counts then.
      yield* ask(2, TEST_OK, ALL);
      assert.notProperty(yield* shown, "notLive");
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("is not right from the owner's word on, until it is asked about or tested anew", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
      const { shown, write } = yield* setup();
      const state = Effect.map(shown, (test) => test.state);
      yield* ask(1, TEST_OK, ALL);
      assert.strictEqual(yield* state, "ready");
      yield* ask(1, TEST_OK, ALL, answeredWith("Not right: the menu"));
      assert.strictEqual(yield* state, "notRight");
      yield* write({ state: "accepted" });
      assert.strictEqual(yield* state, "notRight", "their last word counts");
      yield* write({ state: "testing" });
      assert.strictEqual(yield* state, "testing");
      yield* write({ startedAt: "2026-12-22T10:20:00.000Z" });
      assert.strictEqual(yield* state, "ready", "tested anew since");
      yield* write({ tree: "c".repeat(40) });
      assert.strictEqual(yield* state, "ready", "another content");
      yield* write({});
      yield* ask(2, TEST_OK, ALL);
      assert.strictEqual(yield* state, "ready");
      yield* ask(2, TEST_OK, ALL, answeredWith(A.works));
      assert.strictEqual(yield* state, "ready");
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("in the list too, only an owner's last word counts, and only once it is tested", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
      const { client, live, refresh, write } = yield* setup();
      // Another ticket's test waits for its next question, so the answers are read.
      yield* writeRecord(testRecord({ ticket: "JKLM-596" }), { ticket: "JKLM-596" });
      const row = refresh.pipe(
        Effect.andThen(client[M.list]({})),
        Effect.map((rows) => rows.find(({ ticket }) => ticket === TICKET)!),
      );
      yield* ask(1, TEST_OK, ALL, answeredWith("Not right: the menu"));
      yield* write({ state: "testing" });
      assert.strictEqual((yield* row).state, "testing");
      yield* write();
      assert.strictEqual((yield* row).state, "notRight");
      yield* ask(2, TEST_OK, ALL);
      assert.strictEqual((yield* row).state, "ready");
      yield* ask(2, TEST_OK, ALL, answeredWith(notLiveNote(checksFailed)));
      assert.strictEqual((yield* row).notLive?.reason, "checks");
      yield* ask(3, TEST_OK, ALL);
      assert.notProperty(yield* row, "notLive");
      // It went live after all, by another hand.
      yield* ask(3, TEST_OK, ALL, answeredWith(notLiveNote(checksFailed)));
      assert.property(yield* row, "notLive");
      const at = "2026-12-22T10:20:00.000Z";
      for (const state of ["live", "liveBad"] as const) {
        const seen = {
          state: state === "live" ? "good" : "bad",
          from: null,
          note: null,
          owed: [],
          at,
        };
        yield* write({ state, live: seen });
        assert.notProperty(yield* row, "notLive", state);
      }
      yield* write();
      live.links = [{ ...link, snapshot: { state: "merged" } }];
      assert.deepInclude(yield* row, { merged: true });
      assert.notProperty(yield* row, "notLive", "merged on its host");
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("leaves the question open with the reason when only its host does not answer", () =>
    Effect.gen(function* () {
      const { answer, actions, answered, live, shown } = yield* setup();
      const asked = yield* ask(1, TEST_OK, ALL);
      live.onBoth = null;
      const refused = yield* Effect.flip(answer(asked, A.putLive));
      assert.include(refused.detail, "could not be read. Nothing was merged.");
      assert.strictEqual((yield* shown).question?.requestId, asked);
      assert.deepStrictEqual([actions, answered], [[], []]);
      // Its chat does not hear that the question ended: then it did not.
      Object.assign(live, { onBoth: [], checks: [{ status: "failure" }], unheard: 1 });
      const unheard = yield* Effect.flip(answer(asked, A.putLive));
      assert.strictEqual(unheard.detail, "Its checks failed.");
      assert.deepStrictEqual(answered, []);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  describe("while checks of the pull request run", () => {
    const RUNNING = [{ status: "success" }, { status: "pending" }];
    const start = Effect.fnUntraced(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
      const live = yield* setup();
      const asked = yield* ask(1, TEST_OK, ALL);
      live.live.checks = RUNNING;
      assert.deepStrictEqual(yield* live.answer(asked, A.putLive), { merged: null, held: true });
      const question = live.shown.pipe(Effect.map((test) => test.question));
      assert.deepInclude(yield* question, {
        requestId: asked,
        held: { label: A.putLive, since: "2026-12-22T10:30:00.000Z" },
      });
      assert.deepStrictEqual([live.actions, live.answered], [[], []]);
      return { ...live, asked, question };
    });

    it.effect("keeps the owner's answer and merges by itself once they are green", () =>
      Effect.gen(function* () {
        const { actions, answered, asked, heldChanged, live, question } = yield* start();
        live.checks = [{ status: "success" }, { status: "success" }];
        yield* Queue.take(heldChanged);
        yield* TestClock.adjust("20 seconds");
        yield* Queue.take(heldChanged);
        assert.lengthOf(actions, 1);
        assert.strictEqual(actions[0]!.expectedHeadSha, COMMIT);
        assert.deepInclude(answered[0]!.command, { requestId: asked, answers: { ok: A.putLive } });
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(actions, 1);
        assert.notProperty(yield* question, "held");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect.each([
      ["a check turns red", { checks: [{ status: "failure" }] }, "Its checks failed."],
      [
        "another commit is pushed",
        { headSha: "0ff1ce", checks: [] },
        "Pull request 42 has another commit than the tested one.",
      ],
    ] as const)("ends the question when %s", ([, over, text]) =>
      Effect.gen(function* () {
        const { actions, answered, live, question } = yield* start();
        Object.assign(live, over);
        yield* TestClock.adjust("3 hours");
        assert.lengthOf(answered, 1);
        assert.strictEqual(notLiveIn(saidIn(answered[0]!))?.text, text);
        // What comes later merges nothing without another answer.
        Object.assign(live, { headSha: COMMIT, checks: [] });
        yield* TestClock.adjust("3 hours");
        assert.deepStrictEqual(actions, []);
        assert.lengthOf(answered, 1);
        assert.notProperty(yield* question, "held");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("gives up when they never end, says so, and the question stays open", () =>
      Effect.gen(function* () {
        const { actions, answer, answered, asked, live, question } = yield* start();
        yield* TestClock.adjust("3 hours");
        const now = yield* question;
        const refused = "Its checks still ran after 2 hours. Answer again once they are green.";
        assert.deepInclude(now, { requestId: asked, refused });
        assert.notProperty(now, "held");
        live.checks = [];
        yield* TestClock.adjust("3 hours");
        assert.deepStrictEqual([actions, answered], [[], []]);
        yield* answer(asked, A.putLive);
        assert.lengthOf(actions, 1);
        assert.notProperty(yield* question, "refused");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("waits on when its host does not answer in between", () =>
      Effect.gen(function* () {
        const { actions, heldChanged, live, question } = yield* start();
        yield* Queue.take(heldChanged);
        const asked = yield* Deferred.make<void>();
        live.reads = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never));
        yield* TestClock.adjust("20 seconds");
        yield* Deferred.await(asked);
        live.reads = Effect.void;
        live.checks = [];
        yield* TestClock.adjust("30 seconds");
        assert.property(yield* question, "held");
        yield* TestClock.adjust("20 seconds");
        yield* Queue.take(heldChanged);
        assert.lengthOf(actions, 1);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect(
      "is taken back: nothing is merged, the question is open, the chat hears nothing",
      () =>
        Effect.gen(function* () {
          const { actions, answer, answered, asked, live, question, recorded, takeBack } =
            yield* start();
          assert.deepStrictEqual(yield* takeBack, {});
          const open = yield* question;
          assert.strictEqual(open?.requestId, asked);
          assert.notProperty(open, "held");
          assert.notProperty(open, "refused");
          live.checks = [];
          yield* TestClock.adjust("3 hours");
          assert.deepStrictEqual([actions, answered, recorded.sent], [[], [], []]);
          const again = yield* Effect.flip(takeBack);
          assert.deepStrictEqual(
            [again.reason, again.detail],
            ["closed", "Nothing waits to go live there."],
          );
          yield* answer(asked, A.notRight, "The amount has no euro sign.");
          assert.lengthOf(answered, 1);
        }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("is taken back by the owner alone, and for its own test only", () =>
      Effect.gen(function* () {
        const { client, guest, question } = yield* start();
        const at = { ticket: TICKET, run: RUN };
        assert.strictEqual(yield* reasonOf(guest[M.takeBack](at)), "owner-confirmation-required");
        yield* Effect.flip(client[M.takeBack]({ ...at, run: "11111111" }));
        yield* Effect.flip(client[M.takeBack]({ ...at, ticket: "JKLM-596" }));
        assert.property(yield* question, "held");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect.each([
      ["it is merged", {}, "It is merged already: its checks were green a moment before.", 1, 1],
      [
        "it ended its question",
        { checks: [{ status: "failure" }] },
        "Its checks failed. The chat asks again.",
        0,
        1,
      ],
      [
        "it was refused, and the chat did not hear why",
        { checks: [{ status: "failure" }], unheard: 1 },
        "Its checks failed.",
        0,
        0,
      ],
    ] as const)(
      "is not taken back once %s: the owner reads that",
      ([, over, says, merges, heard]) =>
        Effect.gen(function* () {
          const { actions, answered, live, takeBack } = yield* start();
          const chats = yield* Effect.context<Effect.Services<ReturnType<typeof ask>>>();
          const reading = yield* Deferred.make<void>();
          const goesOn = yield* Deferred.make<void>();
          Object.assign(live, { checks: [] }, over);
          live.onAnswer = () =>
            ask(1, TEST_OK, ALL, answeredWith(saidIn(answered.at(-1)!))).pipe(
              Effect.provideContext(chats),
              Effect.asVoid,
              Effect.orDie,
            );
          live.reads = Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(goesOn)),
          );
          yield* TestClock.adjust("20 seconds");
          // The answer is being carried out: what comes now waits for its end.
          yield* Deferred.await(reading);
          const took = yield* Effect.forkChild(Effect.flip(takeBack));
          yield* TestClock.adjust("1 second");
          yield* Deferred.succeed(goesOn, undefined);
          const late = yield* Fiber.join(took);
          assert.deepStrictEqual([late.reason, late.detail], ["closed", says]);
          assert.lengthOf(actions, merges);
          assert.lengthOf(answered, heard);
        }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("a restart ends the wait and says so, and nobody can read the answer", () =>
      Effect.gen(function* () {
        const { actions, answered, asked, live, start: restart, stop } = yield* start();
        const fileSystem = yield* FileSystem.FileSystem;
        const file = `${(yield* ServerConfig).stateDir}/harness-held-answers.json`;
        const kept = yield* fileSystem.readFileString(file);
        assert.include(kept, asked);
        assert.notInclude(kept, "Works");
        yield* stop;
        const next = yield* restart();
        const question = next.client[M.get]({ ticket: TICKET, run: RUN }).pipe(
          Effect.map((test) => test.question),
        );
        const refused = "Resolver was restarted while your OK waited for the checks. Answer again.";
        assert.deepInclude(yield* question, { requestId: asked, refused });
        assert.notProperty(yield* question, "held");
        live.checks = [];
        yield* TestClock.adjust("3 hours");
        assert.deepStrictEqual([actions, answered], [[], []]);
        const { merged } = yield* next.client[M.answer]({
          ticket: TICKET,
          run: RUN,
          requestId: asked,
          label: A.putLive,
          text: null,
        });
        assert.isNotNull(merged);
        assert.lengthOf(actions, 1);
        assert.strictEqual(yield* fileSystem.readFileString(file), "[]");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("waits on while its host can't be read, and says so after 2 hours of that", () =>
      Effect.gen(function* () {
        const { actions, answer, asked, heldChanged, live, question } = yield* start();
        const lost = new PullRequestOperationError({
          operation: "getPullRequest",
          detail: "error connecting to github.com",
        });
        live.reads = Effect.fail(lost);
        yield* TestClock.adjust("1 hour");
        assert.property(yield* question, "held");
        yield* Queue.clear(heldChanged);
        yield* TestClock.adjust("2 hours");
        yield* Queue.take(heldChanged);
        assert.deepInclude(yield* question, {
          requestId: asked,
          refused:
            "It did not go live within 2 hours. error connecting to github.com. Answer again.",
        });
        live.reads = Effect.void;
        yield* answer(asked, A.putLive);
        live.reads = Effect.fail(lost);
        yield* TestClock.adjust("1 hour");
        yield* Queue.clear(heldChanged);
        Object.assign(live, { reads: Effect.void, checks: [] });
        yield* timePasses(Queue.take(heldChanged), question);
        assert.lengthOf(actions, 1);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("is kept although the window that gave it closed during the first try", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
        const { actions, answer, heldChanged, live, shown } = yield* setup();
        const asked = yield* ask(1, TEST_OK, ALL);
        live.checks = RUNNING;
        const begins = yield* Effect.forkChild(tryBegins(live));
        const giving = yield* Effect.forkChild(answer(asked, A.putLive));
        const goesOn = yield* Fiber.join(begins);
        const closing = yield* Effect.forkChild(Fiber.interrupt(giving), {
          startImmediately: true,
        });
        yield* goesOn;
        yield* Fiber.join(closing);
        yield* Queue.take(heldChanged);
        assert.property((yield* shown).question, "held");
        live.checks = [];
        yield* timePasses(Queue.take(heldChanged), shown);
        assert.lengthOf(actions, 1);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("stays taken back although the window closed before that was done", () =>
      Effect.gen(function* () {
        const { actions, live, question, takeBack } = yield* start();
        const goesOn = yield* tryBegins(live);
        const taking = yield* Effect.forkChild(takeBack, { startImmediately: true });
        yield* TestClock.adjust("1 second");
        const closing = yield* Effect.forkChild(Fiber.interrupt(taking), {
          startImmediately: true,
        });
        yield* goesOn;
        yield* Fiber.join(closing);
        yield* TestClock.adjust("20 seconds");
        assert.notProperty(yield* question, "held");
        live.checks = [];
        yield* TestClock.adjust("3 hours");
        assert.deepStrictEqual(actions, []);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("another answer takes its place", () =>
      Effect.gen(function* () {
        const { actions, answer, answered, asked, live } = yield* start();
        yield* answer(asked, A.notLiveYet);
        live.checks = [];
        yield* TestClock.adjust("3 hours");
        assert.deepStrictEqual(actions, []);
        assert.lengthOf(answered, 1);
        assert.deepInclude(answered[0]!.command, { answers: { ok: A.notLiveYet } });
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );
  });

  it.effect("the ticket's Merge takes no OK for a commit that came after it", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      live.live.headSha = "c".repeat(40);
      assert.include(
        (yield* Effect.flip(live.pressMergeAt("c".repeat(40)))).message,
        "it is merged with your answer to its question",
      );
      assert.deepStrictEqual(live.actions, []);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("the ticket's Merge takes no first OK for a change whose files are risky", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      // Said in the chat itself, so the server merged nothing with it.
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      live.live.risks = ["payments"];
      assert.deepInclude(yield* Effect.flip(live.pressMerge), {
        reason: "needs-go-live",
        detail: "It is risky, so it takes a second OK: payments.",
      });
      assert.deepStrictEqual(live.actions, []);
      yield* ask(2, GO_LIVE, [A.goLive], answeredWith(A.goLive));
      yield* live.pressMerge;
      assert.lengthOf(live.actions, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("the ticket's Merge asks for the same security review as the answer", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      for (const [over, says] of [
        [{ review: null }, "The security review is not finished."],
        [{ review: { ...MARK, state: "open" } }, "A serious finding is open."],
        [{ review: MARK, sameSince: "0ff1ce" }, "with something else than what it goes into now."],
      ] as const) {
        Object.assign(live.live, over);
        assert.include((yield* Effect.flip(live.pressMerge)).message, says);
      }
      assert.deepStrictEqual(live.actions, []);
      live.live.sameSince = BASE;
      yield* live.pressMerge;
      assert.lengthOf(live.actions, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("the ticket's Merge takes no first OK for a change with commands", () =>
    Effect.gen(function* () {
      const live = yield* setup({
        record: { liveJob: { steps: ["ssh a b"], checks: [], needs: [] } },
      });
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      const refused = yield* Effect.flip(live.pressMerge);
      assert.include(refused.message, "it is merged with your answer to its question");
      yield* ask(2, GO_LIVE, [A.goLive], answeredWith(A.goLive));
      yield* live.pressMerge;
      assert.lengthOf(live.actions, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  describe("the commands of a second question", () => {
    const UPLOAD = "rsync -az public/ deploy@app.example.com:/srv/app/public/";
    const RELOAD = "ssh deploy@app.example.com 'systemctl reload app'";
    const WITH_COMMANDS = `Put it live now?\nCommands on the live system:\n  ${UPLOAD}\n  ${RELOAD}\n${GO_LIVE}`;
    const liveJob = { steps: [UPLOAD, RELOAD], checks: [], needs: [] };
    const options = [A.goLive, A.notYet];
    const allowedFor = Effect.fnUntraced(function* (input: Parameters<typeof setup>[0] = {}) {
      const live = yield* setup({ ...input, record: { liveJob } });
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      return { ...live, second: yield* ask(2, WITH_COMMANDS, options) };
    });

    it.effect(
      "run in the chat that asked, once the owner said so and until something ends it",
      () =>
        Effect.gen(function* () {
          const { allowed, answer, second, write } = yield* allowedFor();
          assert.strictEqual(allowed.size, 0);
          yield* answer(second, A.goLive);
          assert.deepStrictEqual([...allowed.keys()], [CHAT]);
          const { commands, isOver } = allowed.get(CHAT)!;
          assert.deepStrictEqual(commands, [UPLOAD, RELOAD]);
          yield* ask(2, WITH_COMMANDS, options, answeredWith(A.goLive));
          assert.isFalse(yield* isOver);
          yield* write({
            liveJob,
            live: { state: "good", from: null, note: null, owed: [], at: "2026-12-22T11:00:00Z" },
          });
          assert.isTrue(yield* isOver, "its live check is written down");
          yield* write({ liveJob });
          assert.isFalse(yield* isOver);
          // Said in the chat itself, which the server only reads.
          yield* ask(3, WITH_COMMANDS, options, answeredWith(A.notYet));
          assert.isTrue(yield* isOver, "the owner said otherwise since");
        }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect.each([
      ["stored", true],
      ["still to be stored", false],
    ] as const)(
      "are taken away by a no while its merge is under way, its answer %s",
      ([, isStored]) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
          const given = yield* setup({ record: { liveJob } });
          const { actions, allowed, answer, live, recorded, takeBack } = given;
          // Another chat on the ticket asked the first question.
          yield* seedThread("earlier", { ticket: TICKET });
          yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive), "earlier");
          const second = yield* ask(2, WITH_COMMANDS, options);
          const chats = yield* Effect.context<Effect.Services<ReturnType<typeof ask>>>();
          live.checks = [{ status: "pending" }];
          assert.deepStrictEqual(yield* answer(second, A.goLive), { merged: null, held: true });
          Object.assign(live, {
            checks: [],
            onAnswer: () =>
              isStored
                ? ask(2, WITH_COMMANDS, options, answeredWith(A.goLive)).pipe(
                    Effect.provideContext(chats),
                    Effect.asVoid,
                    Effect.orDie,
                  )
                : Effect.void,
          });
          const goesOn = yield* tryBegins(live);
          const taking = yield* Effect.forkChild(takeBack, { startImmediately: true });
          yield* TestClock.adjust("1 second");
          yield* goesOn;
          assert.deepStrictEqual(yield* Fiber.join(taking), {
            said: "It is merged already. Nothing more runs on the live system.",
          });
          assert.lengthOf(actions, 1);
          assert.strictEqual(allowed.size, 0);
          const { text } = recorded.sent.at(-1)!;
          assert.include(text, "Run none of the commands that are left");
          assert.include(text, "Ask again before anything runs on the live system.");
          // Said once: nothing is left to take back.
          const again = yield* Effect.flip(takeBack);
          assert.strictEqual(
            again.detail,
            "It is merged already: its checks were green a moment before.",
          );
        }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("are taken away although the window closed before that was done", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10, 30));
        const { actions, allowed, answer, live, recorded, second, takeBack } = yield* allowedFor();
        live.checks = [{ status: "pending" }];
        yield* answer(second, A.goLive);
        live.checks = [];
        const goesOn = yield* tryBegins(live);
        const taking = yield* Effect.forkChild(takeBack, { startImmediately: true });
        yield* TestClock.adjust("1 second");
        const closing = yield* Effect.forkChild(Fiber.interrupt(taking), {
          startImmediately: true,
        });
        yield* goesOn;
        yield* Fiber.join(closing);
        // Its note comes last, after that of the merge.
        yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => recorded.sent.length === 2 }));
        assert.lengthOf(actions, 1);
        assert.strictEqual(allowed.size, 0);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("are allowed by nothing else, and by no answer the chat did not get", () =>
      Effect.gen(function* () {
        const { allowed, answer, live, second } = yield* allowedFor();
        live.unheard = 1;
        yield* Effect.flip(answer(second, A.goLive));
        assert.strictEqual(allowed.size, 0);
        yield* answer(second, A.goLive);
        assert.strictEqual(allowed.size, 1);
        yield* answer(yield* ask(3, WITH_COMMANDS, options), A.notYet);
        assert.strictEqual(allowed.size, 0, "a no takes them away");
        yield* answer(yield* ask(4, TEST_OK, ALL), A.putLive);
        assert.strictEqual(allowed.size, 0, "the first question allows none");
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("take the same checks as the merge that comes with them", () =>
      Effect.gen(function* () {
        const { actions, allowed, answer, answered, live, second } = yield* allowedFor();
        const review = live.review;
        live.review = null;
        assert.strictEqual(yield* reasonOf(answer(second, A.goLive)), "needs-security");
        live.review = review;
        live.onBoth = ["menu.ts"];
        assert.strictEqual(yield* reasonOf(answer(second, A.goLive)), "base-changed");
        assert.lengthOf(answered, 2);
        onlyNotes(answered);
        assert.deepStrictEqual([actions, [...allowed]], [[], []]);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("count from the owner's click, however long its checks ran", () =>
      Effect.gen(function* () {
        const start = Date.UTC(2026, 11, 22, 10, 30);
        yield* TestClock.setTime(start);
        const { actions, allowed, answer, heldChanged, live, second } = yield* allowedFor();
        yield* TestClock.adjust("40 minutes");
        live.checks = [{ status: "pending" }];
        assert.deepInclude(yield* answer(second, A.goLive), { held: true });
        yield* Queue.take(heldChanged);
        assert.strictEqual(allowed.size, 0);
        yield* TestClock.adjust("40 minutes");
        live.checks = [];
        yield* TestClock.adjust("20 seconds");
        yield* Queue.take(heldChanged);
        assert.lengthOf(actions, 1);
        assert.strictEqual(allowed.get(CHAT)?.saidAt, start + 40 * 60_000);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("are allowed anew by another OK, which merges and tells nothing twice", () =>
      Effect.gen(function* () {
        const start = Date.UTC(2026, 11, 22, 10, 30);
        yield* TestClock.setTime(start);
        const { actions, allowed, answer, live, recorded, second } = yield* allowedFor();
        yield* answer(second, A.goLive);
        live.state = "merged";
        yield* TestClock.adjust("31 minutes");
        yield* answer(yield* ask(3, WITH_COMMANDS, options), A.goLive);
        assert.deepInclude(allowed.get(CHAT), {
          commands: [UPLOAD, RELOAD],
          saidAt: start + 31 * 60_000,
        });
        assert.lengthOf(actions, 1);
        assert.lengthOf(recorded.sent, 1);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );

    it.effect("are not the chat's when the computer for live work runs them", () =>
      Effect.gen(function* () {
        const { allowed, answer, on, second } = yield* allowedFor({ live: LIVE });
        yield* on();
        yield* answer(second, A.goLive);
        assert.strictEqual(allowed.size, 0);
      }).pipe(Effect.scoped, Effect.provide(environment)),
    );
  });

  it.effect.each([
    ["risky", { risky: true }, "risky"],
    ["with commands", { liveJob: { steps: ["ssh a b"], checks: [], needs: [] } }, "commands"],
    ["with both", { risky: true, liveJob: { steps: ["a"], checks: [], needs: [] } }, "risky"],
    ["plain", {}, undefined],
  ] as const)(
    "says that a second question follows the first one of a test %s",
    ([, record, second]) =>
      Effect.gen(function* () {
        const live = yield* setup({ record });
        yield* ask(1, TEST_OK, ALL);
        assert.strictEqual((yield* live.shown).question?.second, second);
        yield* ask(1, TEST_OK, ALL, answeredWith(A.works));
        yield* ask(2, GO_LIVE, [A.goLive]);
        assert.isUndefined((yield* live.shown).question?.second);
        assert.isUndefined((yield* live.shown).merged);
        live.live.links = [
          {
            ...link,
            snapshot: { state: "merged" },
          },
        ];
        assert.isTrue((yield* live.shown).merged);
      }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect.each([
    ["nothing yet", null, false],
    ["the first question, live", [TEST_OK, A.putLive], true],
    ["the first question, live and urgent", [TEST_OK, A.urgent], true],
    ["the second question, live", [GO_LIVE, A.goLive], true],
    ["works, but not live yet", [TEST_OK, A.notLiveYet], false],
    ["works, of a risky one", [TEST_OK, A.works], false],
    ["not right", [TEST_OK, "Not right: the menu"], false],
    ["not yet", [GO_LIVE, A.notYet], false],
    ["live when the other computer is on", [TEST_OK, WHEN_ON], false],
  ] as const)("the ticket's Merge after %s", ([, said, merges]) =>
    Effect.gen(function* () {
      const live = yield* setup();
      // An earlier word counts for nothing beside the last one.
      yield* ask(1, TEST_OK, ALL, answeredWith(merges ? "Not right: the menu" : A.putLive));
      if (said === null) yield* live.write({ commit: "0".repeat(40), tree: "c".repeat(40) });
      else yield* ask(2, said[0], ALL, answeredWith(said[1]));
      const pressed = yield* Effect.result(live.pressMerge);
      assert.strictEqual(pressed._tag, merges ? "Success" : "Failure");
      assert.lengthOf(live.actions, merges ? 1 : 0);
      if (merges) return;
      assert.strictEqual(
        (yield* Effect.flip(live.pressMerge)).message,
        `${TICKET} has a test: it is merged with your answer to its question.`,
      );
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("closes the question when the answer comes again after its merge went through", () =>
    Effect.gen(function* () {
      const liveJob = { steps: ["ssh shop.example uptime"], checks: [], needs: [] };
      const { answer, actions, answered, live, recorded } = yield* setup({ record: { liveJob } });
      yield* ask(1, TEST_OK, ALL, answeredWith(A.putLive));
      const asked = yield* ask(2, GO_LIVE, [A.goLive]);
      live.unheard = 1;
      recorded.unread.notes = true;
      const lost = yield* Effect.flip(answer(asked, A.goLive));
      const [note] = recorded.sent.map(({ text }) => text);
      assert.strictEqual(
        lost.message,
        "Pull request 42 is merged, but the chat did not get your answer. Send it again.",
      );
      assert.deepStrictEqual(yield* answer(asked, A.goLive), {
        merged: { number: 42, sha: MERGED },
      });
      assert.lengthOf(actions, 1);
      assert.include(note, "run the commands the owner allowed");
      assert.deepStrictEqual(
        recorded.sent.map(({ text }) => text),
        [note],
      );
      assert.lengthOf(answered, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("merges and answers once for two quick taps", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup();
      const asked = yield* ask(1, TEST_OK, ALL);
      const tap = Effect.exit(answer(asked, A.putLive));
      const taps = yield* Effect.all([tap, tap], { concurrency: 2 });
      assert.deepStrictEqual(taps.map(({ _tag }) => _tag).toSorted(), ["Failure", "Success"]);
      assert.lengthOf(actions, 1);
      assert.lengthOf(answered, 1);

      const plain = Effect.exit(answer(asked, A.works));
      const again = yield* Effect.all([plain, plain], { concurrency: 2 });
      assert.deepStrictEqual(again.map(({ _tag }) => _tag).toSorted(), ["Failure", "Success"]);
      assert.lengthOf(answered, 2);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("leaves the push to the chat when the project has no pull requests", () =>
    Effect.gen(function* () {
      const { answer, actions, answered } = yield* setup({ record: { pullRequest: null } });
      const asked = yield* ask(1, TEST_OK, ALL);
      assert.deepStrictEqual(yield* answer(asked, A.putLive), { merged: null });
      assert.deepStrictEqual(actions, []);
      assert.lengthOf(answered, 1);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("is the owner's alone, for a record that can be read", () =>
    Effect.gen(function* () {
      const guest = yield* setup({ owner: false });
      const asked = yield* ask(1, TEST_OK, ALL);
      assert.strictEqual(
        yield* reasonOf(guest.answer(asked, A.works)),
        "owner-confirmation-required",
      );
      const reader = yield* RpcTest.makeClient(
        HarnessTestsRpcs.middleware(RpcScopeAuthorization),
      ).pipe(
        Effect.provide(
          Layer.merge(guest.handlers, RpcAuthorization.layer([AuthOrchestrationReadScope])),
        ),
      );
      assert.lengthOf(yield* reader[M.list]({}), 1);
      const input = { ticket: TICKET, run: RUN, requestId: asked, label: A.works, text: null };
      const refused = yield* Effect.flip(reader[M.answer](input));
      assert.deepInclude(refused, { requiredPermission: AuthAccessWriteScope });

      const owner = yield* setup();
      yield* owner.write({ version: 2 });
      assert.strictEqual(yield* reasonOf(owner.answer(asked, A.works)), "not-found");
      assert.deepStrictEqual([guest.answered, owner.answered], [[], []]);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );
});

describe("the tests a client sees", () => {
  it.effect("carry the open question about exactly their content", () =>
    Effect.gen(function* () {
      const { client, write } = yield* setup();
      const read = client[M.get]({ ticket: TICKET, run: RUN });
      const asked = Effect.map(read, (test) => test.question?.requestId ?? null);
      yield* ask(1, TEST_OK, ALL, answeredWith(A.works));
      yield* ask(2, `test-ok ${"c".repeat(12)}`, ALL);
      assert.isNull(yield* asked);
      const requestId = yield* ask(3, TEST_OK, ALL);
      assert.deepInclude((yield* read).question, {
        kind: "test-ok",
        threadId: ThreadId.make(CHAT),
        requestId,
        text: TEST_OK,
        options: ALL,
      });
      const later = yield* ask(4, GO_LIVE, [A.goLive]);
      assert.strictEqual(yield* asked, later, "the newest one");
      const [row] = yield* client[M.list]({});
      assert.strictEqual(row!.question?.requestId, later);
      assert.deepStrictEqual(row!.record?.checks, [
        { state: "passed", tries: 0 },
        { state: "passed", tries: 1 },
      ]);
      yield* write({ version: 2 });
      assert.deepInclude(yield* read, { state: "ready", record: null, question: null });
      const missing = client[M.get]({ ticket: "JKLM-7", run: RUN });
      assert.strictEqual(yield* reasonOf(missing), "not-found");
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );

  it.effect("tell a subscriber everything first and then only what changed", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { client, saw, steps, write } = yield* setup();
      yield* writeRecord(testRecord());
      yield* saw;
      const told = yield* client[M.changes]({}).pipe(Stream.toQueue({ capacity: 9 }));
      const next = Queue.take(told);
      const short = ({ reset, tests, gone }: HarnessTestChanges) => ({
        reset,
        tests: tests.map(({ ticket, state, question }) => [ticket, state, question?.kind ?? null]),
        gone,
      });
      const first = short(yield* next);
      assert.isTrue(first.reset);
      assert.sameDeepMembers(first.tests, [
        [TICKET, "ready", null],
        ["ABC-160", "ready", null],
      ]);
      // The question reaches the database first, then the chat's next step.
      yield* ask(1, TEST_OK, ALL);
      const step = { kind: "request", request: "questions", questions: 1 } as const;
      const chat = { threadId: CHAT, since: "2026-12-22T10:01:00.000Z", asideUntil: null };
      yield* Queue.offer(steps, {
        reset: true,
        steps: [{ ...chat, step: { ...step, signoff: "test-ok" } }],
        gone: [],
      });
      assert.deepStrictEqual(short(yield* next), {
        reset: false,
        tests: [[TICKET, "ready", "test-ok"]],
        gone: [],
      });
      yield* fileSystem.remove(`${yield* testsFolder}/ABC-160`, { recursive: true });
      yield* saw;
      assert.deepStrictEqual(short(yield* next), { reset: false, tests: [], gone: ["ABC-160"] });
      yield* write({ state: "live" });
      yield* saw;
      assert.deepStrictEqual(short(yield* next).tests, [[TICKET, "live", "test-ok"]]);
    }).pipe(Effect.scoped, Effect.provide(environment)),
  );
});
