import { useAtomValue } from "@effect/atom-react";
import { lastAnswer } from "@t3tools/client-runtime/harness/computers";
import { ticketChat } from "@t3tools/client-runtime/harness/computers";
import { type TestAt, testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { ownerText } from "@t3tools/shared/ownerText";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useQuietThreadShells } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useComputers } from "../computers";
import { askedQuestionsQuery } from "../session/askedQuestionsQuery";
import { testingRuns } from "../session/testingRun";
import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { environmentIdsAtom } from "../steps/nextSteps";
import { TicketName, useTicketTitle } from "../TicketName";
import { runRows } from "./stepRuns";
import { TestPanel } from "./TestPanel";
import { testsAtom } from "./testsData";
import { type StepRunAt, TestsView } from "./TestsView";

/** What each computer says about the runs of the earlier kind. */
const stepQuestionsAtom = Atom.make((get) =>
  get(environmentIdsAtom).map((environmentId) => ({
    environmentId,
    result: get(askedQuestionsQuery({ environmentId, input: { contains: "smoke-" } })),
  })),
).pipe(Atom.withLabel("environment-data:harness-tests:step-questions"));

const runsOf = (
  environmentId: EnvironmentId,
  list: HarnessQuestionsList,
): ReadonlyArray<StepRunAt> =>
  runRows(testingRuns(list.rows, list.truncated)).map((row) => ({ environmentId, ...row }));

function OpenedName({ environmentId, test: { record, ticket } }: TestAt) {
  const title = useTicketTitle(environmentId, ticket) ?? (ownerText(record?.title ?? "") || null);
  return (
    <TicketName code={ticket} title={title} className="text-harness-title text-label-primary" />
  );
}

export function TestsPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const all = useAtomValue(testsAtom);
  const computers = useComputers();
  const shells = useQuietThreadShells();
  const picked = useSearch({
    strict: false,
    select: ({ computer, ticket }) => ({ computer, ticket }),
  });
  const answers = useAtomValue(stepQuestionsAtom).map(({ environmentId, result }) => ({
    environmentId,
    result,
    list: Option.getOrNull(lastAnswer(result)),
  }));
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  // Not from the names: the only computer there is has none.
  const environmentIds = answers.map(({ environmentId }) => environmentId);
  const nameOf = (environmentId: EnvironmentId) =>
    computers.find((computer) => computer.environmentId === environmentId)?.name;
  const silent = environmentIds.filter(
    (environmentId) =>
      all.old.has(environmentId) ||
      computers.some((computer) => computer.environmentId === environmentId && !computer.connected),
  );
  const openChat = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    what: "test" | "chat" = "test",
  ) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      search: what === "test" ? { sessionTab: "testing" } : {},
    });
  /** The chat that asks, else the ticket's open one there; a test from elsewhere has none. */
  const openTest = ({ environmentId, test }: TestAt, what: "test" | "chat") => {
    const chat =
      test.question?.threadId ??
      ticketChat(
        test.ticket,
        shells.filter((shell) => shell.environmentId === environmentId),
      )?.id;
    if (chat !== undefined) return openChat(environmentId, chat, what);
    void navigate({
      to: "/testing-runs",
      search: { computer: environmentId, ticket: test.ticket },
    });
  };
  const opened =
    picked.computer === undefined || picked.ticket === undefined
      ? null
      : testOfTicket(all.tests, picked.computer, picked.ticket);
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar
          title={opened === null ? gt`Testing runs` : <OpenedName {...opened} />}
          subtitle={
            opened === null ? null : (
              <Link to="/testing-runs" className="font-medium text-accent-text">
                <T>All tests</T>
              </Link>
            )
          }
        />
        <HarnessContentCard className={opened === null ? undefined : "p-0"}>
          {opened !== null ? (
            <TestPanel
              at={opened}
              place="page"
              showChat={(chat) => openChat(chat.environmentId, chat.threadId)}
              openChat={(chat) => openChat(chat.environmentId, chat.threadId, "chat")}
            />
          ) : (
            <TestsView
              all={all}
              known={environmentIds.every((id) => all.read.has(id) && !all.old.has(id))}
              nowMs={nowMs}
              computerName={(id) => (computers.length > 1 ? nameOf(id) : undefined)}
              away={silent.map((id) => nameOf(id) ?? gt`this computer`)}
              runs={answers.flatMap(({ environmentId, list }) =>
                list === null ? [] : runsOf(environmentId, list),
              )}
              runsCut={answers.some(({ list }) => list?.truncated === true)}
              error={
                answers
                  .filter(
                    ({ environmentId, result }) =>
                      result._tag === "Failure" && !silent.includes(environmentId),
                  )
                  .map(({ result }) =>
                    result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
                  )[0] ?? null
              }
              onOpen={openTest}
              onOpenRun={({ environmentId, run }) => openChat(environmentId, run.threadId)}
            />
          )}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
