import type { ReactNode } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";

/** One Harness screen: top bar over the white content card. */
export function HarnessPage(props: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={props.title} subtitle={props.subtitle} action={props.action} />
        <HarnessContentCard className="text-xs">{props.children}</HarnessContentCard>
      </div>
    </SidebarInset>
  );
}

export type HarnessTone = "neutral" | "success" | "warning" | "info" | "destructive";

const PILL_TONES: Record<HarnessTone, string> = {
  neutral: "bg-secondary text-label-secondary",
  success: "bg-success-subtle text-success",
  warning: "bg-warning-subtle text-warning",
  info: "bg-info-subtle text-info",
  destructive: "bg-destructive-subtle text-destructive",
};

export function HarnessPill({ tone, children }: { tone: HarnessTone; children: ReactNode }) {
  return (
    <span className={cn("shrink-0 rounded-md px-1.5 text-2xs/4 font-medium", PILL_TONES[tone])}>
      {children}
    </span>
  );
}

const BAR_TONES: Record<Exclude<HarnessTone, "neutral" | "info">, string> = {
  success: "bg-primary",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

/** A 3px meter; `share` is 0..1. */
export function HarnessMeterBar(props: {
  readonly share: number;
  readonly tone?: "success" | "warning" | "destructive";
  readonly label?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, props.share)) * 100);
  return (
    <div
      className="flex h-0.75 shrink-0 rounded-xs bg-secondary"
      role="meter"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <div
        className={cn("h-0.75 rounded-xs", BAR_TONES[props.tone ?? "success"])}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

export function HarnessSectionHeader(props: {
  readonly title: ReactNode;
  readonly note?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex items-baseline gap-2", props.className)}>
      <h2 className="text-harness-nav font-semibold text-label-primary">{props.title}</h2>
      {props.note ? <p className="grow text-label-secondary">{props.note}</p> : null}
    </div>
  );
}

/** Rows inside a hairline-bordered box; each child row draws its own bottom border. */
export function HarnessBorderedList({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col rounded-harness-card border border-border px-3 [&>*:last-child]:border-b-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function HarnessListRow({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("flex h-9 shrink-0 items-center gap-2.5 border-b border-border", className)}>
      {children}
    </div>
  );
}

/** A quiet line for data the server does not serve yet, or a failed read. */
export function HarnessNotice({ children }: { readonly children: ReactNode }) {
  return (
    <p className="rounded-harness-card border border-dashed border-border px-3 py-2.5 text-label-secondary">
      {children}
    </p>
  );
}
