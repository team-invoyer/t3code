/**
 * What the agent tested on a ticket, as the script that records tests wrote it. For showing only:
 * an agent writes it, so nothing is merged or put live because of what it says. Only the owner's
 * answer counts, checked against the server's own copy of the question.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "./baseSchemas.ts";

export const HARNESS_TESTS_WS_METHODS = {
  list: "harnessTests.list",
  get: "harnessTests.get",
  changes: "harnessTests.changes",
  answer: "harnessTests.answer",
  takeBack: "harnessTests.takeBack",
} as const;

export const HARNESS_TESTS_RPC_SCOPES = {
  [HARNESS_TESTS_WS_METHODS.list]: AuthOrchestrationReadScope,
  [HARNESS_TESTS_WS_METHODS.get]: AuthOrchestrationReadScope,
  [HARNESS_TESTS_WS_METHODS.changes]: AuthOrchestrationReadScope,
  // It can merge the ticket's pull request.
  [HARNESS_TESTS_WS_METHODS.answer]: AuthAccessWriteScope,
  // Only the owner takes back what they allowed; no agent's tool reaches it.
  [HARNESS_TESTS_WS_METHODS.takeBack]: AuthAccessWriteScope,
} as const;

export const HARNESS_TEST_VERSION = 1;
export const HARNESS_TESTS_MAX = 200;
export const HARNESS_TEST_CHECKS_MAX = 200;
export const HARNESS_TEST_PICTURES_MAX = 40;

/** Both name a folder, so neither can hold a separator or a dot. */
export const HarnessTestTicket = Schema.String.check(
  Schema.isPattern(/^[A-Z]{1,16}-\d{1,9}(?:-\d{1,9})?$/u),
);
export const HarnessTestRun = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u));
/** A picture's own name inside its run's folder. */
export const HarnessTestPictureFile = Schema.String.check(
  Schema.isPattern(/^[\w-][\w.-]{0,199}\.(?:png|jpe?g)$/iu),
);

export const HarnessTestState = Schema.Literals([
  "testing",
  "fixing",
  /** Tested; the owner is asked. */
  "ready",
  "accepted",
  "notRight",
  "live",
  /** Live, and a part of the live check waits for the computer that can do it. */
  "liveOwed",
  "liveBad",
  "stopped",
]);
export type HarnessTestState = typeof HarnessTestState.Type;

export const HarnessTestCheckState = Schema.Literals(["waiting", "testing", "passed", "fixing"]);
export type HarnessTestCheckState = typeof HarnessTestCheckState.Type;

const CheckInBrief = {
  state: HarnessTestCheckState,
  /** How often it was fixed; the script stops at three. */
  tries: Schema.Int,
};

export const HarnessTestCheck = Schema.Struct({
  ...CheckInBrief,
  n: Schema.Int,
  title: Schema.String,
  note: Schema.NullOr(Schema.String),
  picture: Schema.NullOr(HarnessTestPictureFile),
});
export type HarnessTestCheck = typeof HarnessTestCheck.Type;

export const HarnessTestPicture = Schema.Struct({
  file: HarnessTestPictureFile,
  caption: Schema.String,
  /** The same text on the picture before and the one now. */
  pair: Schema.NullOr(Schema.String),
  side: Schema.NullOr(Schema.Literals(["before", "now"])),
});
export type HarnessTestPicture = typeof HarnessTestPicture.Type;

export const HarnessTestLiveResult = Schema.Literals(["good", "owed", "bad"]);
/** What a live step takes that not every computer has. */
export const HarnessTestLiveNeed = Schema.Literals(["signIn", "serverAccess"]);

export const HarnessTestLive = Schema.Struct({
  state: HarnessTestLiveResult,
  /** The computer it was put live or checked from. */
  from: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  owed: Schema.Array(Schema.String),
  at: Schema.NullOr(Schema.String),
});
export type HarnessTestLive = typeof HarnessTestLive.Type;

export const HarnessTestSimulator = Schema.Struct({
  platform: Schema.Literals(["ios", "android"]),
  /** A simulator's UDID or an emulator's name, and what the owner reads for it. */
  device: Schema.String,
  name: Schema.String,
  /** The app's bundle id. */
  app: Schema.String,
});
export type HarnessTestSimulator = typeof HarnessTestSimulator.Type;

/** The review of what the change adds, by somebody who did not write it. */
export const HarnessTestSecurity = Schema.Struct({
  state: Schema.Literals(["clear", "open", "notRun"]),
  by: Schema.NullOr(Schema.Literals(["codex", "claude"])),
  found: Schema.Int,
  fixed: Schema.Int,
  open: Schema.Array(Schema.Struct({ severity: Schema.String, title: Schema.String })),
  /** Holes in packages that were there before the change. */
  known: Schema.Int,
  note: Schema.NullOr(Schema.String),
  /** The commit it looked at, when the record names one. For another than the tested one it says nothing. */
  commit: Schema.optionalKey(Schema.String),
});
export type HarnessTestSecurity = typeof HarnessTestSecurity.Type;

const Brief = {
  title: Schema.String,
  /** The computer that tested, by the name its owner gave it. */
  computer: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  /** The test took from `startedAt` until then. */
  readyAt: Schema.NullOr(Schema.String),
  screen: Schema.Boolean,
  /** It goes live only by the owner's second OK. */
  risky: Schema.Boolean,
  faultsFixed: Schema.Int,
  /** How long the owner's own check takes. */
  minutes: Schema.NullOr(Schema.Int),
  live: Schema.NullOr(HarnessTestLive),
};

/** What a row in the list of tests shows. `HarnessTestRecord` has all of it and more. */
export const HarnessTestBrief = Schema.Struct({
  ...Brief,
  checks: Schema.Array(Schema.Struct(CheckInBrief)),
});
export type HarnessTestBrief = typeof HarnessTestBrief.Type;

/** Every text is an agent's: clients render it as plain text. Null: not written yet. */
export const HarnessTestRecord = Schema.Struct({
  ...Brief,
  repo: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  noScreenReason: Schema.NullOr(Schema.String),
  riskReasons: Schema.Array(Schema.String),
  checks: Schema.Array(HarnessTestCheck),
  pictures: Schema.Array(HarnessTestPicture),
  /** What the owner does, and what they must see. */
  ask: Schema.Array(Schema.Struct({ do: Schema.String, see: Schema.String })),
  /** Only an `http` or `https` address gets here. `account` names the account to use, never a password. */
  address: Schema.NullOr(
    Schema.Struct({ url: Schema.String, account: Schema.NullOr(Schema.String) }),
  ),
  noAddressReason: Schema.NullOr(Schema.String),
  /** A Mac app has a file to install in place of an address. */
  installer: Schema.NullOr(
    Schema.Struct({ file: Schema.String, version: Schema.NullOr(Schema.String) }),
  ),
  /** A phone app has a simulator with the app on it in place of an address. */
  simulator: Schema.NullOr(HarnessTestSimulator),
  decided: Schema.Array(Schema.String),
  notTested: Schema.Array(Schema.String),
  /** Council findings that were not followed. */
  rejected: Schema.Array(Schema.String),
  /** Null, `notRun` and `open` alike: no answer puts it live. */
  security: Schema.NullOr(HarnessTestSecurity),
  goesLive: Schema.NullOr(Schema.String),
  pullRequest: Schema.NullOr(
    Schema.Struct({ number: Schema.Int, url: Schema.NullOr(Schema.String) }),
  ),
  commit: Schema.NullOr(Schema.String),
  tree: Schema.NullOr(Schema.String),
  base: Schema.NullOr(Schema.String),
  liveJob: Schema.NullOr(
    Schema.Struct({
      steps: Schema.Array(Schema.String),
      checks: Schema.Array(Schema.String),
      needs: Schema.Array(HarnessTestLiveNeed),
    }),
  ),
});
export type HarnessTestRecord = typeof HarnessTestRecord.Type;

/** What the first and the second question can be answered with, word for word. */
export const HARNESS_TEST_ANSWERS = {
  putLive: "Works, put it live",
  /** The first OK of a risky test. */
  works: "Works",
  notLiveYet: "Works, not live yet",
  urgent: "Urgent, put it live now",
  /** The only answer with a text of the owner's, and it needs one. */
  notRight: "Not right",
  goLive: "Put it live",
  notYet: "Not yet",
} as const;

const WHEN_ON = /^Works, live when (\S.*) is on$/u;
/** The computer that "Works, live when … is on" waits for. */
export const waitsForComputer = (label: string): string | null => WHEN_ON.exec(label)?.[1] ?? null;

/** `test-ok` asks whether the result is right, `go-live` whether it goes live now. */
export const HarnessTestQuestionKind = Schema.Literals(["test-ok", "go-live"]);
export type HarnessTestQuestionKind = typeof HarnessTestQuestionKind.Type;

/**
 * Whether an answer merges the tested commit at once. A risky one, and one with commands for the
 * live system, takes the second question (`HarnessTestQuestion.second`), which merges it.
 */
export const answerPutsLive = (
  kind: HarnessTestQuestionKind,
  label: string,
  hasSecond: boolean,
): boolean =>
  kind === "go-live"
    ? label === HARNESS_TEST_ANSWERS.goLive
    : !hasSecond &&
      (label === HARNESS_TEST_ANSWERS.putLive || label === HARNESS_TEST_ANSWERS.urgent);

/** The open question about exactly this test's content, from the server's own requests. */
export const HarnessTestQuestion = Schema.Struct({
  kind: HarnessTestQuestionKind,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  askedAt: Schema.String,
  /** As the agent wrote it, with its token. */
  text: Schema.String,
  /**
   * The labels `harnessTests.answer` takes, in the order they are offered. The server decides them
   * at the moment they are read: they change when the computer for live work comes or goes.
   */
  options: Schema.Array(Schema.String),
  /**
   * Set while the computer for live work is off. `onlyThere`: nobody else has access to the live
   * server, so the answer that puts it live from here is not offered. `waits`, on the second
   * question: "Put it live" waits for that computer, as the owner chose before. Without it, it goes
   * live from here at once. A server that has just started says nothing about it yet.
   */
  away: Schema.optionalKey(
    Schema.Struct({
      computer: Schema.String,
      onlyThere: Schema.Boolean,
      waits: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /**
   * A second question follows an OK on this first one, and nothing is merged before its answer:
   * `commands` run on the live system with it, or what the change touches is `risky`.
   */
  second: Schema.optionalKey(Schema.Literals(["commands", "risky"])),
  /**
   * The owner answered with `label` while checks of the pull request ran: the server carries it out
   * by itself once they are green. The question stays open; another answer replaces this one, and
   * `harnessTests.takeBack` ends it.
   */
  held: Schema.optionalKey(Schema.Struct({ label: Schema.String, since: Schema.String })),
  /** Why an answer that was held was not carried out, though the same answer can work now. */
  refused: Schema.optionalKey(Schema.String),
  /** On a second question with commands: the computer that runs them, the ticket's own included. */
  runsOn: Schema.optionalKey(Schema.String),
  /**
   * Why no answer can put it live now, such as "Security review not finished". `options` has none
   * that would.
   */
  noLive: Schema.optionalKey(Schema.String),
});
export type HarnessTestQuestion = typeof HarnessTestQuestion.Type;

/** The live step on the computer for live work, from the server's own books. */
export const HarnessTestLiveStep = Schema.Struct({
  computer: Schema.String,
  state: Schema.Literals([
    /** The owner's OK is there; it goes on by itself as soon as that computer takes it. */
    "waiting",
    "running",
    /** It came to a command nobody allowed, see `stoppedAt`: the ticket's chat asks. */
    "stopped",
    /** It began and went silent: nobody knows whether it ran, and nobody starts it again. */
    "unknown",
    /** It is over and left pictures. How it went says the record's `live`. */
    "done",
  ]),
  since: Schema.String,
  /**
   * Whether that computer gives signs of life. While it waits: it takes the step in a moment, or as
   * soon as it is on. While it runs: how it went shows once it is back. Absent: an older server, or
   * one that started moments ago and can't know it yet.
   */
  on: Schema.optionalKey(Schema.Boolean),
  /** It is merged, and commands of the owner's OK have not all run: "Merged, the commands wait". */
  commands: Schema.optionalKey(Schema.Literal(true)),
  /** With `stopped`: the command nobody allowed, whole, and the allowed ones that ran before it. */
  stoppedAt: Schema.optionalKey(
    Schema.Struct({ command: Schema.String, ran: Schema.Array(Schema.String) }),
  ),
  /** Nothing is merged for it yet, so `harnessTests.takeBack` still keeps it from going live. */
  canTakeBack: Schema.optionalKey(Schema.Literal(true)),
  /**
   * It is merged and its commands still wait, or it stopped among them: `harnessTests.takeBack`
   * keeps the rest from running. Apart from `canTakeBack`, for which an older app says that nothing
   * is merged.
   */
  canStopCommands: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Where the pictures of its check are: a test's record on the computer that did it. They stay
   * there: `harnessTests.get` and the asset route of that computer have them while it is connected.
   */
  pictures: Schema.optionalKey(
    Schema.Struct({
      environmentId: EnvironmentId,
      ticket: HarnessTestTicket,
      run: HarnessTestRun,
    }),
  ),
});
export type HarnessTestLiveStep = typeof HarnessTestLiveStep.Type;

/** Why the owner's OK put nothing live and ended its question: the ticket's chat does its part now. */
export const HarnessTestNotLive = Schema.Struct({
  reason: Schema.Literals(["checks", "commit", "security", "base", "other"]),
  /** One sentence for the owner, such as "Its checks failed." */
  text: Schema.String,
  /** What the chat does about it, such as "The chat asks again." Empty while its chat has stopped. */
  next: Schema.String,
  since: Schema.String,
});
export type HarnessTestNotLive = typeof HarnessTestNotLive.Type;

const Standing = {
  ticket: HarnessTestTicket,
  run: HarnessTestRun,
  /** Null only for a newer record in a state this version does not know. */
  state: Schema.NullOr(HarnessTestState),
  updatedAt: Schema.String,
  /** Another one whenever the record was written again: read `harnessTests.get` then. */
  revision: Schema.String,
  question: Schema.NullOr(HarnessTestQuestion),
  /** Its pull request is merged; told only while the test is not live. */
  merged: Schema.optionalKey(Schema.Literal(true)),
  /**
   * It is merged, and commands on the live system are left that its own chat was to run, or that
   * nobody runs any more. Those run only once the owner answers another question about going live.
   */
  commandsWait: Schema.optionalKey(Schema.Literal(true)),
  /** Until the ticket's next question about a test, or its next test. */
  notLive: Schema.optionalKey(HarnessTestNotLive),
  /**
   * The owner said that it works but does not go live yet, or took their yes back: "Put it live"
   * has the chat ask again. `state` can still be `ready`: that is the chat's word.
   */
  parked: Schema.optionalKey(Schema.Literal(true)),
  /** The owner's last answer about exactly this content, until the next question. */
  answered: Schema.optionalKey(Schema.Struct({ label: Schema.String, at: Schema.String })),
  /** Absent: nothing waits for another computer, and it left no pictures there. */
  liveStep: Schema.optionalKey(HarnessTestLiveStep),
};

/** `record` is null when a newer version wrote it: only its ticket and state are shown then. */
export const HarnessTestRow = Schema.Struct({
  ...Standing,
  record: Schema.NullOr(HarnessTestBrief),
});
export type HarnessTestRow = typeof HarnessTestRow.Type;

export const HarnessTest = Schema.Struct({
  ...Standing,
  record: Schema.NullOr(HarnessTestRecord),
});
export type HarnessTest = typeof HarnessTest.Type;

/** `reset` starts over with every ticket's newest test; otherwise only what changed. */
export const HarnessTestChanges = Schema.Struct({
  reset: Schema.Boolean,
  tests: Schema.Array(HarnessTestRow),
  /** Tickets that have no test any more. */
  gone: Schema.Array(Schema.String),
});
export type HarnessTestChanges = typeof HarnessTestChanges.Type;

export const HarnessTestInput = Schema.Struct({ ticket: HarnessTestTicket, run: HarnessTestRun });
export type HarnessTestInput = typeof HarnessTestInput.Type;

export const HarnessTestAnswerInput = Schema.Struct({
  ...HarnessTestInput.fields,
  requestId: RuntimeRequestId,
  /** One of the question's `options`. */
  label: Schema.String,
  /** What is not right; null with every other answer. */
  text: Schema.NullOr(Schema.String),
});
export type HarnessTestAnswerInput = typeof HarnessTestAnswerInput.Type;

export const HarnessTestAnswerResult = Schema.Struct({
  /** The pull request this answer merged, or found merged at the tested commit; else null. */
  merged: Schema.NullOr(Schema.Struct({ number: Schema.Int, sha: Schema.NullOr(Schema.String) })),
  /** Its checks still run: see the question's `held`. */
  held: Schema.optionalKey(Schema.Literal(true)),
});
export type HarnessTestAnswerResult = typeof HarnessTestAnswerResult.Type;

export const HarnessTestsErrorReason = Schema.Literals([
  "not-found",
  "owner-confirmation-required",
  /** The question was answered or taken back; with `takeBack`: it is too late, or nothing waits. */
  "closed",
  /** The question is about another ticket or another content. */
  "not-this-test",
  /** No such answer, or "Not right" without a text. */
  "invalid",
  /** A risky test takes the second question to go live. */
  "needs-go-live",
  /** The owner has not accepted this content, so there is nothing to put live yet. */
  "needs-test-ok",
  /** The security review is not finished, or a finding is open. */
  "needs-security",
  "base-changed",
  "merge-refused",
  "unexpected",
]);
export type HarnessTestsErrorReason = typeof HarnessTestsErrorReason.Type;

/**
 * `detail` is what the owner reads. After `harnessTests.answer` the question stays as it was, or it
 * ended with it: then the test has `notLive`.
 */
export class HarnessTestsError extends Schema.TaggedError<HarnessTestsError>()(
  "HarnessTestsError",
  { reason: HarnessTestsErrorReason, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export const HarnessTestsRpcs = RpcGroup.make(
  /** Each ticket's newest test, the last changed first. */
  Rpc.make(HARNESS_TESTS_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessTestRow),
    error: HarnessTestsError,
  }),
  Rpc.make(HARNESS_TESTS_WS_METHODS.get, {
    payload: HarnessTestInput,
    success: HarnessTest,
    error: HarnessTestsError,
  }),
  Rpc.make(HARNESS_TESTS_WS_METHODS.changes, {
    payload: Schema.Struct({}),
    success: HarnessTestChanges,
    stream: true,
  }),
  /**
   * The owner's answer. One that puts the test live merges its pull request first, at the tested
   * commit, and closes the question only then.
   */
  Rpc.make(HARNESS_TESTS_WS_METHODS.answer, {
    payload: HarnessTestAnswerInput,
    success: HarnessTestAnswerResult,
    error: HarnessTestsError,
  }),
  /**
   * The owner's "Don't put it live yet" for a test that waits for the computer for live work: its
   * chat hears it. Or for an answer that waits for checks: its question is open again, and nothing
   * is merged. Refused with `closed` when it is too late; `detail` says what already happened.
   */
  Rpc.make(HARNESS_TESTS_WS_METHODS.takeBack, {
    payload: HarnessTestInput,
    success: Schema.Struct({
      /** What the owner should know with it, such as that it is merged already. */
      said: Schema.optionalKey(Schema.String),
    }),
    error: HarnessTestsError,
  }),
);
