import { useAtomValue } from "@effect/atom-react";
import {
  createTestAtoms,
  type TestAt,
  testOfChat,
  testOfTicket,
} from "@t3tools/client-runtime/harness/tests";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { HARNESS_TESTS_WS_METHODS } from "@t3tools/contracts/harnessTests";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "~/connection/runtime";

import { environmentIdsAtom } from "../steps/nextSteps";

/** Each ticket's newest test, over all computers. */
export const { testsAtom } = createTestAtoms(connectionAtomRuntime, { environmentIdsAtom });

/** Changes when a ticket's test was written again, or its question came or went. */
const testSignal = Atom.family((key: string) => {
  const [environmentId, ticket] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) => {
    const test = testOfTicket(get(testsAtom).tests, environmentId, ticket)?.test;
    return `${test?.revision} ${test?.question?.requestId}`;
  }).pipe(Atom.withLabel(`environment-data:harness-tests:signal:${key}`));
});

export const testQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-tests:get",
  tag: HARNESS_TESTS_WS_METHODS.get,
  staleTimeMs: 15_000,
  refreshTrigger: ({ environmentId, input }) =>
    testSignal(JSON.stringify([environmentId, input.ticket])),
});

export const answerTest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-tests:answer",
  tag: HARNESS_TESTS_WS_METHODS.answer,
});

export const takeBackTest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-tests:take-back",
  tag: HARNESS_TESTS_WS_METHODS.takeBack,
});

export const useTestOfTicket = (
  environmentId: EnvironmentId,
  ticket: string | null,
): TestAt | null =>
  useAtomValue(testsAtom, ({ tests }) =>
    ticket === null ? null : testOfTicket(tests, environmentId, ticket),
  );

/**
 * The test this request of the chat is about, once it can be shown. Without one the chat keeps its
 * plain question, or nobody could answer it.
 */
export const useAskedTest = (
  threadRef: ScopedThreadRef | null,
  requestId: RuntimeRequestId | null,
): TestAt | null =>
  useAtomValue(testsAtom, ({ tests }) => {
    const at = threadRef === null ? null : testOfChat(tests, threadRef);
    return at?.test.record && at.test.question?.requestId === requestId ? at : null;
  });
