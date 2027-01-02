import type { TestTone } from "@t3tools/client-runtime/harness/test-card";

import { cn } from "~/lib/utils";

import { DOT } from "./CheckBar";

/** Something the owner should know beside their answer: a title with its dot, and one sentence. */
export function TestNotice({
  title,
  detail,
  tone,
}: {
  readonly title: string;
  readonly detail: string | null;
  readonly tone: TestTone;
}) {
  return (
    <div className="flex gap-2.5">
      <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", DOT[tone])} />
      <div className="min-w-0">
        <p className="text-harness-nav font-medium text-label-primary">{title}</p>
        {detail === null ? null : <p className="text-xs text-label-secondary">{detail}</p>}
      </div>
    </div>
  );
}
