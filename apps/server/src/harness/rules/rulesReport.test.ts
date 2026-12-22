import { assert, describe, it } from "@effect/vitest";

import type { CountedRow } from "../gate/gateLog.ts";
import { OWNER_SECRET } from "../gate/ownerSecrets.ts";
import { ownerHookRefusal, rulesReport } from "./rulesReport.ts";

const DAY = 86_400_000;
const NOW = 100 * DAY;

const row = (extra: Partial<CountedRow>): CountedRow => ({
  hosts: [],
  status: "refused",
  reason: null,
  at: NOW - DAY,
  ...extra,
});
const report = (rows: ReadonlyArray<CountedRow>) =>
  rulesReport(rows, { days: 7, now: NOW, hooksSince: 5 });

describe("ownerHookRefusal", () => {
  it("knows each of the owner's hooks by the start of what it says", () => {
    for (const [said, rule] of [
      ["SIGN-OFF GATE: push blocked.\n\nNo smoke-test PASS.", "signOff"],
      ["PUSH GUARD: push blocked (force).", "pushGuard"],
      ["PR GUARD: could not verify this PR.", "prGuard"],
      ["PRODUCTION SMOKE GATE: production was deployed.", "productionSmoke"],
      ["SMOKE-TEST GATE: the gate script failed to run.", "smokeTest"],
      ["PEST CAP: every parallel test run needs --processes=4.", "pestCap"],
    ] as const) {
      assert.strictEqual(ownerHookRefusal(said)?.rule, rule);
      assert.strictEqual(ownerHookRefusal(`PreToolUse:Bash hook error: ${said}`)?.rule, rule);
      assert.strictEqual(
        ownerHookRefusal(`PreToolUse:mcp__t3-code__x hook error: ${said}`)?.rule,
        rule,
      );
    }
  });

  it("does not take a command that only shows such a text for a refusal", () => {
    for (const output of [
      "Exit code 1\nPUSH GUARD: push blocked (force).",
      "grep: 121: SIGN-OFF GATE: no",
      "hooks/x.py: PEST CAP: every run",
      " SIGN-OFF GATE: indented",
      "PostToolUse:Bash hook error: SIGN-OFF GATE: no",
      "I ran PreToolUse:Bash hook error: SIGN-OFF GATE: no",
      "SIGN-OFF GATES are described here",
      "",
    ])
      assert.isUndefined(ownerHookRefusal(output), output);
  });

  it("keeps the reason on one line, masked before it is cut to 200 characters", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const refusal = ownerHookRefusal(
      `PUSH GUARD: push\n\n  blocked ${"x".repeat(170)} ${secret} ${"y".repeat(300)}`,
    )!;
    assert.isTrue(refusal.reason.startsWith("push blocked xxx"));
    assert.isAtMost(refusal.reason.length, 200);
    assert.notInclude(refusal.reason, "ghp_");
  });
});

describe("rulesReport", () => {
  it("counts by rule what was refused, what the owner was asked, and what they let through", () => {
    const result = report([
      row({ status: "allowed_once", rule: "servers", hosts: ["web1"] }),
      row({ status: "allowed_for_session", rule: "servers", hosts: ["web1"] }),
      // the gate's own doing: neither a question nor the owner's yes
      row({ status: "auto_allowed", rule: "servers", hosts: ["web1"] }),
      row({ status: "auto_allowed", rule: "outside" }),
      row({ status: "denied", rule: "servers", hosts: ["web1"], reason: "not now" }),
      row({ status: "closed", rule: "servers", hosts: ["web1"], reason: "timeout" }),
      row({ rule: "worktree", reason: "no worktrees" }),
      row({ status: "hook_refused", rule: "pestCap", reason: "first", at: NOW - 3 * DAY }),
      row({ status: "hook_refused", rule: "pestCap", reason: "last", at: NOW - 1 }),
    ]);
    assert.deepStrictEqual(result, {
      days: 7,
      refusals: 4,
      hooksSince: 5,
      rows: [
        {
          rule: "pestCap",
          source: "pest_cap.py",
          count: 2,
          asked: 0,
          letThrough: 0,
          lastReason: "last",
          lastAt: NOW - 1,
        },
        {
          rule: "servers",
          source: null,
          count: 1,
          asked: 4,
          letThrough: 2,
          lastReason: "not now",
          lastAt: NOW - DAY,
        },
        {
          rule: "worktree",
          source: null,
          count: 1,
          asked: 0,
          letThrough: 0,
          lastReason: "no worktrees",
          lastAt: NOW - DAY,
        },
      ],
    });
  });

  it("dates the last reason, not a later answer without one", () => {
    const servers = { rule: "servers", hosts: ["web1"] } as const;
    const lastOf = (rows: ReadonlyArray<CountedRow>) =>
      report(rows).rows.map(({ lastReason, lastAt }) => [lastReason, lastAt]);
    const denied = row({ ...servers, status: "denied", reason: "not now", at: NOW - 3 * DAY });
    const allowed = row({ ...servers, status: "allowed_once" });
    const unexplained = row({ ...servers, status: "denied" });
    assert.deepStrictEqual(lastOf([denied, allowed]), [["not now", NOW - 3 * DAY]]);
    assert.deepStrictEqual(lastOf([denied, unexplained]), [["not now", NOW - 3 * DAY]]);
    assert.deepStrictEqual(lastOf([allowed]), [[null, NOW - DAY]]);
  });

  it("leaves out what is older than the days asked for", () => {
    const result = report([row({ rule: "merge", at: NOW - 7 * DAY - 1 })]);
    assert.deepStrictEqual([result.refusals, result.rows], [0, []]);
  });

  it("files lines from before rules were kept, and ignores a rule it does not know", () => {
    const result = report([
      row({ reason: OWNER_SECRET }),
      row({ reason: "This app works on a git branch in the project folder." }),
      row({ status: "denied", hosts: ["web1"] }),
      row({ status: "denied" }),
      row({ status: "hook_refused", rule: "from a newer version" }),
    ]);
    assert.sameMembers(
      result.rows.map(({ rule }) => rule),
      ["secrets", "worktree", "servers", "outside"],
    );
    assert.strictEqual(result.refusals, 4);
  });

  it("cuts a long reason", () => {
    const result = report([row({ rule: "servers", status: "denied", reason: "z".repeat(900) })]);
    assert.lengthOf(result.rows[0]!.lastReason!, 200);
  });
});
