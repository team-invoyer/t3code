import { RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";
import { describe, expect, it } from "vite-plus/test";

import { parseStepToken, testingRuns, type TestingRun } from "./testingRun";

const TREE = "8c41e02ab9d0";
const at = (minute: number) => Date.UTC(2026, 11, 22, 10, minute);
const iso = (minute: number) => new Date(at(minute)).toISOString();

/** One request; an answer of null was dismissed, undefined is still open. */
const ask = (
  minute: number,
  question: string | ReadonlyArray<string>,
  answer: string | null | undefined,
  thread = "a",
): HarnessAskedQuestions => {
  const questions = typeof question === "string" ? [question] : question;
  return {
    threadId: ThreadId.make(thread),
    threadTitle: `INVR-595 ${thread}`,
    ticketCode: "INVR-595",
    requestId: RuntimeRequestId.make(`${thread}:${minute}`),
    status: answer === undefined ? "pending" : answer === null ? "closed" : "answered",
    askedAt: iso(minute),
    questions: questions.map((text) => ({ id: text, header: "Step", question: text, options: [] })),
    answers:
      typeof answer === "string" ? Object.fromEntries(questions.map((q) => [q, answer])) : null,
    answeredAt: typeof answer === "string" ? iso(minute + 1) : null,
  };
};
const withPicture = (row: HarnessAskedQuestions, item: string): HarnessAskedQuestions => ({
  ...row,
  pictureItemId: TurnItemId.make(item),
});
const step = (n: number, total: number, title = `Step ${n}`, run = "3f9a2c1e") =>
  `smoke-step ${run} ${n}/${total} ${title}`;
/** The server lists newest first. */
const newestFirst = (...rows: HarnessAskedQuestions[]) =>
  rows.toSorted((a, b) => b.askedAt.localeCompare(a.askedAt));
const states = (run: TestingRun) => run.steps.map((s) => s.state);

describe("parseStepToken", () => {
  it("reads run, step and total, and rejects malformed tokens", () => {
    expect(parseStepToken("smoke-step 3f9a2c1e 2/5 Cart total")).toEqual({
      run: "3f9a2c1e",
      n: 2,
      total: 5,
    });
    expect(parseStepToken("smoke-step 3f9a2c1 2/5")).toBeNull();
    expect(parseStepToken("smoke-step 3F9A2C1E 2/5")).toBeNull();
    expect(parseStepToken("smoke-step 3f9a2c1e 6/5")).toBeNull();
    expect(parseStepToken("smoke-step 3f9a2c1e 0/5")).toBeNull();
    expect(parseStepToken("smoke-step 3f9a2c1e two/5")).toBeNull();
    expect(parseStepToken("old-smoke-step 3f9a2c1e 1/5")).toBeNull();
  });
});

describe("testingRuns", () => {
  it("lists every run of every session, newest first", () => {
    const runs = testingRuns(
      newestFirst(
        ask(1, step(1, 1, "Old", "aaaaaaaa"), "Pass"),
        ask(3, step(1, 2, "New", "bbbbbbbb"), "Pass"),
        // Another session of the same ticket, here even with the same run id.
        ask(5, step(1, 1, "Other", "aaaaaaaa"), undefined, "b"),
        ask(7, "Start coding?", "Yes", "c"),
      ),
    );
    expect(runs.map((run) => [run.threadId, run.id, run.askedAt])).toEqual([
      ["b", "aaaaaaaa", at(5)],
      ["a", "bbbbbbbb", at(3)],
      ["a", "aaaaaaaa", at(1)],
    ]);
    expect(runs[0]).toMatchObject({ threadTitle: "INVR-595 b", ticketCode: "INVR-595" });
    expect(states(runs[1]!)).toEqual(["pass", "pending"]);
  });

  it.each(["—", "–", "-", ":", "·"])(
    "starts a step's title after the %s that follows its token",
    (mark) => {
      const [run] = testingRuns([
        ask(1, `smoke-step d4942fa2 1/3 ${mark} Action: ran ./check-greet.sh`, "Pass"),
      ]);
      expect(run!.steps[0]!.title).toBe("Action: ran ./check-greet.sh");
    },
  );

  it("keeps the last answer of a step that was asked again, with the picture it was about", () => {
    const [run] = testingRuns(
      newestFirst(
        withPicture(ask(1, step(1, 3), "Feedback"), "old"),
        ask(3, step(2, 3), "Pass"),
        withPicture(ask(5, step(3, 3), "Pass"), "judged"),
        ask(7, step(1, 3, "Rerun"), "Pass"),
        withPicture(ask(9, step(2, 3, "Rerun"), "Total is off"), "new"),
        // Dismissed: the owner gave no new answer, so the last one stands.
        withPicture(ask(11, step(3, 3, "Rerun"), null), "dismissed"),
      ),
    );
    expect(run!.steps).toEqual([
      { n: 1, title: "Rerun", state: "pass", at: at(8) },
      {
        n: 2,
        title: "Rerun",
        state: "feedback",
        note: "Total is off",
        at: at(10),
        picture: { itemId: "new", requestId: "a:9" },
      },
      {
        n: 3,
        title: "Step 3",
        state: "pass",
        at: at(6),
        picture: { itemId: "judged", requestId: "a:5" },
      },
    ]);
    const [again] = testingRuns(
      newestFirst(
        ask(1, step(1, 2), "Feedback"),
        ask(3, step(2, 2), "Pass"),
        ask(5, step(1, 2), "Pass"),
      ),
    );
    expect(again!.lastAsked).toBe(1);
  });

  it("takes only the exact Pass as a pass, like the owner's gate", () => {
    const answers = ["Pass", "Pass, but slow", "pass", "Did not Pass", "Feedback", "", null];
    const total = answers.length + 1;
    const [run] = testingRuns(
      newestFirst(
        ...answers.map((answer, index) => ask(index * 2 + 1, step(index + 1, total), answer)),
        ask(40, step(total, total), undefined),
      ),
    );
    expect(run!.steps.map((s) => [s.state, s.note])).toEqual([
      ["pass", undefined],
      ["feedback", "Pass, but slow"],
      ["feedback", "pass"],
      ["feedback", "Did not Pass"],
      ["feedback", undefined],
      ["pending", undefined],
      ["pending", undefined],
      ["asking", undefined],
    ]);
  });

  it("does not count a request that holds several steps", () => {
    expect(testingRuns([ask(1, [step(1, 2), step(2, 2)], "Pass")])).toEqual([]);
    expect(testingRuns([ask(1, `${step(1, 2)} and ${step(2, 2)}`, "Pass")])).toEqual([]);
    const [run] = testingRuns(
      newestFirst(ask(1, step(1, 2), "Feedback"), ask(3, [step(1, 2), step(2, 2)], "Pass")),
    );
    expect(states(run!)).toEqual(["feedback", "pending"]);
  });

  it("reads the sign-off from the exact answer, and drops it when a step is asked again", () => {
    const signOff = (...rows: HarnessAskedQuestions[]) =>
      testingRuns(newestFirst(ask(1, step(1, 1), "Pass"), ...rows))[0]!.signOff;
    const passQ = `smoke-pass ${TREE} · 1/1 Pass`;
    expect(signOff()).toBeNull();
    expect(signOff(ask(3, passQ, undefined))).toEqual({ tree: TREE, state: "asking", at: null });
    expect(signOff(ask(3, passQ, "Yes, PASS"))).toEqual({
      tree: TREE,
      state: "confirmed",
      at: at(4),
    });
    expect(signOff(ask(3, passQ, "Yes, PASS later"))?.state).toBe("declined");
    expect(signOff(ask(3, passQ, null))).toBeNull();
    expect(signOff(ask(3, passQ, "Yes, PASS"), ask(5, step(1, 1), "Pass"))).toBeNull();
    // Another tree was asked and dismissed: the old confirmation is not for that one.
    expect(
      signOff(ask(3, passQ, "Yes, PASS"), ask(5, "smoke-pass 111111111111 again", null)),
    ).toBeNull();
  });

  it("marks a production run and never takes its answer as a testing sign-off", () => {
    const passQ = `smoke-pass ${TREE} · 1/1 Pass`;
    const prodQ = "prod-smoke-pass 5d7e9f1a2b3c · home and checkout load";
    const [production, local] = testingRuns(
      newestFirst(
        ask(1, step(1, 1), "Pass"),
        ask(3, passQ, "Yes, PASS"),
        ask(5, step(1, 1, "Live", "bbbbbbbb"), "Pass"),
        ask(7, prodQ, "Yes, prod PASS"),
      ),
    );
    expect(local).toMatchObject({
      id: "3f9a2c1e",
      signOff: { tree: TREE, state: "confirmed", at: at(4) },
      production: null,
    });
    expect(production).toMatchObject({
      id: "bbbbbbbb",
      signOff: null,
      production: { state: "confirmed", at: at(8) },
    });
    // A production question with no steps of its own does not turn the testing run into one.
    const [only] = testingRuns(
      newestFirst(
        ask(1, step(1, 1), "Pass"),
        ask(3, passQ, "Yes, PASS"),
        ask(5, prodQ, "Yes, prod PASS"),
      ),
    );
    expect(only).toMatchObject({ signOff: { state: "confirmed" }, production: null });
  });

  it("leaves out a run whose older steps are cut off", () => {
    const rows = newestFirst(
      ask(1, step(3, 4, "Cut", "aaaaaaaa"), "Pass"),
      ask(3, step(1, 3, "Going", "bbbbbbbb"), "Pass"),
      ask(5, step(2, 3, "Going", "bbbbbbbb"), undefined),
      ask(7, step(2, 2, "Whole", "cccccccc"), "Pass", "b"),
      ask(9, step(1, 2, "Whole", "cccccccc"), "Pass", "b"),
    );
    expect(testingRuns(rows, true).map((run) => run.id)).toEqual(["cccccccc", "bbbbbbbb"]);
    expect(testingRuns(rows, false).map((run) => run.id)).toEqual([
      "cccccccc",
      "bbbbbbbb",
      "aaaaaaaa",
    ]);
  });
});
