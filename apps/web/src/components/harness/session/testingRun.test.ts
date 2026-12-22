import { describe, expect, it } from "vite-plus/test";

import { parseStepToken, sessionTestingRun, type AnsweredRequest } from "./testingRun";

const ask = (requestId: string, askedAt: number, question: string) => ({
  requestId,
  askedAt,
  questions: [{ id: question, question }],
});
const answered = (id: string, question: string, answer: string, at: number): AnsweredRequest => ({
  id,
  status: "resolved",
  resolvedAt: at,
  answers: { [question]: answer },
});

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
  });
});

describe("sessionTestingRun", () => {
  it("is null without a testing question", () => {
    expect(sessionTestingRun([ask("r1", 1, "Start coding?")], [])).toBeNull();
  });

  it("keeps the latest run, the latest answer per step and the sign-off", () => {
    const old = "smoke-step aaaaaaaa 1/1 Old step";
    const s1 = "smoke-step 3f9a2c1e 1/3 Cart opens";
    const s2 = "smoke-step 3f9a2c1e 2/3 VAT line";
    const s2again = "smoke-step 3f9a2c1e 2/3 VAT line, rerun";
    const s3 = "smoke-step 3f9a2c1e 3/3 Invoice PDF";
    const passQ = "smoke-pass 8c41e02ab · 3/3 Pass";
    const run = sessionTestingRun(
      [
        ask("r0", 1, old),
        ask("r1", 2, s1),
        ask("r2", 3, s2),
        ask("r3", 5, s3),
        ask("r4", 4, s2again),
        ask("r5", 6, passQ),
      ],
      [
        answered("r0", old, "Pass", 1),
        answered("r1", s1, "Pass", 10),
        answered("r2", s2, "Pass", 11),
        answered("r4", s2again, "VAT cut off at 375 px", 12),
        { id: "r3", status: "pending", resolvedAt: null },
        answered("r5", passQ, "Yes, PASS", 14),
      ],
    );
    expect(run?.id).toBe("3f9a2c1e");
    expect(run?.steps).toEqual([
      { n: 1, title: "Cart opens", state: "pass", at: 10 },
      { n: 2, title: "VAT line, rerun", state: "feedback", note: "VAT cut off at 375 px", at: 12 },
      { n: 3, title: "Invoice PDF", state: "asking", at: null },
    ]);
    expect(run?.signOff).toEqual({ tree: "8c41e02ab", state: "confirmed", at: 14 });
  });

  it("keeps the run confirmed when a production check is answered after it", () => {
    const step = "smoke-step 3f9a2c1e 1/1 Cart opens";
    const passQ = "smoke-pass 8c41e02ab · 1/1 Pass";
    const prodQ = "prod-smoke-pass 5d7e9f1a · home and checkout load";
    const run = sessionTestingRun(
      [ask("r1", 1, step), ask("r2", 2, passQ), ask("r3", 3, prodQ)],
      [
        answered("r1", step, "Pass", 10),
        answered("r2", passQ, "Yes, PASS", 11),
        answered("r3", prodQ, "Yes, prod PASS", 12),
      ],
    );
    expect(run?.signOff).toEqual({ tree: "8c41e02ab", state: "confirmed", at: 11 });
  });

  it("lists steps not asked yet as pending", () => {
    const s1 = "smoke-step 3f9a2c1e 1/2 Cart opens";
    const run = sessionTestingRun([ask("r1", 1, s1)], [answered("r1", s1, "Feedback", 2)]);
    expect(run?.steps).toEqual([
      { n: 1, title: "Cart opens", state: "feedback", at: 2 },
      { n: 2, title: "", state: "pending", at: null },
    ]);
    expect(run?.signOff).toBeNull();
  });
});
