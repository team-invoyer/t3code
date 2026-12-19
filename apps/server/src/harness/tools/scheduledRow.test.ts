import { assert, describe, it } from "@effect/vitest";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";

import { NOT_APPROVED, SWITCHED_OFF } from "../scheduled/SealedTasks.ts";
import { scheduledState } from "./scheduledRow.ts";

describe("scheduledState", () => {
  it("shows a task whose text changed after approval as switched off", () => {
    // What SealedTasks.settle writes when an approved task's text no longer matches its seal.
    const edited = { code: "KAS-042", digest: null, note: SWITCHED_OFF };
    assert.strictEqual(scheduledState({ enabled: false }, edited), "switchedOff");
    assert.strictEqual(
      scheduledState({ enabled: true }, { code: "KAS-042", digest: "9c41", note: null }),
      "on",
    );
  });

  it("asks for approval or a task code before a task can run", () => {
    assert.strictEqual(
      scheduledState({ enabled: false }, { code: "KAS-042", digest: null, note: NOT_APPROVED }),
      "waiting",
    );
    assert.strictEqual(scheduledState({ enabled: false }, null), "needsCode");
    assert.strictEqual(
      scheduledState({ enabled: false }, { code: "", digest: null, note: NOT_APPROVED }),
      "needsCode",
    );
  });
});

describe("harnessTaskCode", () => {
  it("accepts task and subtask codes and refuses anything else", () => {
    assert.strictEqual(harnessTaskCode(" kas-042 "), "KAS-042");
    assert.strictEqual(harnessTaskCode("NORD-121-2"), "NORD-121-2");
    for (const raw of ["", "fix the checkout", "KAS042", "KAS-042 please", "../KAS-1"]) {
      assert.strictEqual(harnessTaskCode(raw), null);
    }
  });
});
