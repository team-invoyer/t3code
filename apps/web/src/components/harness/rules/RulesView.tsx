import type { HarnessRule, HarnessRulesReport } from "@t3tools/contracts/harnessGate";
import { part, plural, T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { HarnessNotice, HarnessPage } from "../accounts/HarnessParts";

interface RuleCopy {
  readonly name: string;
  /** What the owner can do; nothing where the agent goes on by itself. */
  readonly help?: string;
}

function useRuleCopy(): Record<HarnessRule, RuleCopy> {
  const gt = useGT();
  return {
    servers: {
      name: gt`Server commands`,
      help: gt`Answer the question in the session, or trust the host for reading.`,
    },
    outside: {
      name: gt`Outside the project`,
      help: gt`Answer the question in the session.`,
    },
    worktree: {
      name: gt`Second worktree`,
    },
    merge: {
      name: gt`Merge by an agent`,
      help: gt`Merge it yourself.`,
    },
    secrets: {
      name: gt`Your keys and sign-ins`,
    },
    noCommand: {
      name: gt`No command`,
    },
    signOff: {
      name: gt`Sign-off gate`,
      help: gt`Run the testing steps and confirm the PASS.`,
    },
    pushGuard: {
      name: gt`Push guard`,
      help: gt`Click Yes, push, or push it yourself.`,
    },
    prGuard: {
      name: gt`Pull request guard`,
    },
    productionSmoke: {
      name: gt`Production testing gate`,
      help: gt`Tell the session how to go on.`,
    },
    smokeTest: {
      name: gt`Testing gate script`,
      help: gt`Repair the hook.`,
    },
    pestCap: {
      name: gt`Pest cap`,
    },
  };
}

const date = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

/** The hook files without those named after the word the owner does not want to see. */
const shownFiles = (source: string) =>
  source
    .split(", ")
    .filter((file) => !/smok/iu.test(file))
    .join(", ");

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
  // One that no longer knows its reason, and asked and let through nothing, tells the owner nothing.
  const rows =
    report?.rows.filter(
      ({ asked, lastReason, letThrough }) => lastReason?.trim() || asked > 0 || letThrough > 0,
    ) ?? [];
  const refusals = rows.reduce((sum, { count }) => sum + count, 0);
  return (
    <HarnessPage
      title={gt`Rules & gates`}
      subtitle={report ? gt`last ${{ days: report.days }} days` : undefined}
    >
      {report === null ? (
        <HarnessNotice>{error ?? <T>Reading what was refused…</T>}</HarnessNotice>
      ) : (
        <>
          {rows.length === 0 ? (
            <HarnessNotice>
              <T>Nothing refused</T>
            </HarnessNotice>
          ) : (
            <>
              <h2 className="pb-3 text-lg/6 font-semibold text-label-primary">
                {refusals === 0
                  ? gt`No refusals`
                  : gt`${plural({ count: refusals }, { one: part`${{ count: refusals }} refusal`, other: part`${{ count: refusals }} refusals` })}`}
              </h2>
              <div className="overflow-x-auto rounded-harness-card border border-border">
                <table className="w-full min-w-270 table-fixed text-left">
                  <thead>
                    <tr className="text-2xs/3.5 text-label-secondary [&>th]:border-b [&>th]:border-border [&>th]:px-3 [&>th]:py-1.5 [&>th]:font-medium">
                      <th scope="col" className="w-46">
                        <T>Rule</T>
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
                      <th scope="col">
                        <T>Last reason</T>
                      </th>
                      <th scope="col" className="w-56">
                        <T>What would help</T>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const { name, help } = copy[row.rule];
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
                              {row.source === null
                                ? gt`Resolver's own gate`
                                : shownFiles(row.source) || gt`Your own hook`}
                            </span>
                          </th>
                          <td className="text-right font-mono font-semibold text-label-primary">
                            {row.count || null}
                          </td>
                          <td className="text-right font-mono text-label-secondary">
                            {row.asked || null}
                          </td>
                          <td className="text-right font-mono text-label-secondary">
                            {row.letThrough || null}
                          </td>
                          <td className="wrap-anywhere text-label-secondary">
                            {row.lastReason?.trim() ? (
                              <>
                                {row.lastReason}
                                <span className="block text-2xs/3.5 text-label-tertiary">
                                  {date(row.lastAt)}
                                </span>
                              </>
                            ) : null}
                          </td>
                          <td className="text-label-primary">{help}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </HarnessPage>
  );
}
