import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestCheck, HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { CheckIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { TestPicture } from "./TestPictures";

function CheckMark({ state }: Pick<HarnessTestCheck, "state">): ReactNode {
  if (state === "passed") {
    return <CheckIcon aria-hidden className="size-4 shrink-0 text-success" strokeWidth={2.4} />;
  }
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
      <span
        className={cn(
          "size-2.5 rounded-full",
          state === "testing"
            ? "bg-primary"
            : state === "fixing"
              ? "bg-warning"
              : "border border-input",
        )}
      />
    </span>
  );
}

/** Paper T2: what the agent sees and checks, while it tests or fixes. Nothing here is a button. */
export function TestProgress({
  environmentId,
  now,
  card,
  checks,
}: {
  readonly environmentId: EnvironmentId;
  readonly now: HarnessTestRow;
  readonly card: Pick<TestCard, "latest">;
  readonly checks: NonNullable<TestCard["checks"]>;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [large, setLarge] = useState<string | null>(null);
  const time = formatShortTimestamp(new Date(now.updatedAt).toISOString(), timestampFormat);
  const seen = gt`What I see right now · ${{ time }}`;
  const words: Record<HarnessTestCheck["state"], string> = {
    passed: gt({ context: "state of one check of a test" })`Passed`,
    testing: gt({ context: "state of one check of a test" })`Being tested`,
    fixing: gt({ context: "state of one check of a test" })`Being fixed`,
    waiting: gt({ context: "state of one check of a test" })`Not tested yet`,
  };
  return (
    <div className="flex min-h-0 grow gap-6 overflow-y-auto px-6 py-5 @max-[56rem]/test:flex-col">
      <div className="flex min-w-0 grow flex-col gap-2">
        {card.latest === null ? (
          <p className="flex min-h-40 grow items-center justify-center rounded-harness-card border border-border bg-muted text-xs text-label-secondary">
            <T>No picture yet.</T>
          </p>
        ) : (
          <>
            <TestPicture
              environmentId={environmentId}
              test={now}
              file={card.latest}
              caption={seen}
              className="min-h-0 grow basis-0 @max-[56rem]/test:h-80 @max-[56rem]/test:basis-auto"
              onOpen={setLarge}
            />
            <p className="shrink-0 text-xs text-label-secondary">{seen}</p>
          </>
        )}
      </div>
      <section
        aria-label={gt`What I check`}
        className="flex w-85 shrink-0 flex-col @max-[56rem]/test:w-full"
      >
        <ol className="flex flex-col">
          {checks.map(({ n, note, state, title }) => (
            <li
              key={n}
              className="flex gap-2.5 border-b border-border py-2.75 first:pt-0 last:border-b-0"
              data-harness-test-check={state}
            >
              <CheckMark state={state} />
              <div className="flex min-w-0 flex-col gap-0.75">
                <p
                  className={cn(
                    "text-harness-nav",
                    state === "waiting" ? "text-label-secondary" : "text-label-primary",
                    (state === "fixing" || state === "testing") && "font-semibold",
                  )}
                >
                  {title}
                  <span className="sr-only">, {words[state]}</span>
                </p>
                {note === null ? null : (
                  <p
                    className={cn(
                      "text-xs",
                      state === "fixing" ? "text-warning" : "text-label-secondary",
                    )}
                  >
                    {note}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </section>
      {large === null ? null : (
        <ExpandedImageDialog
          preview={{ images: [{ src: large, name: seen }], index: 0 }}
          onClose={() => setLarge(null)}
        />
      )}
    </div>
  );
}
