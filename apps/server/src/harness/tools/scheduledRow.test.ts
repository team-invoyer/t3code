import { assert, describe, it } from "@effect/vitest";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";

import { NOT_APPROVED, SWITCHED_OFF } from "../scheduled/sealLedger.ts";
import { scheduledRow, scheduledState } from "./scheduledRow.ts";

describe("scheduledState", () => {
  it("shows a task whose text changed after approval as switched off", () => {
    // What SealedTasks.settle writes when an approved task's text no longer matches its seal.
    const edited = { code: "ABC-042", digest: null, note: SWITCHED_OFF };
    assert.strictEqual(scheduledState({ enabled: false }, edited), "switchedOff");
    assert.strictEqual(
      scheduledState({ enabled: true }, { code: "ABC-042", digest: "9c41", note: null }),
      "on",
    );
  });

  it("asks for approval or a task code before a task can run", () => {
    assert.strictEqual(
      scheduledState({ enabled: false }, { code: "ABC-042", digest: null, note: NOT_APPROVED }),
      "waiting",
    );
    assert.strictEqual(scheduledState({ enabled: false }, null), "needsCode");
    assert.strictEqual(
      scheduledState({ enabled: false }, { code: "", digest: null, note: NOT_APPROVED }),
      "needsCode",
    );
  });
});

it("says why a task can't run, whatever the owner approved", () => {
  const says = "Let it run in an existing chat.";
  const row = (over: object) =>
    scheduledRow({ id: "task:1", enabled: true, ...over } as never, null, null);
  assert.strictEqual(row({ blockedByPolicy: says }).cannotRun, says);
  assert.notProperty(row({}), "cannotRun");
});

describe("harnessTaskCode", () => {
  it("accepts task and subtask codes and refuses anything else", () => {
    assert.strictEqual(harnessTaskCode(" abc-042 "), "ABC-042");
    assert.strictEqual(harnessTaskCode("WXYZ-121-2"), "WXYZ-121-2");
    for (const raw of ["", "fix the checkout", "ABC042", "ABC-042 please", "../ABC-1"]) {
      assert.strictEqual(harnessTaskCode(raw), null);
    }
  });
});
