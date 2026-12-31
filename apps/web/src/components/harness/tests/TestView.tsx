import { startedAgo, testCard, testRow } from "@t3tools/client-runtime/harness/test-card";
import { testOnScreen } from "@t3tools/client-runtime/harness/tests";
import { formatRelativeTimeSentence } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { ownerText } from "@t3tools/shared/ownerText";
import { T, useGT, useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { TicketName, useTicketTitle } from "../TicketName";
import { CheckBar, TONE_TEXT } from "./CheckBar";
import { KeptRemark } from "./KeptRemark";
import { SecurityLine } from "./SecurityLine";
import type { TestPlace } from "./TestPictures";
import { TestProgress } from "./TestProgress";
import { type TestActions, TestResult } from "./TestResult";

/**
 * A ticket's newest test: what the agent does while it tests, then the result with the owner's
 * answers. `now` is the live row and `read` its whole record, which can be one writing behind;
 * the answers show only while both are the same.
 */
export function TestView({
  environmentId,
  now,
  read,
  error,
  place,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly now: HarnessTestRow;
  /** Null until it was read. */
  readonly read: HarnessTest | null;
  readonly error: string | null;
  readonly place: TestPlace;
  readonly actions: TestActions;
}) {
  const gt = useGT();
  const m = useMessages();
  const minute = Date.parse(`${useNowMinute()}:00.000Z`);
  const row = testRow(now, m);
  const ticketTitle =
    useTicketTitle(environmentId, now.ticket) ?? (ownerText(now.record?.title ?? "") || null);
  const test = read === null ? null : testOnScreen(now, read);
  const card = test === null ? null : testCard(test, m);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const about = card?.about.map((words) =>
    typeof words === "string"
      ? words
      : "saidAt" in words
        ? formatDayAwareTimestamp(words.saidAt, timestampFormat, minute, undefined, m)
        : formatRelativeTimeSentence(
            words.startedAt,
            startedAgo,
            m,
            Math.max(minute, Date.parse(words.startedAt)),
          ),
  );
  const nothing = (words: string, alert = false) => (
    <p
      className={cn("m-auto p-6 text-xs", alert ? "text-destructive" : "text-label-secondary")}
      role={alert ? "alert" : undefined}
    >
      {words}
    </p>
  );
  return (
    <section
      aria-label={gt`Test of ${{ ticket: now.ticket }}`}
      className="@container/test flex min-h-0 grow flex-col"
      data-harness-test={now.ticket}
    >
      {row.newer !== null ? (
        nothing(gt`${{ newer: row.newer }}. ${{ state: row.state.text }}.`)
      ) : test === null || card === null ? (
        nothing(error ?? gt`Reading the test…`, error !== null)
      ) : (
        <>
          <header
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border",
              place === "page"
                ? "min-h-16 px-6 py-3"
                : "px-4 py-2.5 in-data-cramped:gap-y-1 in-data-cramped:py-2",
            )}
          >
            <div className="flex min-w-0 grow basis-60 flex-col gap-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h2
                  className={cn(
                    "text-harness-title font-semibold",
                    card.state.tone === "bad" ? "text-destructive" : "text-label-primary",
                  )}
                >
                  {card.headline}
                </h2>
                {card.check?.minutes == null ? null : (
                  <p className="text-xs text-label-secondary">{card.check.minutes}</p>
                )}
              </div>
              {card.reason === null ? null : (
                <p
                  className={cn(
                    "text-harness-nav leading-4.5 wrap-anywhere",
                    TONE_TEXT[card.reason.tone],
                  )}
                >
                  {card.reason.text}
                </p>
              )}
              {place === "page" ? null : (
                <TicketName
                  code={now.ticket}
                  title={ticketTitle}
                  // The lines to check need the height; the chat's header has the name too.
                  className="in-data-cramped:hidden"
                />
              )}
              {about === undefined || about.length === 0 ? null : (
                <p className="text-xs text-label-secondary">{about.join(" · ")}</p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center justify-end gap-4">
                <CheckBar
                  bar={card.bar}
                  className={cn("shrink-0 gap-1", place === "page" ? "w-60" : "w-30")}
                />
                {card.passed === null ? null : (
                  <p
                    className={cn(
                      "shrink-0 text-xs",
                      card.passed.tone === "plain" ? "font-medium" : "font-semibold",
                      TONE_TEXT[card.passed.tone],
                    )}
                  >
                    {card.passed.text}
                  </p>
                )}
              </div>
              {card.security === null ? null : <SecurityLine security={card.security} />}
            </div>
            {actions.openChat === null ? null : (
              <HarnessPillButton className="h-6.5 px-3" onClick={actions.openChat}>
                {gt`Open chat`}
              </HarnessPillButton>
            )}
          </header>
          <KeptRemark
            environmentId={environmentId}
            ticket={now.ticket}
            test={now}
            toChat={actions.toChat}
            hasField={actions.goOn !== null}
            className={cn("border-b border-border", place === "page" ? "px-6 py-3" : "px-4 py-2.5")}
          />
          {card.checks !== null ? (
            <TestProgress
              environmentId={environmentId}
              now={now}
              card={card}
              checks={card.checks}
            />
          ) : (
            <TestResult
              environmentId={environmentId}
              test={test}
              card={card}
              place={place}
              actions={actions}
            />
          )}
          {error !== null && test.revision !== now.revision ? (
            // Without the newer record there is nothing to answer, and here is why.
            <p
              className="shrink-0 border-t border-border px-6 py-3 text-xs text-destructive"
              role="alert"
            >
              {error}
            </p>
          ) : null}
          {now.state === "ready" &&
          now.question === null &&
          now.notLive === undefined &&
          now.answered === undefined &&
          now.parked !== true ? (
            <p className="shrink-0 border-t border-border px-6 py-3 text-xs text-label-secondary">
              <T>Nothing is asked about it now.</T>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
