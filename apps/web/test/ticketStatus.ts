// Made-up tickets with sub-sessions, as the places that show the status list read them.
import type { ChatSteps } from "@t3tools/client-runtime/harness/next-steps";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { statusUnitsQuery } from "~/components/harness/status/statusData";
import { chatStepsAtom } from "~/components/harness/steps/nextSteps";
import { testsAtom } from "~/components/harness/tests/testsData";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { computerValues, knownComputers, MAC_A } from "./computers";

export interface FakeTicket {
  readonly environmentId?: EnvironmentId;
  readonly chat: string;
  /** Without one it is a chat of its own. */
  readonly code?: string;
  readonly title: string;
  /** Its sub-sessions, by thread id. */
  readonly subs?: Readonly<Record<string, string>>;
  readonly units?: ReadonlyArray<Partial<HarnessUnitRow> & { readonly title: string }>;
}

const shellsOf = ({ environmentId = MAC_A, chat, code, title, subs = {} }: FakeTicket) => {
  const root = ThreadId.make(chat);
  return [
    {
      ...makeThreadFixture({
        id: root,
        environmentId,
        title: code === undefined ? title : `${code} ${title}`,
      }),
      issues:
        code === undefined
          ? []
          : [{ tracker: "invoyer", key: code, displayKey: code } as ThreadIssueLink],
    },
    ...Object.entries(subs).map(([id, name], index) => ({
      ...makeThreadFixture({
        id: ThreadId.make(id),
        environmentId,
        title: name,
        lineage: {
          rootThreadId: root,
          parentThreadId: root,
          relationshipToParent: "subagent",
        },
      }),
      createdAt: `2026-12-29T09:${String(index).padStart(2, "0")}:00.000Z`,
    })),
  ] as ReadonlyArray<EnvironmentThreadShell>;
};

/** A registry for a screen that knows these computers and tickets; `answers` seeds what else it reads. */
export function ticketRegistry(
  tickets: ReadonlyArray<FakeTicket>,
  steps: ChatSteps,
  {
    computers = { a: "connected" },
    answers = [],
  }: {
    readonly computers?: Parameters<typeof computerValues>[0];
    readonly answers?: Parameters<typeof knownComputers>[1];
  } = {},
) {
  const shells = tickets.flatMap(shellsOf);
  return knownComputers(computers, [
    [environmentThreadShells.quietThreadShellsAtom, shells],
    [environmentThreadShells.threadShellsAtom, shells],
    [chatStepsAtom, steps],
    [testsAtom, { tests: [], read: new Set(), old: new Set() }],
    ...tickets.flatMap(({ environmentId = MAC_A, chat, code, units = [] }) =>
      code === undefined
        ? []
        : [
            [
              statusUnitsQuery({ environmentId, input: { ticket: code } }),
              AsyncResult.success({
                ticket: code,
                coordinatorThreadId: chat,
                units: units.map((unit, index) => ({
                  id: `unit:${index}`,
                  branch: null,
                  column: "done",
                  note: "",
                  parked: [],
                  threadId: null,
                  end: "completed",
                  report: null,
                  past: false,
                  ...unit,
                })),
              }),
            ] as const,
          ],
    ),
    ...answers,
  ]);
}
