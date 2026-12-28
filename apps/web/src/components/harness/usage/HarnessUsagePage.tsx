import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import { T, useGT, useLocale } from "gt-react";
import { createContext, useContext, useState } from "react";

import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import { AccountsBody, useNowSeconds } from "../accounts/AccountsPage";
import { percent, windowShare } from "../accounts/accountsView";
import { useHarnessAccountsClient, type HarnessDataState } from "../accounts/harnessAccountsClient";
import {
  HarnessBorderedList,
  HarnessListRow,
  HarnessMeterBar,
  HarnessNotice,
  HarnessPage,
} from "../accounts/HarnessParts";

export interface HarnessUsageReport {
  /** Sessions that handed their work to a fresh one at the context limit. */
  readonly rollovers: number;
  /** Sessions moved to another account at the 5 h limit. */
  readonly moves: number;
  readonly tokens: number;
  readonly sessions: number;
  readonly turns: number;
  /** Largest first; `ticket` null is the "Other" row. */
  readonly byTicket: ReadonlyArray<{
    readonly ticket: string | null;
    readonly others?: number;
    readonly sessions: number;
    readonly turns: number;
    readonly tokens: number;
  }>;
  readonly bySession: ReadonlyArray<{
    readonly title: string;
    readonly ticket: string | null;
    readonly turns: number;
    readonly tokens: number;
  }>;
}

export type HarnessUsageWindowDays = 7 | 30;

/** @public Provided once the U13 P2 turn ledger is wired. */
export const HarnessUsageReportContext = createContext<
  Record<HarnessUsageWindowDays, HarnessDataState<HarnessUsageReport>>
>({ 7: { kind: "unwired" }, 30: { kind: "unwired" } });

function useCompact() {
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  return (value: number) => format.format(value);
}

function AccountMeters({
  account,
  nowSeconds,
}: {
  account: HarnessAccountView;
  nowSeconds: number;
}) {
  const gt = useGT();
  const rows = [
    { label: gt`5 hours`, window: account.meter.fiveHour },
    { label: gt`7 days`, window: account.meter.sevenDay },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-harness-card border border-border p-3">
      <p className="text-harness-nav font-semibold wrap-anywhere text-label-primary">
        {account.label}
      </p>
      {rows.map((row) => {
        const share = windowShare(row.window, nowSeconds);
        const tone = share >= 0.98 ? "destructive" : share >= 0.85 ? "warning" : "success";
        return (
          <div key={row.label} className="flex flex-col gap-1">
            <div className="flex justify-between text-2xs/3.5">
              <span className="text-label-secondary">{row.label}</span>
              <span
                className={cn(
                  "font-mono",
                  tone === "destructive"
                    ? "text-destructive"
                    : tone === "warning"
                      ? "text-warning"
                      : "text-label-secondary",
                )}
              >
                {row.window === null ? "" : `${percent(share)}%`}
              </span>
            </div>
            <HarnessMeterBar share={share} tone={tone} label={`${account.label} ${row.label}`} />
          </div>
        );
      })}
    </div>
  );
}

function Count({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex grow basis-0 flex-col px-3">
      <p className="text-2xs/3.5 font-medium text-label-secondary">{label}</p>
      <p className="text-xl/6.5 font-semibold text-label-primary">{value}</p>
      <p className="text-label-tertiary">{note}</p>
    </div>
  );
}

function Report({ report }: { report: HarnessUsageReport }) {
  const gt = useGT();
  const compact = useCompact();
  const head =
    "flex h-7.5 shrink-0 items-center gap-3 border-b border-border text-2xs/3.5 font-medium text-label-secondary";
  const number = "shrink-0 text-right font-mono text-2xs/3.5";
  return (
    <>
      <div className="flex gap-2">
        <Count
          label={gt`Fresh sessions (context rollover)`}
          value={String(report.rollovers)}
          note={gt`a session handed its work over`}
        />
        <Count
          label={gt`Account moves`}
          value={String(report.moves)}
          note={gt`the first turn after each re-reads the conversation`}
        />
        <Count
          label={gt`Tokens, all accounts`}
          value={compact(report.tokens)}
          note={gt`across ${{ sessions: report.sessions }} sessions, ${{ turns: report.turns }} turns`}
        />
      </div>
      <div className="flex gap-4">
        <section className="flex grow basis-0 flex-col gap-2">
          <h2 className="text-harness-nav font-semibold text-label-primary">
            <T>By ticket</T>
          </h2>
          <HarnessBorderedList>
            <div className={head}>
              <span className="w-24 shrink-0">
                <T>Ticket</T>
              </span>
              <span className="grow">
                <T>Share</T>
              </span>
              <span className="w-14 shrink-0 text-right">
                <T>Sessions</T>
              </span>
              <span className="w-11 shrink-0 text-right">
                <T>Turns</T>
              </span>
              <span className="w-14 shrink-0 text-right">
                <T>Tokens</T>
              </span>
            </div>
            {report.byTicket.map((row) => (
              <HarnessListRow key={row.ticket ?? "other"} className="gap-3">
                <span
                  className={cn(
                    "w-24 shrink-0",
                    row.ticket === null ? "text-label-tertiary" : "font-mono text-accent-text",
                  )}
                >
                  {row.ticket ?? gt`Other ${{ count: row.others ?? 0 }}`}
                </span>
                <span className="grow">
                  <HarnessMeterBar share={report.tokens === 0 ? 0 : row.tokens / report.tokens} />
                </span>
                <span className={cn(number, "w-14 text-label-secondary")}>{row.sessions}</span>
                <span className={cn(number, "w-11 text-label-secondary")}>{row.turns}</span>
                <span className={cn(number, "w-14 text-label-primary")}>{compact(row.tokens)}</span>
              </HarnessListRow>
            ))}
          </HarnessBorderedList>
        </section>
        <section className="flex grow basis-0 flex-col gap-2">
          <h2 className="text-harness-nav font-semibold text-label-primary">
            <T>By session</T>
          </h2>
          <HarnessBorderedList>
            <div className={head}>
              <span className="grow">
                <T>Session</T>
              </span>
              <span className="w-21 shrink-0">
                <T>Ticket</T>
              </span>
              <span className="w-11 shrink-0 text-right">
                <T>Turns</T>
              </span>
              <span className="w-14 shrink-0 text-right">
                <T>Tokens</T>
              </span>
            </div>
            {report.bySession.map((row) => (
              <HarnessListRow key={`${row.title}-${row.ticket ?? ""}`} className="gap-3">
                <span className="min-w-0 grow truncate text-harness-nav text-label-primary">
                  {row.title}
                </span>
                <span className="w-21 shrink-0 font-mono text-label-secondary">
                  {row.ticket ?? ""}
                </span>
                <span className={cn(number, "w-11 text-label-secondary")}>{row.turns}</span>
                <span className={cn(number, "w-14 text-label-primary")}>{compact(row.tokens)}</span>
              </HarnessListRow>
            ))}
          </HarnessBorderedList>
        </section>
      </div>
    </>
  );
}

/** T6 Usage: account meters, then where the tokens went. */
export function HarnessUsagePage() {
  const gt = useGT();
  const accounts = useHarnessAccountsClient().accounts;
  const reports = useContext(HarnessUsageReportContext);
  const nowSeconds = useNowSeconds();
  const [days, setDays] = useState<HarnessUsageWindowDays>(7);
  const report = reports[days];
  const count = accounts.kind === "ready" ? accounts.value.accounts.length : null;
  return (
    <HarnessPage
      title={gt`Usage`}
      subtitle={
        count === null
          ? gt`Last ${{ days }} days`
          : gt`Last ${{ days }} days · ${{ count }} Claude accounts`
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <T>
            <p className="grow text-label-secondary">
              Where the Claude accounts&apos; usage went, and how often sessions moved or started
              fresh.
            </p>
          </T>
          <ToggleGroup
            aria-label={gt`Usage window`}
            value={[String(days)]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "7" || value === "30") setDays(Number(value) as HarnessUsageWindowDays);
            }}
          >
            <Toggle value="7">
              <T>7 days</T>
            </Toggle>
            <Toggle value="30">
              <T>30 days</T>
            </Toggle>
          </ToggleGroup>
        </div>
        <AccountsBody state={accounts}>
          {(list) => (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
              {list.accounts.map((account) => (
                <AccountMeters key={account.id} account={account} nowSeconds={nowSeconds} />
              ))}
            </div>
          )}
        </AccountsBody>
        {report.kind === "ready" ? (
          <Report report={report.value} />
        ) : report.kind === "failed" ? (
          <HarnessNotice>{report.detail}</HarnessNotice>
        ) : report.kind === "loading" ? (
          <HarnessNotice>
            <T>Reading usage…</T>
          </HarnessNotice>
        ) : (
          <HarnessNotice>
            <T>This server does not report usage by ticket and session yet.</T>
          </HarnessNotice>
        )}
      </div>
    </HarnessPage>
  );
}
