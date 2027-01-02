import {
  isAboutLiveList,
  takenBackWords,
  type TestAnswer,
  type TestCard,
} from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestQuestion } from "@t3tools/contracts/harnessTests";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { liveCommandsShownWhole } from "@t3tools/shared/ownerText";

import { cn } from "~/lib/utils";

import { AllowLiveWork, useNotAllowed } from "../live/AllowLiveWork";
import { NamedText } from "../NamedText";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { TONE_TEXT } from "./CheckBar";
import { afterCommands, LiveCommands } from "./LiveCommands";
import type { TakeBack } from "./LiveStepNotice";
import { RemarkField } from "./RemarkField";
import { TestNotice } from "./TestNotice";
import type { TestPlace, TestRun } from "./TestPictures";
import { type SendTestAnswer, useTestAnswer } from "./useTestAnswer";
import { steady } from "~/lib/steadyPresses";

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
    | "answers"
    | "asksAgain"
    | "away"
    | "commands"
    | "goesLive"
    | "held"
    | "into"
    | "refused"
    | "risky"
    | "runsOn"
    | "securityHold"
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
  const refusal = error ?? card.refused;
  // This one of the reasons goes away with one press.
  const notAllowed = useNotAllowed(isAboutLiveList(refusal) ? environmentId : null);
  const [lifted, setLifted] = useState<string | null>(null);
  const isOver = refusal === null || sending !== null;
  const nowLifted = notAllowed !== null ? refusal : isOver ? null : lifted;
  if (nowLifted !== lifted) setLifted(nowLifted);
  const trouble = notAllowed === null && refusal === lifted ? null : refusal;
  const button = (option: TestAnswer) => (
    <HarnessPillButton
      key={option.label}
      {...steady(`${environmentId} ${requestId} ${revision}`)}
      tone={option.main ? "primary" : "outline"}
      className="h-8 justify-center text-harness-nav"
      disabled={answer === null || (option.runsCommands && !liveCommandsShownWhole(card.commands))}
      aria-busy={sending === option.label}
      onClick={() => {
        if (option.needsText) return sayWhatIsWrong();
        const send = () => answer?.(option.label);
        if (option.runsCommands) afterCommands({ environmentId, requestId }, send);
        else send();
      }}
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
      {card.commands.length === 0 ? null : (
        <LiveCommands
          environmentId={environmentId}
          requestId={requestId}
          commands={card.commands}
        />
      )}
      {card.runsOn === null ? null : <p className="text-xs text-label-primary">{card.runsOn}</p>}
      {trouble === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {trouble}
        </p>
      )}
      {notAllowed === null ? null : (
        <AllowLiveWork computer={notAllowed} className="min-h-6.5 self-start px-3" />
      )}
      {card.securityHold === null ? null : (
        <p className={cn("text-xs", TONE_TEXT[card.securityHold.tone])}>{card.securityHold.text}</p>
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
        <RemarkField
          about={`${environmentId} ${requestId} ${revision}`}
          text={text}
          sending={sending !== null}
          onChange={(next) => write({ text: next })}
          onCancel={() => write({ writing: false })}
          onSend={answer === null ? null : () => answer(withWords.label)}
        />
      )}
      {off === null ? null : <p className="text-xs text-warning">{off}</p>}
      <div className="flex items-end justify-end gap-3 empty:hidden">
        {card.into === null && card.goesLive === null ? null : (
          <p className="min-w-0 grow pt-0.5 text-xs wrap-anywhere text-label-secondary">
            {card.into === null ? null : (
              <span className="text-label-primary" data-harness-test-into="">
                <NamedText text={card.into} />
              </span>
            )}
            {card.into === null || card.goesLive === null ? null : " · "}
            {card.goesLive === null ? null : (
              <span>
                <NamedText text={card.goesLive} />
              </span>
            )}
          </p>
        )}
        {beside}
      </div>
    </div>
  );
}
