import {
  initialOf,
  percent,
  resetLabel,
  type UsageWindow,
  windowShare,
} from "@t3tools/client-runtime/harness/accounts";
import { useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { HarnessMeterBar } from "./HarnessParts";

export function WindowMeter(props: {
  readonly label: string;
  readonly window: UsageWindow | null;
  readonly nowSeconds: number;
  readonly warnAt: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (props.window === null) return null;
  const share = windowShare(props.window, props.nowSeconds);
  const tone = share >= 1 ? "destructive" : share >= props.warnAt ? "warning" : "success";
  const { resetsAt } = props.window;
  const resets =
    resetsAt !== null && resetsAt > props.nowSeconds
      ? gt` · resets ${{ time: resetLabel(resetsAt, props.nowSeconds, (iso) => formatShortTimestamp(iso, timestampFormat), locale) }}`
      : "";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex">
        <p className="grow text-label-primary">{props.label}</p>
        <p
          className={cn(
            "font-mono text-2xs/4",
            tone === "warning"
              ? "text-warning"
              : tone === "destructive"
                ? "text-destructive"
                : "text-label-secondary",
          )}
        >
          {`${percent(share)}%${resets}`}
        </p>
      </div>
      <HarnessMeterBar share={share} tone={tone} label={props.label} />
    </div>
  );
}

/** One short line in place of its empty meters. */
export function NotMeasured({
  windows,
}: {
  readonly windows: ReadonlyArray<Parameters<typeof WindowMeter>[0]["window"]>;
}) {
  const gt = useGT();
  return windows.some((window) => window !== null) ? null : (
    <p className="text-label-secondary">{gt`Not measured yet`}</p>
  );
}

/** The look every account on the page shares: who, how it stands, its limits, what runs on it. */
export function AccountCardFrame(props: {
  readonly id: string;
  readonly name: string;
  readonly avatarClassName: string;
  readonly line: ReactNode;
  readonly pill: ReactNode;
  readonly runs?: ReactNode;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-harness-card border border-border p-3"
      data-harness-account={props.id}
    >
      <div className="flex items-center gap-2">
        <div
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-xl text-2xs/3.5 font-semibold",
            props.avatarClassName,
          )}
          aria-hidden="true"
        >
          {initialOf(props.name)}
        </div>
        <div className="flex min-w-0 grow flex-col">
          <p className="text-harness-nav font-semibold wrap-anywhere text-label-primary">
            {props.name}
          </p>
          <p className="text-2xs/3.5 wrap-anywhere text-label-secondary">{props.line}</p>
        </div>
        {props.pill}
      </div>
      {props.children}
      <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-border pt-2 empty:hidden">
        {props.runs === undefined ? null : (
          <p className="grow text-label-secondary">{props.runs}</p>
        )}
        {props.actions}
      </div>
    </div>
  );
}
