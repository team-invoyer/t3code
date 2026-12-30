import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { T, useGT } from "gt-react";
import { useState } from "react";

import type { TurnItemDetailSource } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";

import { TestPanel } from "../tests/TestPanel";
import { useTestOfTicket } from "../tests/testsData";
import { askedQuestionsQuery } from "./askedQuestionsQuery";
import type { SessionTab } from "./SessionHeader";
import { SessionInterview } from "./SessionInterview";
import { SessionTestingRuns } from "./SessionTestingRun";
import { testingRuns } from "./testingRun";

export type SessionQuestionsTabId = Exclude<SessionTab, "chat">;

export interface SessionQuestions {
  /** Null until the first answer from the server. */
  readonly list: HarnessQuestionsList | null;
  readonly error: string | null;
}

/** The Interview and Testing tabs, read from the server: this client holds only recent turns. */
export function SessionQuestionsTab({
  threadRef,
  ticket,
  tab,
  showChat,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly ticket: string | null;
  readonly tab: SessionQuestionsTabId;
  readonly showChat: (chat: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const test = useTestOfTicket(threadRef.environmentId, ticket);
  const [picked, setPicked] = useState<"test" | "steps" | null>(null);
  const questions = useEnvironmentQuery(
    askedQuestionsQuery({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const view = (
    <SessionQuestionsView
      tab={tab}
      list={questions.data}
      error={questions.error}
      environmentId={threadRef.environmentId}
    />
  );
  if (tab !== "testing" || test === null) return view;
  const steps = questions.data === null ? [] : testingRuns(questions.data.rows);
  // A chat that began the old way ends it that way: its open step is what the owner is asked.
  const shown =
    picked ?? ((steps[0]?.askedAt ?? 0) > Date.parse(test.test.updatedAt) ? "steps" : "test");
  return (
    <>
      {shown === "steps" ? (
        view
      ) : (
        <TestPanel at={test} place="page" showChat={showChat} openChat={showChat} />
      )}
      {steps.length === 0 ? null : (
        <button
          type="button"
          className="shrink-0 cursor-pointer self-start px-6 pb-4 text-xs font-medium text-accent-text outline-none focus-visible:underline"
          onClick={() => setPicked(shown === "steps" ? "test" : "steps")}
        >
          {shown === "steps" ? gt`Back to the newest test` : gt`Earlier test, step by step`}
        </button>
      )}
    </>
  );
}

export function SessionQuestionsView({
  tab,
  list,
  error,
  environmentId,
  source,
}: SessionQuestions & {
  readonly tab: SessionQuestionsTabId;
  /** Where the steps' pictures are read from; undefined shows none. */
  readonly environmentId: EnvironmentId | undefined;
  readonly source?: TurnItemDetailSource;
}) {
  return (
    <>
      {error === null ? null : (
        <p className="px-6 pt-5 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {list !== null ? (
        tab === "testing" ? (
          <SessionTestingRuns list={list} environmentId={environmentId} source={source} />
        ) : (
          <SessionInterview list={list} />
        )
      ) : error === null ? (
        <p className="m-auto text-xs text-label-secondary">
          <T>Loading the questions…</T>
        </p>
      ) : null}
    </>
  );
}
