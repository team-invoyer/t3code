import { afterEach, expect, it, vi } from "vite-plus/test";

import { reviewPrompt } from "./reviewPrompt";

afterEach(() => {
  vi.useRealTimers();
});

// T3 asks from a timer after the tenth finished run; its rating would go to another app.
it("never plans to ask for a rating, however many runs finished", () => {
  vi.useFakeTimers();
  for (let run = 0; run < 20; run += 1) {
    reviewPrompt.threadShown({ runId: `run-${run}`, status: "completed" });
  }
  expect(reviewPrompt.threadListShown()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
