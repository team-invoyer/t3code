import type { HarnessRule, HarnessRulesReport } from "@t3tools/contracts/harnessGate";
import { part, plural, T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { HarnessNotice, HarnessPage } from "../accounts/HarnessParts";

interface RuleCopy {
  readonly name: string;
  readonly refuses: string;
  readonly help: string;
  /** The owner's own click or word lets it through. */
  readonly yours?: true;
}

function useRuleCopy(): Record<HarnessRule, RuleCopy> {
  const gt = useGT();
  return {
    servers: {
      name: gt`Server commands`,
      refuses: gt`Commands on a server, until you allow them`,
      help: gt`Answer the question in the session, or trust the host for reading.`,
      yours: true,
    },
    outside: {
      name: gt`Outside the project`,
      refuses: gt`Deletes and writes outside the project and its worktrees`,
      help: gt`Answer the question in the session.`,
      yours: true,
    },
    worktree: {
      name: gt`Second worktree`,
      refuses: gt`A session moving to a worktree of its own`,
      help: gt`Nothing. Sessions work in the folder Resolver gave them.`,
    },
    merge: {
      name: gt`Merge by an agent`,
      refuses: gt`An agent merging a pull request`,
      help: gt`Merge it yourself.`,
      yours: true,
    },
    secrets: {
      name: gt`Your keys and sign-ins`,
      refuses: gt`Reading your keys, tokens and sign-in files`,
      help: gt`Nothing. Agents do not need them.`,
    },
    noCommand: {
      name: gt`No command`,
      refuses: gt`A shell call without a command to check`,
      help: gt`Nothing. The agent sends it again.`,
    },
    signOff: {
      name: gt`Sign-off gate`,
      refuses: gt`Commits, pushes and pull requests without a testing PASS you confirmed`,
      help: gt`Run the testing steps and confirm the PASS.`,
      yours: true,
    },
    pushGuard: {
      name: gt`Push guard`,
      refuses: gt`Force pushes, deletions, and protected branches without your click`,
      help: gt`Click Yes, push, or push it yourself.`,
      yours: true,
    },
    prGuard: {
      name: gt`Pull request guard`,
      refuses: gt`Pull requests whose repository or branch it cannot check`,
      help: gt`Nothing. The agent runs the command on its own.`,
    },
    productionSmoke: {
      name: gt`Production testing gate`,
      refuses: gt`Work after a failed or blocked production test`,
      help: gt`Tell the session how to go on.`,
      yours: true,
    },
    smokeTest: {
      name: gt`Testing gate script`,
      refuses: gt`Commands while the gate's own script fails to run`,
      help: gt`Repair the hook. The reason has its error.`,
      yours: true,
    },
    pestCap: {
      name: gt`Pest cap`,
      refuses: gt`Parallel test runs without the cap and the shared lock`,
      help: gt`Nothing. The agent adds both and runs it again.`,
    },
  };
}

const date = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Read-only: Resolver never edits the owner's hooks. */
export function RulesView({
  report,
  error,
}: {
  /** null until the first answer. */
  readonly report: HarnessRulesReport | null;
  readonly error: string | null;
}) {
  const gt = useGT();
  const copy = useRuleCopy();
  return (
    <HarnessPage
      title={gt`Rules & gates`}
      subtitle={
        report
          ? gt`Read-only · last ${{ days: report.days }} days · Resolver never edits your hooks`
          : gt`Read-only · Resolver never edits your hooks`
      }
    >
      <div className="flex items-center gap-6 pb-3">
        <p className="grow text-lg/6 font-semibold text-label-primary">
          <T>What got refused, and why</T>
        </p>
        {report ? (
          <p className="flex shrink-0 items-baseline gap-1.5">
            <span className="font-mono text-lg/6 font-semibold text-label-primary">
              {report.refusals}
            </span>
            <span className="text-label-secondary">
              {gt`${plural({ count: report.refusals }, { one: part`refusal`, other: part`refusals` })}, ${{ days: report.days }} days`}
            </span>
          </p>
        ) : null}
      </div>
      {report === null ? (
        <HarnessNotice>{error ?? <T>Reading what was refused…</T>}</HarnessNotice>
      ) : (
        <>
          {report.rows.length === 0 ? (
            <HarnessNotice>
              {gt`Nothing was refused or asked in the last ${{ days: report.days }} days.`}
            </HarnessNotice>
          ) : (
            <div className="overflow-x-auto rounded-harness-card border border-border">
              <table className="w-full min-w-270 table-fixed text-left">
                <thead>
                  <tr className="text-2xs/3.5 text-label-secondary [&>th]:border-b [&>th]:border-border [&>th]:px-3 [&>th]:py-1.5 [&>th]:font-medium">
                    <th scope="col" className="w-46">
                      <T>Rule</T>
                    </th>
                    <th scope="col">
                      <T>Refuses</T>
                    </th>
                    <th scope="col" className="w-20 text-right">
                      <T>Refused</T>
                    </th>
                    <th scope="col" className="w-20 text-right">
                      <T>Asked you</T>
                    </th>
                    <th scope="col" className="w-24 text-right">
                      <T>Let through</T>
                    </th>
                    <th scope="col" className="w-68">
                      <T>Last reason</T>
                    </th>
                    <th scope="col" className="w-56">
                      <T>What would help</T>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row) => {
                    const { name, refuses, help, yours } = copy[row.rule];
                    return (
                      <tr
                        key={row.rule}
                        className="border-b border-border align-top last:border-b-0 [&>*]:px-3 [&>*]:py-2"
                      >
                        <th scope="row" className="font-normal">
                          <span className="block text-harness-nav font-semibold text-label-primary">
                            {name}
                          </span>
                          <span
                            className={cn(
                              "block text-2xs/3.5 text-label-tertiary",
                              row.source !== null && "font-mono",
                            )}
                          >
                            {row.source ?? gt`Resolver's own gate`}
                          </span>
                        </th>
                        <td className="text-label-primary">{refuses}</td>
                        <td className="text-right font-mono font-semibold text-label-primary">
                          {row.count}
                        </td>
                        <td className="text-right font-mono text-label-secondary">{row.asked}</td>
                        <td className="text-right font-mono text-label-secondary">
                          {row.letThrough}
                        </td>
                        <td className="wrap-anywhere text-label-secondary">
                          {row.lastReason ?? <T>none given</T>}
                          <span className="block text-2xs/3.5 text-label-tertiary">
                            {date(row.lastAt)}
                          </span>
                        </td>
                        <td className={yours ? "text-label-primary" : "text-label-tertiary"}>
                          {help}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="pt-3 text-label-secondary">
            {gt`Resolver has counted your own hooks since ${{ date: date(report.hooksSince) }}; what they refused before is not here.`}
          </p>
        </>
      )}
    </HarnessPage>
  );
}
