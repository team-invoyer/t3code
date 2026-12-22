import type { HarnessGateLogRow, HarnessGateSnapshot } from "@t3tools/contracts/harnessGate";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useLocale } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { useNowSeconds } from "../accounts/AccountsPage";
import {
  HarnessBorderedList,
  HarnessListRow,
  HarnessNotice,
  HarnessPage,
} from "../accounts/HarnessParts";
import { useHarnessGateClient } from "./harnessGateClient";

/** Hosts in the order their newest command reached them; a row naming two hosts shows under both. */
function groupByHost(log: ReadonlyArray<HarnessGateLogRow>) {
  const groups = new Map<string, Array<HarnessGateLogRow>>();
  for (const row of log) {
    for (const host of row.hosts) {
      const rows = groups.get(host) ?? [];
      rows.push(row);
      groups.set(host, rows);
    }
  }
  return [...groups];
}

function useStatusText() {
  const gt = useGT();
  return (status: HarnessGateLogRow["status"]) =>
    ({
      allowed_once: gt`allowed once`,
      allowed_for_session: gt`allowed for session`,
      denied: gt`denied`,
      closed: gt`closed unanswered`,
      auto_allowed: gt`trusted for reading`,
      refused: gt`refused`,
    })[status];
}

function timeLabel(
  atMs: number,
  nowSeconds: number,
  timestampFormat: TimestampFormat,
  locale: string,
) {
  const date = new Date(atMs);
  return nowSeconds * 1000 - atMs < 20 * 3600 * 1000
    ? formatShortTimestamp(date.toISOString(), timestampFormat)
    : new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
}

function Trusted({ snapshot }: { snapshot: HarnessGateSnapshot }) {
  const gt = useGT();
  const client = useHarnessGateClient();
  const [error, setError] = useState<string | null>(null);
  if (snapshot.trusted.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h2 className="text-harness-nav font-semibold text-label-primary">
          <T>Trusted for reading</T>
        </h2>
        <p className="text-label-secondary">
          <T>Commands that only read run here without asking, in every session.</T>
        </p>
      </div>
      <HarnessBorderedList>
        {snapshot.trusted.map((entry) => (
          <HarnessListRow key={`${entry.tool}|${entry.host}`}>
            <span className="w-63 shrink-0 font-mono text-label-primary">{entry.host}</span>
            <span className="grow font-mono text-label-secondary">{entry.tool}</span>
            <Button
              size="xs-pill"
              variant="secondary"
              aria-label={gt`Stop trusting ${{ host: entry.host }}`}
              onClick={() => {
                setError(null);
                client.distrust(entry).catch((cause: unknown) => {
                  setError(cause instanceof Error ? cause.message : String(cause));
                });
              }}
            >
              <T>Stop trusting</T>
            </Button>
          </HarnessListRow>
        ))}
      </HarnessBorderedList>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function HostGroup(props: {
  readonly host: string;
  readonly rows: ReadonlyArray<HarnessGateLogRow>;
  readonly snapshot: HarnessGateSnapshot;
  readonly nowSeconds: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const client = useHarnessGateClient();
  const statusText = useStatusText();
  const trusted = props.snapshot.trusted.some((entry) => entry.host === props.host);
  const allows = props.snapshot.allows.filter((allow) => allow.host === props.host);
  const title = (threadId: string) => client.sessionTitle(threadId) ?? threadId;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h2 className="font-mono text-harness-nav font-semibold text-label-primary">
          {props.host}
        </h2>
        <p className="text-label-secondary">
          {props.rows.length === 1
            ? trusted
              ? gt`1 command`
              : gt`1 command · ask every time`
            : trusted
              ? gt`${{ count: props.rows.length }} commands`
              : gt`${{ count: props.rows.length }} commands · ask every time`}
        </p>
      </div>
      {allows.map((allow) => (
        <div
          key={`${allow.threadId}|${allow.tool}`}
          className="flex h-8 items-center gap-2 rounded-lg bg-success-subtle px-3"
        >
          <span className="text-success">
            <T>Allowed for</T>
          </span>
          <span className="font-mono text-label-secondary">{allow.tool}</span>
          <span className="grow truncate text-label-primary">{title(allow.threadId)}</span>
          <Button
            size="xs-pill"
            variant="destructive-outline"
            onClick={() => void client.revokeSession(allow.threadId).catch(() => undefined)}
          >
            <T>Revoke</T>
          </Button>
        </div>
      ))}
      <HarnessBorderedList>
        {props.rows.map((row) => (
          <HarnessListRow key={`${row.at}-${row.threadId}-${row.command}`}>
            <span className="w-14 shrink-0 font-mono text-2xs/4 text-label-tertiary">
              {timeLabel(row.at, props.nowSeconds, timestampFormat, locale)}
            </span>
            <span className="min-w-0 grow truncate font-mono text-label-secondary">
              {row.command}
            </span>
            <span className="w-60 shrink-0 truncate text-label-secondary">
              {title(row.threadId)}
            </span>
            <span
              className={cn(
                "w-32 shrink-0 text-right",
                row.status === "denied" || row.status === "refused"
                  ? "font-medium text-destructive"
                  : "text-label-tertiary",
              )}
            >
              {statusText(row.status)}
            </span>
          </HarnessListRow>
        ))}
      </HarnessBorderedList>
    </section>
  );
}

/** T9 Servers: the gate log by host, trusted hosts, session allowances. */
export function ServersPage() {
  const gt = useGT();
  const client = useHarnessGateClient();
  const nowSeconds = useNowSeconds();
  const snapshot = client.snapshot.kind === "ready" ? client.snapshot.value : null;
  const groups = snapshot ? groupByHost(snapshot.log) : [];
  return (
    <HarnessPage
      title={gt`Servers`}
      subtitle={
        snapshot
          ? gt`${{ hosts: groups.length }} hosts · ${{ trusted: snapshot.trusted.length }} trusted`
          : undefined
      }
    >
      <div className="flex flex-col gap-3.5">
        <T>
          <p className="text-label-secondary">
            Every shell command that reached a server, and what you answered. Hosts are the ones the
            commands named.
          </p>
        </T>
        {client.snapshot.kind === "unwired" ? (
          <HarnessNotice>
            <T>This server does not serve the gate log yet.</T>
          </HarnessNotice>
        ) : client.snapshot.kind === "failed" ? (
          <HarnessNotice>{client.snapshot.detail}</HarnessNotice>
        ) : snapshot === null ? (
          <HarnessNotice>
            <T>Reading the gate log…</T>
          </HarnessNotice>
        ) : (
          <>
            <Trusted snapshot={snapshot} />
            {groups.map(([host, rows]) => (
              <HostGroup
                key={host}
                host={host}
                rows={rows}
                snapshot={snapshot}
                nowSeconds={nowSeconds}
              />
            ))}
            {groups.length === 0 ? (
              <HarnessNotice>
                <T>No command has reached a server yet.</T>
              </HarnessNotice>
            ) : null}
          </>
        )}
      </div>
    </HarnessPage>
  );
}
