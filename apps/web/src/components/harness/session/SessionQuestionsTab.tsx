import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { T } from "gt-react";

import type { TurnItemDetailSource } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";

import { askedQuestionsQuery } from "./askedQuestionsQuery";
import type { SessionTab } from "./SessionHeader";
import { SessionInterview } from "./SessionInterview";
import { SessionTestingRuns } from "./SessionTestingRun";

export type SessionQuestionsTabId = Exclude<SessionTab, "chat">;

export interface SessionQuestions {
  /** Null until the first answer from the server. */
  readonly list: HarnessQuestionsList | null;
  readonly error: string | null;
}

/** The Interview and Testing tabs, read from the server: this client holds only recent turns. */
export function SessionQuestionsTab({
  threadRef,
  tab,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tab: SessionQuestionsTabId;
}) {
  const questions = useEnvironmentQuery(
    askedQuestionsQuery({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  return (
    <SessionQuestionsView
      tab={tab}
      list={questions.data}
      error={questions.error}
      environmentId={threadRef.environmentId}
    />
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
        tab === "smoke" ? (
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
