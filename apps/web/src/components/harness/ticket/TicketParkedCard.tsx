import { ownerText } from "@t3tools/shared/ownerText";
import type { ParkedQuestion } from "@t3tools/client-runtime/harness/ticket-detail";
import type { HarnessParkedAnswer } from "@t3tools/contracts/harnessUnits";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { steady } from "~/lib/steadyPresses";

export type AnswerOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/**
 * One question at a time; nothing leaves until the last one is answered or skipped, then every
 * answer goes to the coordinator in one message.
 */
export function TicketParkedCard(props: {
  readonly questions: ReadonlyArray<ParkedQuestion>;
  /** Null while the ticket has no coordinator to send answers to. */
  readonly onSubmit:
    | ((answers: ReadonlyArray<HarnessParkedAnswer>) => Promise<AnswerOutcome>)
    | null;
  /** Why no answer can be sent now, e.g. the ticket's computer is not connected. */
  readonly writesOff?: string | null | undefined;
}) {
  const gt = useGT();
  const [answers, setAnswers] = useState<ReadonlyArray<HarnessParkedAnswer>>([]);
  const [draft, setDraft] = useState("");
  const [state, setState] = useState<
    { kind: "open" } | { kind: "sending" } | { kind: "sent" } | { kind: "failed"; message: string }
  >({ kind: "open" });
  const total = props.questions.length;
  const index = Math.min(answers.length, total - 1);
  const current = props.questions[index];

  if (state.kind === "sent") {
    return (
      <T>
        <p
          className="mt-4 rounded-harness-card border border-border p-3 text-xs text-success"
          role="status"
        >
          Answers sent ✓
        </p>
      </T>
    );
  }
  if (current === undefined) return null;

  const record = (answer: string | null) => {
    const next = [...answers, { unit: current.unit, question: current.question, answer }];
    setDraft("");
    if (next.length < total) {
      setAnswers(next);
      return;
    }
    setAnswers(next);
    if (props.onSubmit === null) return;
    setState({ kind: "sending" });
    void props.onSubmit(next).then((outcome) => {
      if (outcome.ok) {
        setState({ kind: "sent" });
        return;
      }
      // The last answer stays on screen so a retry sends the same batch.
      setAnswers(next.slice(0, -1));
      setDraft(answer ?? "");
      setState({ kind: "failed", message: outcome.message });
    });
  };
  const last = answers.length === total - 1;
  const sending = state.kind === "sending";
  const off = props.writesOff ?? null;
  const disabled = props.onSubmit === null || off !== null || sending;

  return (
    <section className="flex flex-col gap-2 pt-4" aria-label={gt`Parked questions`}>
      <div className="flex items-baseline gap-2">
        <T>
          <h2 className="text-harness-nav leading-4 font-semibold text-label-primary">
            Parked questions
          </h2>
        </T>
        {total === 1 ? null : (
          <p className="text-xs text-label-secondary">{gt`${{ position: index + 1 }} of ${{ total }}`}</p>
        )}
      </div>
      <div className="flex flex-col gap-1.5 rounded-harness-card border border-border p-3">
        {current.unitTitle === null ? null : (
          <span className="self-start rounded-md bg-secondary px-1.5 text-2xs font-medium text-label-secondary">
            {current.unitTitle}
          </span>
        )}
        <p
          className="text-harness-nav leading-4.5 font-semibold text-label-primary"
          data-parked-question=""
        >
          {ownerText(current.question)}
        </p>
        <textarea
          className="min-h-14 resize-y rounded-harness-row border border-border bg-card px-2.5 py-1.5 text-xs text-label-primary outline-none placeholder:text-label-tertiary focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset"
          aria-label={gt`Your answer`}
          placeholder={gt`Your answer`}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex items-center gap-2 pt-1">
          <p
            className="grow text-xs text-label-secondary"
            role={state.kind === "failed" ? "alert" : undefined}
          >
            {state.kind === "failed"
              ? gt`Not sent: ${{ reason: state.message }}`
              : off ||
                (props.onSubmit === null ? gt`No chat yet. Answer there once it starts.` : null)}
          </p>
          <button
            type="button"
            {...steady(current.question)}
            className="h-6 cursor-pointer rounded-xl border border-input px-2.5 text-xs font-medium text-label-primary disabled:cursor-default disabled:opacity-55"
            disabled={disabled}
            onClick={() => record(null)}
          >
            {gt({ context: "skip a parked question" })`Skip`}
          </button>
          <button
            type="button"
            {...steady(current.question)}
            className="h-6 cursor-pointer rounded-xl bg-primary px-2.5 text-xs font-medium text-card disabled:cursor-default disabled:opacity-55"
            disabled={disabled || draft.trim() === ""}
            onClick={() => record(draft.trim())}
          >
            {sending ? gt`Sending…` : last ? gt`Answer · send` : gt`Answer · next`}
          </button>
        </div>
      </div>
    </section>
  );
}
