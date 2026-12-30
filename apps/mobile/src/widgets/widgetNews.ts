import type { Computer } from "@t3tools/client-runtime/harness/computers";
import type { ChatSteps, StepsAnswer } from "@t3tools/client-runtime/harness/next-steps";
import type { AllTests, TestAt } from "@t3tools/client-runtime/harness/tests";
import type { WidgetComputer, WidgetInput } from "@t3tools/client-runtime/harness/widget-facts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessAccountList } from "@t3tools/contracts/harnessAccounts";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { WidgetNews } from "./widgetTimelines";

const answerOf = (answer: StepsAnswer | undefined): WidgetComputer["answer"] =>
  answer === "told" || answer === "partial" || answer === "silent" ? answer : "off";

/** What the widgets may be told of what the app holds, or null while that proves nothing yet. */
export function widgetNews(input: {
  /** Whether the app's list of computers is read. */
  readonly ready: boolean;
  readonly computers: ReadonlyArray<Computer>;
  readonly away: ReadonlySet<EnvironmentId>;
  /** The worst answer of the computers that count. */
  readonly answer: StepsAnswer;
  readonly answers: ReadonlyMap<EnvironmentId, StepsAnswer>;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly steps: ChatSteps;
  readonly tests: ReadonlyArray<TestAt>;
  readonly accountsOf: (
    environmentId: EnvironmentId,
  ) => AsyncResult.AsyncResult<HarnessAccountList, unknown>;
}): WidgetNews | "noComputers" | null {
  if (input.computers.length === 0) return input.ready ? "noComputers" : null;
  if (input.answer === "reading") return null;
  const computers = input.computers.map(({ environmentId, name }): WidgetComputer => ({
    environmentId,
    name,
    answer: input.away.has(environmentId) ? "off" : answerOf(input.answers.get(environmentId)),
  }));
  if (!computers.some(({ answer }) => answer === "told" || answer === "partial")) return null;
  const lists = input.computers
    .filter(({ connected }) => connected)
    .map((computer) => ({ computer, result: input.accountsOf(computer.environmentId) }));
  return {
    computers,
    shells: input.shells,
    steps: input.steps,
    tests: input.tests,
    accounts: lists.some(({ result }) => AsyncResult.isInitial(result))
      ? null
      : lists.map(({ computer, result }) => ({
          computer,
          accounts: AsyncResult.isSuccess(result) ? result.value.accounts : null,
        })),
  };
}

/** What the live activities follow, or null while there being no test proves nothing yet. */
export function activityNews(input: {
  /** Whether the chats of every computer that is there are read. */
  readonly loaded: boolean;
  readonly computers: number;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly tests: AllTests;
}): Pick<WidgetInput, "shells" | "tests"> | null {
  const { read, tests } = input.tests;
  return input.loaded && (read.size > 0 || input.computers === 0)
    ? { shells: input.shells, tests }
    : null;
}
