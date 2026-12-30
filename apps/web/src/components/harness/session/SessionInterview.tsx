import { ownerText } from "@t3tools/shared/ownerText";
import type {
  HarnessAskedQuestions,
  HarnessQuestionsList,
} from "@t3tools/contracts/harnessQuestions";
import { T, useGT } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDateTimeTimestamp } from "~/timestampFormat";

type Question = HarnessAskedQuestions["questions"][number];

const answerState = (row: HarnessAskedQuestions, question: Question) => {
  if (row.status === "pending") return "open";
  const answer = row.answers?.[question.id];
  return answer === undefined ? "none" : answer.trim() === "" ? "empty" : "given";
};

/** The session's Interview tab: everything it asked, oldest first. An open question is answered below. */
export function SessionInterview({ list }: { readonly list: HarnessQuestionsList }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const at = (iso: string) => (
    <time dateTime={iso} className="shrink-0 text-2xs leading-4.5 text-label-tertiary">
      {formatDateTimeTimestamp(iso, timestampFormat)}
    </time>
  );
  if (list.rows.length === 0) {
    return (
      <p className="m-auto text-xs text-label-secondary">
        <T>No questions yet</T>
      </p>
    );
  }
  return (
    <div className="flex min-h-0 grow flex-col gap-3 overflow-y-auto px-6 py-5">
      {list.truncated ? (
        <p className="text-xs text-label-secondary">
          <T>Older questions aren't listed.</T>
        </p>
      ) : null}
      <ol aria-label={gt`Questions`} className="flex w-full max-w-xl flex-col gap-3">
        {list.rows.toReversed().flatMap((row) =>
          row.questions.map((question) => {
            const state = answerState(row, question);
            return (
              <li
                key={`${row.requestId} ${question.id}`}
                className="flex shrink-0 flex-col gap-1.5 rounded-harness-card border border-border px-3 py-2.5 text-xs leading-4.5"
                data-harness-question={state}
              >
                <div className="flex gap-3">
                  <p
                    className="min-w-0 grow break-words whitespace-pre-wrap text-label-primary"
                    data-question-text=""
                  >
                    {ownerText(question.question)}
                  </p>
                  {at(row.askedAt)}
                </div>
                <div className="flex gap-3">
                  <p
                    className={cn(
                      "min-w-0 grow break-words whitespace-pre-wrap",
                      state === "given" && "font-medium text-label-primary",
                      state === "open" && "font-medium text-accent-text",
                      (state === "none" || state === "empty") && "text-label-tertiary",
                    )}
                    data-answer={state}
                  >
                    {state === "given"
                      ? // One the agent offered, or the owner's own words.
                        question.options.includes(row.answers![question.id]!)
                        ? ownerText(row.answers![question.id]!)
                        : row.answers![question.id]
                      : state === "open"
                        ? gt`Waiting for your answer`
                        : state === "empty"
                          ? gt`Left empty`
                          : gt`Not answered`}
                  </p>
                  {state !== "given" || row.answeredAt === null ? null : at(row.answeredAt)}
                </div>
              </li>
            );
          }),
        )}
      </ol>
    </div>
  );
}
