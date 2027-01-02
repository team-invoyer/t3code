import type { TestTone } from "@t3tools/client-runtime/harness/test-card";

export const TONE_TEXT: Record<TestTone, string> = {
  good: "text-adaptive-emerald-700-300",
  warning: "text-warning-foreground",
  now: "text-primary-text",
  bad: "text-danger-foreground",
  plain: "text-foreground-secondary",
};

export const TONE_DOT: Record<TestTone, string> = {
  good: "bg-adaptive-emerald-600-400",
  warning: "bg-warning-foreground",
  now: "bg-primary",
  bad: "bg-danger-foreground",
  plain: "bg-foreground-muted",
};
