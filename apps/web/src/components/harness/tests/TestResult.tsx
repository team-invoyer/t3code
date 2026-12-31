import type { TestCard, TestOpen } from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestSimulator } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { NamedText } from "../NamedText";
import { MoreBelow } from "../MoreBelow";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { useMoreBelow } from "../useMoreBelow";
import { TestAnswers } from "./TestAnswers";
import { LivePictures } from "./LivePictures";
import { LiveStepNotice, type TakeBack } from "./LiveStepNotice";
import { TestPictures, type TestPlace } from "./TestPictures";
import { type SimulatorPanel, useOpenSimulator } from "./useOpenSimulator";
import type { SendTestAnswer } from "./useTestAnswer";

export interface TestActions {
  /** Null while no answer can be given; `off` then says why. */
  readonly send: SendTestAnswer | null;
  /** Keeps a test that waits, for another computer or for checks, from going live; null while it can't be done. */
  readonly takeBack: TakeBack | null;
  readonly off: string | null;
  /** The device panel of the chat that asks; null where there is none. */
  readonly simulator: SimulatorPanel | null;
  /** Leads to the ticket's chat; null in it, and without one. */
  readonly openChat: (() => void) | null;
  /** Writes into the message box of the ticket's chat; null without one. */
  readonly toChat: ((text: string) => void) | null;
  /** What the ticket's chat offers for a test that works and is not live yet. */
  readonly goOn: ReactNode;
  /** The button that has the chat ask about the command its live step stopped at. */
  readonly askAgain: ReactNode;
}

function OpenSimulator({
  threadId,
  simulator,
  label,
  panel,
}: {
  readonly threadId: ThreadId;
  readonly simulator: HarnessTestSimulator;
  readonly label: string;
  readonly panel: SimulatorPanel;
}) {
  const gt = useGT();
  const { busy, error, press } = useOpenSimulator(threadId, simulator, panel);
  return (
    <>
      <HarnessPillButton className="h-6.5 px-3" disabled={busy} aria-busy={busy} onClick={press}>
        {busy ? gt`Starting…` : label}
      </HarnessPillButton>
      <p className="w-full text-xs text-label-secondary">{simulator.name}</p>
      {error === null ? null : (
        <p className="w-full text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Where the owner looks for themselves. */
function Open({
  open,
  threadId,
  panel,
  place,
}: {
  readonly place: TestPlace;
  readonly open: TestOpen;
  readonly threadId: ThreadId | null;
  readonly panel: SimulatorPanel | null;
}): ReactNode {
  const gt = useGT();
  switch (open.kind) {
    case "page":
      return (
        <>
          {open.account === null ? null : (
            <p
              className={cn(
                "text-xs text-label-secondary",
                place === "page" ? "order-last w-full" : "min-w-0",
              )}
            >
              {open.account}
            </p>
          )}
          <a
            href={open.url}
            target="_blank"
            rel="noreferrer"
            // The whole name of the host: its end says whose it is.
            className="flex min-h-6.5 max-w-full items-center rounded-2xl border border-input bg-card px-3 py-1 text-xs font-medium wrap-anywhere text-label-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {open.label}
          </a>
        </>
      );
    case "simulator":
      // It opens beside the chat that asks.
      return threadId === null || panel === null ? null : (
        <OpenSimulator
          threadId={threadId}
          simulator={open.simulator}
          label={open.label}
          panel={panel}
        />
      );
    case "installer":
      return (
        <p className="w-full text-xs wrap-anywhere text-label-secondary">
          {open.version === null
            ? gt`Install ${{ file: open.file }}`
            : gt`Install version ${{ version: open.version }}: ${{ file: open.file }}`}
        </p>
      );
    case "none":
      return (
        <p className="w-full text-xs wrap-anywhere text-label-secondary">
          <NamedText text={open.reason} />
        </p>
      );
  }
}

/**
 * Paper T3: the pictures, what the owner checks, and their answer. Where it is narrow, in one column
 * with the lines to check on top: they and the answers stay in sight, and the pictures give way.
 */
export function TestResult({
  environmentId,
  test,
  card,
  place,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTest;
  readonly card: TestCard;
  readonly place: TestPlace;
  readonly actions: TestActions;
}) {
  const gt = useGT();
  const { question } = test;
  const { check, remarks } = card;
  const isPage = place === "page";
  const { more, watch, goOn } = useMoreBelow();
  return (
    <div
      ref={watch}
      className={cn(
        "flex min-h-0 grow gap-7 overflow-y-auto @max-[56rem]/test:flex-col @max-[56rem]/test:gap-4",
        place === "page" ? "px-6 py-5" : "px-4 py-3 in-data-cramped:pt-2",
      )}
      data-harness-test-body=""
    >
      <div className="flex min-w-0 grow flex-col gap-6 empty:hidden @max-[56rem]/test:contents">
        {card.pictures.length > 0 ? (
          <TestPictures environmentId={environmentId} test={test} pictures={card.pictures} />
        ) : card.noScreenReason === null ? null : (
          <p className="text-harness-nav text-label-secondary">{card.noScreenReason}</p>
        )}
        {card.livePictures === null ? null : <LivePictures at={card.livePictures} />}
      </div>
      <div className="flex w-85 shrink-0 flex-col gap-5 self-start @max-[56rem]/test:contents">
        <LiveStepNotice
          // What was refused was about this test alone.
          key={`${test.ticket} ${test.run}`}
          environmentId={environmentId}
          test={test}
          step={card.liveStep}
          // "Merged, the commands wait" does not say for which computer.
          isInHeading={card.headline === card.state.text && test.liveStep?.commands !== true}
          askAgain={actions.askAgain}
          takeBack={actions.takeBack}
          off={actions.off}
        />
        {card.asksBesides === null ? null : (
          // In one column it stands first: the button that puts it live is always in reach there.
          <p className="text-harness-nav leading-4.5 wrap-anywhere whitespace-pre-wrap text-label-primary @max-[56rem]/test:order-first">
            <NamedText text={card.asksBesides} />
          </p>
        )}
        {check === null ? null : (
          <section aria-label={gt`Your check`} className="flex flex-col">
            {check.open === null ? null : (
              <div
                className={cn(
                  "flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1",
                  isPage ? "pb-2.5" : "pb-2",
                )}
              >
                <Open
                  place={place}
                  open={check.open}
                  threadId={question?.threadId ?? null}
                  panel={actions.simulator}
                />
              </div>
            )}
            <ol className="flex flex-col">
              {check.lines.map((line) => (
                <li
                  key={line.number}
                  className={cn(
                    "flex gap-2.5 border-t border-border last:border-b",
                    isPage ? "py-2.5" : "py-1.5 in-data-cramped:py-1",
                  )}
                >
                  <span
                    aria-hidden
                    className="w-3.5 shrink-0 text-harness-nav leading-4.5 text-label-secondary"
                  >
                    {line.number}
                  </span>
                  <div
                    className={cn(
                      "flex min-w-0",
                      isPage ? "flex-col" : "flex-wrap items-baseline gap-x-2.5",
                    )}
                  >
                    <p className="text-harness-nav leading-4.5 font-medium text-label-primary">
                      {line.do}
                    </p>
                    <p className="text-xs text-label-secondary">{line.see}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}
        {remarks.length === 0 ? null : (
          <div className="flex flex-col gap-2.5 @max-[56rem]/test:order-2">
            {remarks.map(({ title, texts }) => (
              <div key={title} className="flex flex-col">
                <p className="text-xs text-label-secondary">{title}</p>
                {texts.map((text) => (
                  <p key={text} className="text-harness-nav leading-4.5 text-label-primary">
                    {text}
                  </p>
                ))}
              </div>
            ))}
          </div>
        )}
        {question !== null || actions.goOn === null ? null : (
          <div className="flex flex-wrap gap-2 @max-[56rem]/test:order-3">{actions.goOn}</div>
        )}
        {question === null ? null : (
          <div
            className={cn(
              // In one column the answers stay in reach while the owner scrolls through the rest.
              "relative @max-[56rem]/test:sticky @max-[56rem]/test:order-3 @max-[56rem]/test:z-1 @max-[56rem]/test:border-t @max-[56rem]/test:border-border @max-[56rem]/test:bg-card @max-[56rem]/test:pt-3",
              place === "page"
                ? "@max-[56rem]/test:-bottom-5 @max-[56rem]/test:-mb-5 @max-[56rem]/test:pb-5"
                : "@max-[56rem]/test:-bottom-3.5 @max-[56rem]/test:-mb-3.5 @max-[56rem]/test:pb-3.5",
            )}
          >
            <TestAnswers
              environmentId={environmentId}
              place={place}
              test={test}
              question={question}
              card={card}
              send={actions.send}
              takeBack={actions.takeBack}
              off={actions.off}
              beside={more ? <MoreBelow onClick={goOn} /> : null}
            />
          </div>
        )}
      </div>
    </div>
  );
}
