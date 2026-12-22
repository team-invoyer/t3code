import type { SmokeStepState } from "../smoke/smokeData";

/** One AskUserQuestion the agent put to the owner, as the thread's user_input_request item. */
export interface AskedQuestions {
  readonly requestId: string;
  readonly askedAt: number;
  readonly questions: ReadonlyArray<{ readonly id: string; readonly question: string }>;
}

/** The thread's runtime request behind an asked item, carrying the owner's answers. */
export interface AnsweredRequest {
  readonly id: string;
  readonly status: "pending" | "resolved" | "expired" | "cancelled";
  readonly resolvedAt: number | null;
  readonly answers?: { readonly [question: string]: unknown } | undefined;
}

export interface TestingStep {
  readonly n: number;
  readonly title: string;
  readonly state: SmokeStepState;
  readonly note?: string;
  readonly at: number | null;
}

export interface TestingSignOff {
  readonly tree: string;
  readonly state: "asking" | "confirmed" | "declined";
  readonly at: number | null;
}

export interface TestingRun {
  readonly id: string;
  readonly steps: ReadonlyArray<TestingStep>;
  readonly signOff: TestingSignOff | null;
}

const STEP_TOKEN = /\bsmoke-step ([0-9a-f]{8}) (\d+)\/(\d+)\b/;
// `prod-smoke-pass` signs off a deploy, not this run.
const PASS_TOKEN = /(?<![\w-])smoke-pass ([0-9a-f]{7,64})\b/;

export function parseStepToken(
  text: string,
): { readonly run: string; readonly n: number; readonly total: number } | null {
  const match = STEP_TOKEN.exec(text);
  if (match === null) return null;
  const n = Number(match[2]);
  const total = Number(match[3]);
  if (n < 1 || total < 1 || n > total || total > 500) return null;
  return { run: match[1]!, n, total };
}

const answerText = (answer: unknown) =>
  (Array.isArray(answer) ? answer.join(", ") : typeof answer === "string" ? answer : "").trim();

const stepTitle = (question: string) =>
  question
    .replace(STEP_TOKEN, "")
    .replace(/^[\s·:–-]+/, "")
    .split("\n")[0]!
    .trim();

/**
 * The thread's latest testing run, read from the owner's answers to `smoke-step <run> <n>/<N>`
 * questions; a rerun of a step replaces its earlier answer. Null when the thread asked none.
 */
export function sessionTestingRun(
  asked: ReadonlyArray<AskedQuestions>,
  requests: ReadonlyArray<AnsweredRequest>,
): TestingRun | null {
  const byId = new Map(requests.map((request) => [request.id, request]));
  const ordered = asked.toSorted((a, b) => a.askedAt - b.askedAt);
  const answerOf = (item: AskedQuestions, questionId: string) => {
    const request = byId.get(item.requestId);
    if (request === undefined || request.status === "pending") {
      return { state: "asking" as const, text: "", at: null };
    }
    if (request.status !== "resolved") return { state: "unanswered" as const, text: "", at: null };
    return {
      state: "answered" as const,
      text: answerText(request.answers?.[questionId]),
      at: request.resolvedAt,
    };
  };

  let runId: string | null = null;
  let total = 0;
  for (const item of ordered) {
    for (const question of item.questions) {
      const token = parseStepToken(question.question);
      if (token !== null) {
        runId = token.run;
        total = token.total;
      }
    }
  }
  if (runId === null) return null;

  const latest = new Map<number, TestingStep>();
  let runStart = Infinity;
  let signOff: TestingSignOff | null = null;
  for (const item of ordered) {
    for (const question of item.questions) {
      const token = parseStepToken(question.question);
      if (token !== null && token.run === runId) {
        runStart = Math.min(runStart, item.askedAt);
        if (token.n > total) continue;
        const answer = answerOf(item, question.id);
        const title = stepTitle(question.question);
        const pass = /^pass\b/i.test(answer.text);
        latest.set(token.n, {
          n: token.n,
          title,
          at: answer.at,
          ...(answer.state === "asking"
            ? { state: "asking" }
            : answer.state === "unanswered" || answer.text === ""
              ? { state: "pending" }
              : pass
                ? { state: "pass" }
                : {
                    state: "feedback",
                    ...(/^feedback$/i.test(answer.text) ? {} : { note: answer.text }),
                  }),
        });
        continue;
      }
      const pass = PASS_TOKEN.exec(question.question);
      if (pass === null || item.askedAt < runStart) continue;
      const answer = answerOf(item, question.id);
      if (answer.state === "unanswered") continue;
      signOff = {
        tree: pass[1]!,
        at: answer.at,
        state:
          answer.state === "asking"
            ? "asking"
            : /^yes, pass\b/i.test(answer.text)
              ? "confirmed"
              : "declined",
      };
    }
  }

  const steps = Array.from(
    { length: total },
    (_, index): TestingStep =>
      latest.get(index + 1) ?? { n: index + 1, title: "", state: "pending", at: null },
  );
  return { id: runId, steps, signOff };
}
