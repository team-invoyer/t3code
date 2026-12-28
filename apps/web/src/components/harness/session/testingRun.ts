import type { RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";

export type TestingStepState = "pass" | "asking" | "pending" | "feedback";

export interface TestingStep {
  readonly n: number;
  readonly title: string;
  readonly state: TestingStepState;
  readonly note?: string;
  readonly at: number | null;
  /** The tool call with the last picture of Chrome before the question, and that question. */
  readonly picture?: { readonly itemId: TurnItemId; readonly requestId: RuntimeRequestId };
}

interface OwnerConfirmation {
  readonly state: "asking" | "confirmed" | "declined";
  readonly at: number | null;
}

export interface TestingSignOff extends OwnerConfirmation {
  readonly tree: string;
}

export interface TestingRun {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly ticketCode: string | null;
  /** When the run last asked something. */
  readonly askedAt: number;
  readonly steps: ReadonlyArray<TestingStep>;
  /** The step it last asked: the one being asked, while there is one. */
  readonly lastAsked: number;
  /** When it asked that step; unlike `askedAt`, a sign-off question leaves this alone. */
  readonly stepAskedAt: number;
  /** The owner's `smoke-pass` answer. */
  readonly signOff: TestingSignOff | null;
  /** The owner's `prod-smoke-pass` answer, on a run that checked production. */
  readonly production: OwnerConfirmation | null;
}

// The same tokens and answers the owner's gate (smoke_gate.py) counts.
const STEP_TOKEN = /(?<![\w-])smoke-step\s+([0-9a-f]{8})\s+(\d+)\/(\d+)\b/g;
const PASS_TOKEN = /(?<![\w-])smoke-pass\s+([0-9a-f]{12,40})\b/;
const PRODUCTION_TOKEN = /(?<![\w-])prod-smoke-pass\s+[0-9a-f]{12}\b/;

export function parseStepToken(
  text: string,
): { readonly run: string; readonly n: number; readonly total: number } | null {
  const [match] = text.matchAll(STEP_TOKEN);
  if (match === undefined) return null;
  const n = Number(match[2]);
  const total = Number(match[3]);
  if (n < 1 || total < 1 || n > total || total > 500) return null;
  return { run: match[1]!, n, total };
}

/** What agents put between a token or ticket code and the text after it. */
const LEADING_SEPARATOR = /^[\s·:—–-]+/;

/** `harnessTaskCode`'s pattern, at the start of a title. */
const TITLE_CODE = /^[A-Z]+-\d+(?:-\d+)?\b/;

/** The ticket code a session title starts with, for a session that has no Invoyer link. */
export const codeInTitle = (title: string): string | null => TITLE_CODE.exec(title)?.[0] ?? null;

/** A session title without the ticket code it starts with; INVR-1 starts neither INVR-12 nor INVR-1-3. */
export function titleWithoutCode(title: string, code: string | null): string {
  if (code === null || !title.startsWith(code)) return title;
  const rest = title.slice(code.length);
  return /^(?:\w|-\d)/.test(rest) ? title : rest.replace(LEADING_SEPARATOR, "");
}

const stepTitle = (question: string) =>
  question.replace(STEP_TOKEN, "").replace(LEADING_SEPARATOR, "").split("\n")[0]!.trim();

/** The owner approves one step at a time, so a request naming several steps counts for none. */
function soleStep(row: HarnessAskedQuestions) {
  const asked = row.questions.filter((question) => question.question.search(STEP_TOKEN) !== -1);
  const [question] = asked;
  if (question === undefined || asked.length > 1) return null;
  if ([...question.question.matchAll(STEP_TOKEN)].length > 1) return null;
  const token = parseStepToken(question.question);
  return token === null ? null : { ...token, question };
}

const answeredAt = (row: HarnessAskedQuestions) =>
  row.answeredAt === null ? null : Date.parse(row.answeredAt);

function confirmation(
  row: HarnessAskedQuestions,
  questionId: string,
  yes: string,
): OwnerConfirmation | null {
  if (row.status === "pending") return { state: "asking", at: null };
  const answer = row.answers?.[questionId];
  if (answer === undefined) return null;
  return { state: answer.trim() === yes ? "confirmed" : "declined", at: answeredAt(row) };
}

interface OpenRun {
  readonly id: string;
  row: HarnessAskedQuestions;
  readonly firstStep: number;
  lastAsked: number;
  stepAskedAt: number;
  total: number;
  readonly steps: Map<number, TestingStep>;
  signOff: TestingSignOff | null;
  production: OwnerConfirmation | null;
}

function askStep(
  run: OpenRun,
  row: HarnessAskedQuestions,
  n: number,
  question: { id: string; question: string },
) {
  const asked = {
    n,
    title: stepTitle(question.question),
    ...(row.pictureItemId === undefined
      ? {}
      : { picture: { itemId: row.pictureItemId, requestId: row.requestId } }),
  };
  const answer = row.answers?.[question.id]?.trim();
  if (row.status === "pending") {
    run.steps.set(n, { ...asked, state: "asking", at: null });
  } else if (answer === undefined) {
    // Closed without an answer: the owner's last answer to this step still stands.
    if (!run.steps.has(n)) run.steps.set(n, { ...asked, state: "pending", at: null });
  } else if (answer === "") {
    run.steps.set(n, { ...asked, state: "pending", at: null });
  } else {
    run.steps.set(n, {
      ...asked,
      state: answer === "Pass" ? "pass" : "feedback",
      ...(answer === "Pass" || answer === "Feedback" ? {} : { note: answer }),
      at: answeredAt(row),
    });
  }
}

/** With older questions cut off, only a run asked in full or in order from its first step is whole. */
const isWhole = (run: OpenRun) =>
  run.steps.size === run.total ||
  (run.firstStep === 1 && Math.max(...run.steps.keys()) === run.steps.size);

/**
 * Every testing run in `rows` (newest first, as the server lists them), newest run first. A run is
 * one session's `smoke-step <run> <n>/<N>` questions; asking a step again replaces its answer.
 * `truncated` says older questions exist, and leaves out the runs they belong to.
 */
export function testingRuns(
  rows: ReadonlyArray<HarnessAskedQuestions>,
  truncated = false,
): ReadonlyArray<TestingRun> {
  const runs = new Map<string, OpenRun>();
  /** The run each session last asked a step of: its sign-off questions name no run. */
  const lastRun = new Map<ThreadId, OpenRun>();
  for (const row of rows.toReversed()) {
    const step = soleStep(row);
    if (step !== null) {
      const key = `${row.threadId}\n${step.run}`;
      const run = runs.get(key) ?? {
        id: step.run,
        row,
        firstStep: step.n,
        lastAsked: step.n,
        stepAskedAt: 0,
        total: 0,
        steps: new Map(),
        signOff: null,
        production: null,
      };
      run.total = Math.max(run.total, step.total);
      run.lastAsked = step.n;
      run.stepAskedAt = Date.parse(row.askedAt);
      askStep(run, row, step.n, step.question);
      // A step asked again means the work changed after the sign-off.
      run.signOff = null;
      run.production = null;
      run.row = row;
      runs.set(key, run);
      lastRun.set(row.threadId, run);
    }
    const run = lastRun.get(row.threadId);
    if (run === undefined) continue;
    for (const { id, question } of row.questions) {
      const tree = PASS_TOKEN.exec(question)?.[1];
      if (tree !== undefined && run.production === null) {
        const answer = confirmation(row, id, "Yes, PASS");
        run.signOff =
          answer !== null ? { tree, ...answer } : run.signOff?.tree === tree ? run.signOff : null;
        run.row = row;
      }
      if (PRODUCTION_TOKEN.test(question) && run.signOff === null) {
        run.production = confirmation(row, id, "Yes, prod PASS") ?? run.production;
        run.row = row;
      }
    }
  }
  return [...runs.values()]
    .filter((run) => !truncated || isWhole(run))
    .map((run) => ({
      id: run.id,
      threadId: run.row.threadId,
      threadTitle: run.row.threadTitle,
      ticketCode: run.row.ticketCode,
      askedAt: Date.parse(run.row.askedAt),
      steps: Array.from(
        { length: run.total },
        (_, index): TestingStep =>
          run.steps.get(index + 1) ?? { n: index + 1, title: "", state: "pending", at: null },
      ),
      lastAsked: run.lastAsked,
      stepAskedAt: run.stepAskedAt,
      signOff: run.signOff,
      production: run.production,
    }))
    .toSorted((a, b) => b.askedAt - a.askedAt);
}
