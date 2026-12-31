import { assert, describe, it } from "@effect/vitest";
import {
  subagentResultForRun,
  subagentThreadTitle,
  withExecutedModelNote,
} from "@t3tools/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../../config.ts";
import { parkedItems } from "../waiting/items.ts";
import { column, parkedQuestions } from "./board.ts";
import { reconcileWorking, unitAskedFor, unitIdFor } from "./delegation.ts";
import { HarnessSupervisor } from "./Supervisor.ts";
import { HarnessEngine } from "./HarnessEngine.ts";
import { layer as unitBoardLayer, UnitBoard, type UnitRequest } from "./UnitBoard.ts";
import { baseLayer, recordingEngine } from "./testEngine.testkit.ts";

const unit = (id: string, folder = "/work/jklm"): UnitRequest => ({
  id,
  ticket: "jklm-595",
  folder,
  title: `Unit ${id}`,
  coordinatorThreadId: "coordinator",
  brief: `Do ${id}`,
  branch: `feature/${id}`,
});

/** What two units once reported, listed as questions then. */
const NONE_TEXTS = [
  "none. Decisions: none beyond the plan and the owner's rulings. Deviations: none.",
  "none. Deviations: none.",
];

const testLayer = (recorded: ReturnType<typeof recordingEngine>) =>
  unitBoardLayer.pipe(
    Layer.provide(Layer.succeed(HarnessEngine, recorded.engine)),
    Layer.provideMerge(baseLayer("harness-units-test-")),
  );

/** The owner answers every question that is open now. */
const answerAll = Effect.fnUntraced(function* (board: UnitBoard["Service"]) {
  yield* board.answerParked(
    "JKLM-595",
    (yield* board.records()).flatMap(({ id, parked }) =>
      parked.map((question) => ({ unit: id, question })),
    ),
  );
});

/** A coordinator starts a sub-session, as `delegateTask` asks the board for it. */
const delegate = Effect.fnUntraced(function* (
  board: UnitBoard["Service"],
  title: string | undefined,
  over: { readonly task?: string; readonly coordinator?: string; readonly ticket?: string } = {},
) {
  const { task = "Do it.", coordinator = "coordinator", ticket = "JKLM-595" } = over;
  const { id, name, askedAs } = yield* unitAskedFor(board, {
    ticket,
    parentThreadId: coordinator,
    title,
    task,
    name: "Do it.",
  });
  const slot = yield* board.request({
    ...unit(id),
    ticket,
    title: name,
    askedAs,
    coordinatorThreadId: coordinator,
    worktree: true,
  });
  return { id, name, slot };
});

describe("parkedQuestions", () => {
  it("reads the questions a report parks, and none when it says so", () => {
    assert.deepStrictEqual(parkedQuestions("Parked questions: none"), []);
    assert.deepStrictEqual(parkedQuestions("- **Parked:** 0"), []);
    assert.deepStrictEqual(parkedQuestions("No parked questions."), []);
    assert.deepStrictEqual(parkedQuestions("All good.\nParked questions:\nnothing else"), []);
    assert.deepStrictEqual(parkedQuestions("Done.\n- Parked 1 question: CSV or XLSX?"), [
      "CSV or XLSX?",
    ]);
    assert.deepStrictEqual(
      parkedQuestions(
        "Implemented.\n## Parked questions\n1. CSV or XLSX?\n2. **Which list?**\n\nEnd",
      ),
      ["CSV or XLSX?", "Which list?"],
    );
  });

  it("reads the other ways reports name their parked questions", () => {
    assert.deepStrictEqual(
      parkedQuestions("Done.\n2 parked questions:\n- CSV or XLSX?\n- Which list?"),
      ["CSV or XLSX?", "Which list?"],
    );
    assert.deepStrictEqual(parkedQuestions("Open questions (parked):\n1. Round up?"), [
      "Round up?",
    ]);
    assert.deepStrictEqual(parkedQuestions("Questions parked: Ship Friday?"), ["Ship Friday?"]);
    // The none rules hold for these headers too.
    assert.deepStrictEqual(parkedQuestions("0 parked questions: none"), []);
    assert.deepStrictEqual(parkedQuestions("Questions parked: none"), []);
    assert.deepStrictEqual(parkedQuestions("Open questions (parked):\n- none"), []);
    // A line that only talks about questions parks nothing.
    assert.deepStrictEqual(parkedQuestions("Questions: none of them were parked."), []);
  });

  it("parks nothing for a line that only mentions parking, and keeps a question about none", () => {
    assert.deepStrictEqual(parkedQuestions("Done.\nNothing was parked."), []);
    assert.deepStrictEqual(parkedQuestions("Tests green; nothing parked this time."), []);
    assert.deepStrictEqual(parkedQuestions("Parked: -"), []);
    assert.deepStrictEqual(parkedQuestions("Parked:\n- none"), []);
    // "none" inside a question is part of the question, not an answer.
    assert.deepStrictEqual(parkedQuestions("Parked: none of the two lists fit; which one?"), [
      "none of the two lists fit; which one?",
    ]);
  });

  it("parks nothing for 'none' followed by the report's decisions and deviations", () => {
    for (const text of [
      ...NONE_TEXTS,
      "None; deviations: none",
      "No parked questions. Decisions made: kept the list order.",
      "Nothing parked. Rulings and decisions: none. No deviations.",
      "n/a. No deviations.",
      "-; deviations from the plan: none",
      "none \u2014 deviations: none",
      "\u2013",
    ]) {
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions: ${text}`), [], text);
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions:\n- ${text}`), [], text);
    }
  });

  it("parks nothing once the entry says it was answered", () => {
    for (const text of [
      "ANSWERED 2026-12-22 by Alex: users who may tick are managers and sales",
      "Answered: CSV",
      "All answered 2026-12-22: CSV; keep the order.",
      "none open. ANSWERED 2026-12-22: who may tick? Managers and sales.",
      "None. Answered: CSV or XLSX? CSV.",
      "answered: which list? The first one; none open",
    ]) {
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions: ${text}`), [], text);
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions:\n- ${text}`), [], text);
    }
  });

  it("keeps an entry that may still ask something beside its answers", () => {
    for (const text of [
      "CSV or XLSX? ANSWERED: which list? The first",
      "ANSWERED: CSV. Open: which list",
      "ANSWERED 1: CSV. Still open: round up or down",
      "ANSWERED: CSV; 2 is unanswered",
      "Answered: CSV. New question: round up?",
      "Answered: CSV. Parked: the second list",
      "ANSWERED: CSV. Waiting for the owner on the second list",
      "Answered questions do not cover XLSX, pick one",
      "Not answered: CSV or XLSX",
      "ANSWERED 1 of 2: CSV",
    ]) {
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions: ${text}`), [text]);
    }
    assert.deepStrictEqual(
      parkedQuestions("Parked questions: ANSWERED 2026-12-22: CSV or XLSX? CSV\n- Round up?"),
      ["Round up?"],
    );
  });

  it("keeps a question that opens like 'none', or follows it", () => {
    for (const text of [
      "None of the options fits: use A or B?",
      "No list format is set, pick CSV or XLSX",
      "No decisions on the format: pick CSV or XLSX",
      "Nothing fits. Use A or B?",
      "none. Use A or B, the owner picks",
      "none. Decisions needed: CSV or XLSX",
      "none. Decisions: used CSV. Should XLSX follow?",
      "none. Deviations: none. Open question: CSV or XLSX",
      "0.5 or 1 hour",
    ]) {
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions: ${text}`), [text]);
      assert.deepStrictEqual(parkedQuestions(`Done.\nParked questions:\n- ${text}`), [text]);
    }
  });

  it("does not take the report's deviations for a question, wherever they stand", () => {
    for (const report of [
      "Parked questions: CSV or XLSX?\nDeviations: none.",
      "Parked questions:\n- CSV or XLSX?\nDeviations: none.",
      "Parked questions:\n- CSV or XLSX?\n- Deviations: none.",
      "- Parked questions: CSV or XLSX?\n- Deviations: none.",
      "- Decisions: none.\n- **Parked questions:** CSV or XLSX?\n- **Deviations:** none.",
    ]) {
      assert.deepStrictEqual(parkedQuestions(report), ["CSV or XLSX?"], report);
    }
    // A parked deviation is a question, with or without a question mark.
    assert.deepStrictEqual(
      parkedQuestions("Parked questions:\n- Deviations: add a table, A or B, I recommend A"),
      ["Deviations: add a table, A or B, I recommend A"],
    );
    // The question on the header line survives whatever list item comes next.
    assert.include(
      parkedQuestions("- Parked questions: CSV or XLSX?\n- Branch: x"),
      "CSV or XLSX?",
    );
  });

  it("a unit keeps its id when its coordinator re-types the brief under the same title", () => {
    const first = unitIdFor({ parentThreadId: "c", title: "Unit A", task: "Do X." });
    assert.strictEqual(
      unitIdFor({ parentThreadId: "c", title: " Unit A ", task: "Do X, as before." }),
      first,
    );
    assert.notStrictEqual(
      unitIdFor({ parentThreadId: "c", title: "Unit B", task: "Do X." }),
      first,
    );
    assert.notStrictEqual(
      unitIdFor({ parentThreadId: "d", title: "Unit A", task: "Do X." }),
      first,
    );
    // Without a title the brief is all there is to tell units apart.
    assert.notStrictEqual(
      unitIdFor({ parentThreadId: "c", title: null, task: "Do X." }),
      unitIdFor({ parentThreadId: "c", title: null, task: "Do Y." }),
    );
  });

  it("puts a unit in the column its state, report and merge say", () => {
    const base = { working: false, queued: false, merged: false } as const;
    assert.strictEqual(
      column({ ...base, working: true, end: null, report: null }).column,
      "working",
    );
    assert.strictEqual(
      column({ ...base, end: "completed", report: "Tests green." }).column,
      "done",
    );
    assert.strictEqual(
      column({ ...base, end: "completed", report: "Done.\nParked: which list?" }).column,
      "parked",
    );
    assert.strictEqual(column({ ...base, end: "interrupted", report: "Done." }).column, "parked");
    assert.strictEqual(column({ ...base, end: "completed", report: null }).column, "parked");
    assert.strictEqual(
      column({ ...base, merged: true, end: "completed", report: "x" }).column,
      "merged",
    );
  });
});

describe("UnitBoard", () => {
  it.effect("queues a second unit of the same ticket folder while one works", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      assert.strictEqual(yield* board.request(unit("u1")), "started");
      // A retry while u1 runs must not launch it a second time.
      assert.strictEqual(yield* board.request(unit("u1")), "running");
      assert.strictEqual(yield* board.request(unit("u2")), "queued");
      // A retried request neither starts nor queues it twice.
      assert.strictEqual(yield* board.request(unit("u2")), "queued");
      assert.strictEqual(yield* board.request(unit("other", "/work/elsewhere")), "started");
      assert.deepStrictEqual(recorded.launched, []);

      yield* board.ended({ id: "u1", end: "completed", report: "Implemented, tests green." });
      assert.deepStrictEqual(
        recorded.launched.map((entry) => entry.id),
        ["u2"],
      );
      // The board moved u2 to working: the coordinator's delegate_task launches it once.
      assert.strictEqual(yield* board.request(unit("u2")), "started");
      assert.strictEqual(yield* board.request(unit("u2")), "running");
      // Ending u1 again (a late duplicate event) must not start anything else.
      yield* board.ended({ id: "u1", end: "completed", report: "again" });
      assert.strictEqual(recorded.launched.length, 1);
      assert.strictEqual(yield* board.request(unit("u3")), "queued");

      const [ticket] = yield* board.board();
      assert.strictEqual(ticket?.ticket, "JKLM-595");
      assert.deepStrictEqual(
        ticket?.units.map((entry) => [entry.id, entry.column]),
        [
          ["u1", "done"],
          ["u2", "working"],
          ["other", "working"],
          ["u3", "working"],
        ],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("worktree units of one ticket run side by side and hold no folder", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      const inWorktree = (id: string) => ({ ...unit(id), worktree: true });
      assert.strictEqual(yield* board.request(inWorktree("w1")), "started");
      assert.strictEqual(yield* board.request(inWorktree("w2")), "started");
      assert.strictEqual(yield* board.request(inWorktree("w1")), "running");
      // A shared unit of the same folder is not held up by them.
      assert.strictEqual(yield* board.request(unit("s1")), "started");
      assert.strictEqual(yield* board.request(unit("s2")), "queued");
      assert.strictEqual(yield* board.request(inWorktree("w3")), "started");

      // A worktree unit ending starts nothing of the folder; its questions stay its own.
      yield* board.ended({ id: "w1", end: "completed", report: "Parked questions:\n1. CSV?" });
      assert.deepStrictEqual(recorded.launched, []);
      yield* board.ended({ id: "s1", end: "completed", report: "Done." });
      assert.deepStrictEqual(
        recorded.launched.map((entry) => entry.id),
        ["s2"],
      );
      const [ticket] = yield* board.board();
      assert.deepStrictEqual(ticket?.units.find((entry) => entry.id === "w1")?.parked, ["CSV?"]);
      assert.deepStrictEqual(ticket?.units.find((entry) => entry.id === "w2")?.parked, []);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("the board tells whose chat a unit is, how it ended and what it reported", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      const row = (id: string) =>
        board.board().pipe(
          Effect.map(([ticket]) => ticket!.units.find((entry) => entry.id === id)!),
          Effect.map(({ threadId, end, report, past, column: at }) => ({
            threadId,
            end,
            report,
            past,
            at,
          })),
        );
      yield* board.request({ ...unit("a"), worktree: true });
      yield* board.request({ ...unit("b"), worktree: true });
      const working = { threadId: null, end: null, report: null, past: false, at: "working" };
      assert.deepStrictEqual(yield* row("a"), working as never);
      yield* TestClock.adjust("1 minute");
      yield* board.ended({ id: "a", end: "failed", report: "\nNo room.\nMore", threadId: "t-a" });
      // A column alone would say that it is done.
      const failed = { threadId: "t-a", end: "failed", report: "No room.", at: "done" };
      assert.deepStrictEqual(yield* row("a"), { ...failed, past: false } as never);
      // It was started before the other one ended, so they belong together.
      yield* TestClock.adjust("1 minute");
      yield* board.ended({ id: "b", end: "completed", report: "Done.", threadId: "t-b" });
      assert.isFalse((yield* row("a")).past);
      yield* TestClock.adjust("1 minute");
      yield* board.request({ ...unit("c"), worktree: true });
      assert.isTrue((yield* row("a")).past);
      assert.isTrue((yield* row("b")).past);
      assert.isFalse((yield* row("c")).past);
      // Another ticket's units make nothing past, and one that works again is not.
      yield* board.threadResumed("t-a");
      assert.isFalse((yield* row("a")).past);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a sent message works an ended unit again; archiving ends it, questions kept", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request({ ...unit("w1"), worktree: true });
      yield* board.ended({
        id: "w1",
        end: "completed",
        report: "Parked questions:\n1. CSV?",
        threadId: "thread-w1",
      });
      yield* answerAll(board);
      const notified = recorded.notified.length;
      yield* board.threadResumed("thread-w1");
      assert.strictEqual((yield* board.records())[0]?.state, "working");
      assert.strictEqual((yield* board.board())[0]?.units[0]?.column, "working");
      yield* board.threadArchived("thread-w1");
      const [record] = yield* board.records();
      assert.strictEqual(record?.state, "ended");
      // The answered question is not asked again.
      assert.deepStrictEqual(record?.parked, []);
      assert.strictEqual(recorded.notified.length, notified);
      // Another thread's archive changes nothing.
      yield* board.threadResumed("thread-other");
      assert.strictEqual((yield* board.records())[0]?.state, "ended");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a resumed unit ends on its follow-up task and asks only new questions", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request({ ...unit("w1"), worktree: true });
      yield* board.ended({
        id: "w1",
        end: "completed",
        report: "Parked questions:\n1. CSV?",
        threadId: "thread-w1",
      });
      assert.lengthOf(recorded.notified, 1);
      yield* answerAll(board);
      yield* board.threadResumed("thread-w1");
      // The follow-up task has its own brief, so it ends under another id, on the same thread.
      const followUp = {
        id: "unit:follow-up",
        end: "completed" as const,
        report: "Parked questions:\n1. CSV?\n2. Which list?",
        threadId: "thread-w1",
      };
      yield* board.ended(followUp);
      const [record] = yield* board.records();
      assert.strictEqual(record?.state, "ended");
      assert.deepStrictEqual(record?.parked, ["Which list?"]);
      assert.lengthOf(recorded.notified, 2);
      assert.include(recorded.notified[1]?.body, "Which list?");
      assert.notInclude(recorded.notified[1]?.body, "CSV?");

      // After a restart the answered questions are still known.
      const restarted = yield* Layer.build(
        unitBoardLayer.pipe(Layer.provide(Layer.succeed(HarnessEngine, recorded.engine))),
      ).pipe(Effect.map((context) => Context.get(context, UnitBoard)));
      yield* answerAll(restarted);
      yield* restarted.threadResumed("thread-w1");
      yield* restarted.ended(followUp);
      assert.deepStrictEqual((yield* restarted.records())[0]?.parked, []);
      assert.lengthOf(recorded.notified, 2);
    }).pipe(Effect.scoped, Effect.provide(testLayer(recorded)));
  });

  it.effect("entries stored before the 'none' rule are no questions when read", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig;
      const stored = (id: string, ticket: string, parked: ReadonlyArray<string>) => ({
        ...unit(id),
        ticket,
        state: "ended",
        end: "completed",
        report: `Done.\nParked questions: ${parked.join(" ")}`,
        merged: false,
        parked,
        parkedSent: true,
        threadId: `thread-${id}`,
      });
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(stateDir, "harness-units.json"),
        JSON.stringify({
          units: [
            stored("a", "JKLM-598", [NONE_TEXTS[0]!]),
            stored("b", "JKLM-598", [NONE_TEXTS[1]!]),
            stored("c", "JKLM-599", ["None of the options fits: use A or B?"]),
          ],
        }),
      );

      const records = yield* board.records();
      assert.deepStrictEqual(
        records.map((record) => record.parked),
        [[], [], ["None of the options fits: use A or B?"]],
      );
      // Waiting on you, then the units board and the ticket page.
      assert.deepStrictEqual(
        parkedItems(records).map((item) => item.kind === "parked" && item.ticket),
        ["JKLM-599"],
      );
      const [none, real] = yield* board.board();
      assert.deepStrictEqual(
        none?.units.map((entry) => [entry.parked, entry.column]),
        [
          [[], "done"],
          [[], "done"],
        ],
      );
      assert.deepStrictEqual(real?.units[0]?.column, "parked");

      // The next real question of the ticket is the only one in its batch.
      yield* board.request({ ...unit("d"), ticket: "JKLM-598" });
      yield* board.ended({ id: "d", end: "completed", report: "Parked questions: CSV or XLSX?" });
      assert.deepStrictEqual(
        recorded.notified.map((item) => item.title),
        ["JKLM-598: 1 parked question"],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a unit asked for again under its id keeps its open parked questions", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.ended({ id: "u1", end: "completed", report: "Done.\nParked: CSV or XLSX?" });
      assert.strictEqual(yield* board.request(unit("u1")), "started");
      const [record] = yield* board.records();
      assert.deepStrictEqual(record?.parked, ["CSV or XLSX?"]);
      assert.isTrue(record?.parkedSent);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a unit that cannot start frees its folder for the next one", () => {
    const recorded = recordingEngine({ failLaunchOf: "u2" });
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.request(unit("u2"));
      yield* board.request(unit("u3"));
      yield* board.ended({ id: "u1", end: "completed", report: "Done." });
      assert.deepStrictEqual(
        recorded.launched.map((entry) => entry.id),
        ["u3"],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a batch that could not be delivered is offered again", () => {
    const recorded = recordingEngine({ failNotifies: 1 });
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.ended({ id: "u1", end: "completed", report: "Done.\nParked: CSV or XLSX?" });
      assert.deepStrictEqual(recorded.notified, []);
      yield* board.request(unit("u2"));
      yield* board.ended({ id: "u2", end: "completed", report: "Done. No parked questions." });
      assert.strictEqual(recorded.notified[0]?.title, "JKLM-595: 1 parked question");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("three parked questions reach the owner as one batched item", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.request(unit("u2"));
      yield* board.ended({
        id: "u1",
        end: "completed",
        report: "Implemented.\nParked questions:\n- CSV or XLSX?\n- Which price list?",
      });
      // u2 still works, so nothing goes out yet.
      assert.deepStrictEqual(recorded.notified, []);
      yield* board.ended({
        id: "u2",
        end: "completed",
        report: "Done.\nParked: Round up or down?",
      });
      assert.strictEqual(recorded.notified.length, 1);
      const [item] = recorded.notified;
      assert.strictEqual(item?.topic, "parked:JKLM-595");
      assert.strictEqual(item?.title, "JKLM-595: 3 parked questions");
      assert.strictEqual(item?.body.split("\n").length, 3);
      assert.include(item?.body ?? "", "Unit u2: Round up or down?");

      // Nothing new parked: no second notification. Answering clears the list.
      yield* board.request(unit("u4"));
      yield* board.ended({ id: "u4", end: "completed", report: "Done. No parked questions." });
      assert.strictEqual(recorded.notified.length, 1);
      yield* answerAll(board);
      yield* board.request(unit("u5"));
      yield* board.ended({ id: "u5", end: "completed", report: "Done.\nParked: Ship Friday?" });
      assert.strictEqual(recorded.notified.length, 2);
      assert.strictEqual(recorded.notified[1]?.title, "JKLM-595: 1 parked question");
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});

describe("sub-sessions of the same name", () => {
  const inBoard = <A, E>(
    run: (
      board: UnitBoard["Service"],
      recorded: ReturnType<typeof recordingEngine>,
    ) => Effect.Effect<A, E>,
  ) => {
    const recorded = recordingEngine();
    return Effect.flatMap(UnitBoard, (board) => run(board, recorded)).pipe(
      Effect.provide(testLayer(recorded)),
    );
  };
  const namesOf = (board: UnitBoard["Service"], ticket = "JKLM-595") =>
    Effect.map(board.board(), (tickets) =>
      tickets.find((entry) => entry.ticket === ticket)?.units.map(({ title }) => title),
    );

  it.effect("the second one gets a number, and each stands on the board", () =>
    inBoard((board, { notified }) =>
      Effect.gen(function* () {
        const first = yield* delegate(board, "Part two");
        assert.deepInclude(first, { name: "Part two", slot: "started" });
        // Asked for again while it works, it is the same one.
        assert.deepStrictEqual(yield* delegate(board, "Part two"), { ...first, slot: "running" });
        const parked = "Done.\nParked: CSV or XLSX?";
        yield* board.ended({ id: first.id, end: "completed", report: parked, threadId: "t1" });

        const second = yield* delegate(board, "Part two");
        assert.deepInclude(second, { name: "Part two (2)", slot: "started" });
        for (const again of ["Part two", "Part two (2)"]) {
          assert.deepStrictEqual(yield* delegate(board, again), { ...second, slot: "running" });
        }
        const alsoParked = "Done.\nParked: Round up?";
        yield* board.ended({ id: second.id, end: "completed", report: alsoParked, threadId: "t2" });
        assert.strictEqual(
          notified.at(-1)?.body,
          "1. Part two: CSV or XLSX?\n2. Part two (2): Round up?",
        );

        assert.strictEqual((yield* delegate(board, "Part two (2)")).name, "Part two (3)");
        assert.deepStrictEqual(yield* namesOf(board), ["Part two", "Part two (2)", "Part two (3)"]);
        const [ticket] = yield* board.board();
        assert.deepStrictEqual(
          ticket?.units.map(({ parked: open, threadId }) => [open, threadId]),
          [
            [["CSV or XLSX?"], "t1"],
            [["Round up?"], "t2"],
            [[], null],
          ],
        );
      }),
    ),
  );

  it.effect("counts within its ticket, whichever chat of it asks, and with a brief alone", () =>
    inBoard((board) =>
      Effect.gen(function* () {
        yield* delegate(board, "Part two");
        const other = yield* delegate(board, "Part two", { coordinator: "after a rollover" });
        assert.deepInclude(other, { name: "Part two (2)", slot: "started" });
        assert.strictEqual(
          (yield* delegate(board, "Part two", { ticket: "ACME-7", coordinator: "c" })).name,
          "Part two",
        );
        const short = yield* delegate(board, undefined, { task: "Do it.\nIn A" });
        const same = yield* delegate(board, undefined, { task: "Do it.\nIn A" });
        assert.deepStrictEqual(same, { ...short, slot: "running" });
        assert.strictEqual(
          (yield* delegate(board, undefined, { task: "Do it.\nIn B" })).name,
          "Do it. (2)",
        );
        assert.deepStrictEqual(yield* namesOf(board), [
          "Part two",
          "Part two (2)",
          "Do it.",
          "Do it. (2)",
        ]);
      }),
    ),
  );

  it.effect("one that never came to a chat is asked for again as itself", () =>
    inBoard((board) =>
      Effect.gen(function* () {
        const first = yield* delegate(board, "Part two");
        yield* board.ended({ id: first.id, end: "failed", report: "It could not start." });
        assert.deepStrictEqual(yield* delegate(board, "Part two"), first);
        assert.deepStrictEqual(yield* namesOf(board), ["Part two"]);
      }),
    ),
  );

  it.effect("a task that ends in the first one's chat never ends the second", () =>
    inBoard((board) =>
      Effect.gen(function* () {
        const first = yield* delegate(board, "Part two");
        const report = "Done.";
        yield* board.ended({ id: first.id, end: "completed", report, threadId: "t1" });
        const second = yield* delegate(board, "Part two");
        const states = Effect.map(board.records(), (units) => units.map(({ state }) => state));
        // The owner gave the first chat the second one's name, and then wrote in it.
        yield* board.ended({ id: second.id, end: "completed", report, threadId: "t1" });
        assert.deepStrictEqual(yield* states, ["ended", "working"]);
        yield* board.threadResumed("t1");
        yield* board.ended({ id: second.id, end: "completed", report, threadId: "t1" });
        assert.deepStrictEqual(yield* states, ["ended", "working"]);
        yield* board.ended({ id: second.id, end: "completed", report, threadId: "t2" });
        assert.deepStrictEqual(yield* states, ["ended", "ended"]);
      }),
    ),
  );

  it.effect("the number is still there where a long name is cut for the chat's title", () =>
    inBoard((board) =>
      Effect.gen(function* () {
        const long =
          "The price list is read from the file and checked line by line before it goes in";
        const first = yield* delegate(board, long);
        yield* board.ended({ id: first.id, end: "completed", report: "Done.", threadId: "t1" });
        const { name } = yield* delegate(board, long);
        assert.match(name, /^The price list .+\.\.\. \(2\)$/u);
        const chat = { parentTitle: "", prompt: "", ordinal: 1, title: name };
        assert.strictEqual(subagentThreadTitle(chat), name);
      }),
    ),
  );
});

/** What the engine reports for a task that ended before its agent wrote anything. */
const silent = (status: "cancelled" | "interrupted" | "failed") =>
  subagentResultForRun({ messages: [], turnItems: [], providerTurns: [] }, {
    id: "run-1",
    status,
    activeAttemptId: null,
  } as never).text;

describe("a unit that was stopped", () => {
  it.effect.each(["cancelled", "interrupted"] as const)(
    "%s before it reported anything, says only that",
    (end) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const board = yield* UnitBoard;
        const text = silent(end);
        assert.include(text, end);
        for (const [id, report] of [
          ["alone", text],
          ["with why", `${text}\n\nNo longer needed.`],
          ["with a model", withExecutedModelNote(text, "claude-opus-5-6", "claude-haiku-5-5")],
          ["unread", null],
        ] as const) {
          yield* board.request({ ...unit(id), worktree: true });
          yield* board.ended({ id, end, report, threadId: `t-${id}` });
          const row = (yield* board.board())[0]!.units.at(-1);
          assert.deepInclude(row, { id, end, report: null, note: "stopped", column: "parked" });
        }
        // Given a new turn, it works, and nothing of the engine's stands beside that.
        yield* board.threadResumed("t-alone");
        const [again] = (yield* board.board())[0]!.units;
        assert.deepInclude(again, { column: "working", note: "working", report: null });
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("keeps the report its agent wrote, also one about the same words", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      for (const [id, report] of [
        ["half", "The import reads the file.\nThe export is not begun."],
        ["log", `The log says it.\n${silent("cancelled")}`],
        ["quote", `${silent("cancelled")} is what the log says.`],
      ] as const) {
        yield* board.request({ ...unit(id), worktree: true });
        yield* board.ended({ id, end: "cancelled", report });
        const line = report.split("\n")[0]!;
        const row = (yield* board.board())[0]!.units.at(-1);
        assert.deepInclude(row, { id, end: "cancelled", report: line, note: line });
      }
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it("one that failed without a word is no report either", () => {
    const base = { working: false, queued: false, merged: false } as const;
    assert.deepStrictEqual(column({ ...base, end: "failed", report: silent("failed") }), {
      column: "parked",
      note: "failed without a report",
    });
  });
});

describe("reconcileWorking", () => {
  it.effect("after a restart a working unit ends as its task did, or frees its folder", () => {
    const recorded = recordingEngine();
    const ended: Array<{ unitId: string; end: string; report: string | null }> = [];
    const task = (title: string, status: string) => ({
      origin: "app_owned",
      threadId: "coordinator",
      title,
      prompt: `Brief for ${title}`,
      status,
      result: `${title} report`,
      childThreadId: `child-${title}`,
    });
    const tasks = [task("Done", "completed"), task("Running", "running")];
    const engine = {
      getThreadRecords: () => Effect.succeed({ subagents: tasks }),
    } as never;
    const idOf = (title: string) =>
      unitIdFor({ parentThreadId: "coordinator", title, task: `Brief for ${title}` });
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      for (const [title, folder] of [
        ["Done", "/a"],
        ["Running", "/b"],
        ["Never delegated", "/c"],
      ] as const) {
        yield* board.request({ ...unit(idOf(title), folder), title });
      }
      // Started after boot: not in the snapshot, so a missing task means nothing yet.
      yield* board.request({ ...unit(idOf("After boot"), "/d"), title: "After boot" });
      yield* reconcileWorking(
        engine,
        new Set([idOf("Done"), idOf("Running"), idOf("Never delegated")]),
      ).pipe(
        Effect.provideService(HarnessSupervisor, {
          onUnitEnded: (input: { unitId: string; end: string; report: string | null }) =>
            Effect.sync(() => {
              ended.push({ unitId: input.unitId, end: input.end, report: input.report });
            }),
        } as never),
      );
      assert.deepStrictEqual(ended, [
        { unitId: idOf("Done"), end: "completed", report: "Done report" },
        {
          unitId: idOf("Never delegated"),
          end: "cancelled",
          report: "It never started: Resolver restarted before it was delegated again.",
        },
      ]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});
