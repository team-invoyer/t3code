import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { HARNESS_QUESTIONS_WS_METHODS } from "@t3tools/contracts/harnessQuestions";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";

/** Changes when this session asks something or a question of it closes. */
const sessionQuestionsSignal = (threadRef: ScopedThreadRef) =>
  Atom.make((get) =>
    (get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection.runtimeRequests ?? [])
      .flatMap((request) =>
        request.kind === "user_input" ? [`${request.id}:${request.status}`] : [],
      )
      .join(),
  ).pipe(Atom.withLabel("environment-data:harness:session-questions-signal"));

/** Changes when any session of the environment starts or stops waiting for an answer. */
const waitingSessionsSignal = (environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(environmentThreadShells.quietThreadShellsAtom)
      .flatMap((shell) =>
        shell.environmentId === environmentId && shell.hasPendingUserInput
          ? [`${shell.id}:${shell.pendingUserInputAt ?? ""}`]
          : [],
      )
      .toSorted()
      .join(),
  ).pipe(Atom.withLabel("environment-data:harness:waiting-sessions-signal"));

/** The questions sessions asked the owner, read again on every open and on every new answer. */
export const askedQuestionsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:questions",
  tag: HARNESS_QUESTIONS_WS_METHODS.list,
  staleTimeMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.threadId === undefined
      ? waitingSessionsSignal(environmentId)
      : sessionQuestionsSignal(scopeThreadRef(environmentId, input.threadId)),
});
