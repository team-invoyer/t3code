import {
  takenBackWords,
  type TestAnswer,
  type TestCard,
} from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestQuestion } from "@t3tools/contracts/harnessTests";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { HarnessPillButton } from "../session/HarnessPillButton";
import type { TakeBack } from "./LiveStepNotice";
import { TestNotice } from "./TestNotice";
import type { TestPlace, TestRun } from "./TestPictures";
import { type SendTestAnswer, useTestAnswer } from "./useTestAnswer";

/** Side by side while every label fits whole, else in more rows. */
const ANSWERS = "flex flex-wrap gap-2 *:w-auto *:max-w-full *:min-w-max *:grow *:basis-0";

/**
 * The question's options as buttons; each only calls `harnessTests.answer`. A refused answer says
 * why and leaves the buttons.
 */
export function TestAnswers({
  environmentId,
  test: { ticket, run, revision },
  question: { requestId },
  card,
  send,
  takeBack,
  off,
  place,
  beside,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: TestRun & Pick<HarnessTest, "revision">;
  readonly question: Pick<HarnessTestQuestion, "requestId">;
  readonly card: Pick<
    TestCard,
    "answers" | "away" | "goesLive" | "risky" | "asksAgain" | "held" | "refused" | "runsOn"
  >;
  readonly send: SendTestAnswer | null;
  /** For a yes that waits for checks; null while it can't be done. */
  readonly takeBack: TakeBack | null;
  /** Why no answer can be given now. */
  readonly off: string | null;
  readonly place: TestPlace;
  /** Stands at the end of the last line. */
  readonly beside: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    answer,
    error,
    isKept,
    sending,
    takeBack: takeItBack,
    takenBack,
    text,
    write,
    writing,
  } = useTestAnswer({ environmentId, ticket, run, requestId }, revision, send, takeBack);
  // While the owner writes, the checks can end: a yes that waits for them must not count any more.
  const sayWhatIsWrong = () => {
    write({ writing: true });
    if (card.held !== null || isKept) takeItBack?.();
  };
  const trouble = error ?? card.refused;
  const button = (option: TestAnswer) => (
    <HarnessPillButton
      key={option.label}
      tone={option.main ? "primary" : "outline"}
      className="h-8 justify-center text-harness-nav"
      disabled={answer === null}
      aria-busy={sending === option.label}
      onClick={() => (option.needsText ? sayWhatIsWrong() : answer?.(option.label))}
    >
      {option.text}
    </HarnessPillButton>
  );
  const withWords = writing ? card.answers.find(({ needsText }) => needsText) : undefined;
  return (
    <div className="flex flex-col gap-2" data-harness-test-answers={requestId}>
      {card.away === null ? null : (
        <div className="pb-1">
          <TestNotice {...card.away} tone="warning" />
        </div>
      )}
      {card.held === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-1">
          <div className="min-w-0 grow basis-60">
            <TestNotice {...card.held} tone="now" />
          </div>
          <HarnessPillButton
            className="h-6.5 px-3"
            disabled={takeItBack === null}
            onClick={() => takeItBack?.()}
          >
            {gt`Don't put it live yet`}
          </HarnessPillButton>
        </div>
      )}
      {takenBack === null || card.held !== null ? null : (
        <div className="pb-1" role="status">
          <TestNotice {...takenBackWords(takenBack.said, m)} tone="plain" />
        </div>
      )}
      {card.risky === null ? null : <p className="text-xs text-warning">{card.risky}</p>}
      {card.asksAgain === null ? null : (
        <p className="text-xs text-label-primary">{card.asksAgain}</p>
      )}
      {card.runsOn === null ? null : <p className="text-xs text-label-primary">{card.runsOn}</p>}
      {trouble === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {trouble}
        </p>
      )}
      {withWords === undefined && place === "chat" ? (
        // In a chat height is dear: all of them in one row while they fit.
        <div className={ANSWERS}>{card.answers.map(button)}</div>
      ) : withWords === undefined ? (
        <>
          {card.answers.filter(({ main }) => main).map(button)}
          <div className={ANSWERS}>{card.answers.filter(({ main }) => !main).map(button)}</div>
        </>
      ) : (
        <>
          <textarea
            autoFocus
            className="min-h-20 resize-y rounded-lg border border-input bg-card px-2.5 py-2 text-harness-nav leading-4.5 text-label-primary outline-none placeholder:text-label-tertiary focus:border-primary focus:ring-3 focus:ring-accent-subtle focus:ring-inset"
            aria-label={gt`What is not right`}
            placeholder={gt`What did you see, and what did you expect?`}
            value={text}
            disabled={sending !== null}
            onChange={(event) => write({ text: event.target.value })}
          />
          <div className="flex gap-2">
            <HarnessPillButton
              className="h-8 grow basis-0 justify-center text-harness-nav"
              disabled={sending !== null}
              onClick={() => write({ writing: false })}
            >
              {gt`Cancel`}
            </HarnessPillButton>
            <HarnessPillButton
              tone="primary"
              className="h-8 grow basis-0 justify-center text-harness-nav"
              disabled={answer === null || text.trim() === ""}
              aria-busy={sending !== null}
              onClick={() => answer?.(withWords.label)}
            >
              {gt({ context: "verb, sends what is not right" })`Send`}
            </HarnessPillButton>
          </div>
        </>
      )}
      {off === null ? null : <p className="text-xs text-warning">{off}</p>}
      <div className="flex items-end justify-end gap-3 empty:hidden">
        {card.goesLive === null ? null : (
          <p className="min-w-0 grow pt-0.5 text-xs text-label-secondary">{card.goesLive}</p>
        )}
        {beside}
      </div>
    </div>
  );
}
