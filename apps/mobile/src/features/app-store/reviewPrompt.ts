import type { createReviewPrompt } from "@t3tools/client-runtime/app-store";

/** Resolver is in no store, so it never asks for a rating. */
export const reviewPrompt: ReturnType<typeof createReviewPrompt> = {
  threadShown: () => {},
  threadListShown: () => undefined,
};
