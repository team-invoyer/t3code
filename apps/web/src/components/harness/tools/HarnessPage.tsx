import { msg, useMessages } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";

/** One Harness screen: top bar over the white content card (Paper "Main"). */
export function HarnessPage(props: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly action?: ReactNode;
  /** Screens with a right rail lay out their own columns, without card padding. */
  readonly bare?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={props.title} subtitle={props.subtitle} action={props.action} />
        <HarnessContentCard className={cn("gap-4", props.bare && "flex-row gap-0 p-0")}>
          {props.children}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}

const PILL_TONES = {
  primary: "bg-primary text-primary-foreground",
  secondary: "bg-secondary text-label-primary",
  outline: "border border-border bg-card text-label-primary",
  destructive: "border border-border bg-card text-destructive",
  accent: "bg-accent-subtle text-accent-text",
} as const;

/** Paper's round 24/26 px buttons; T3's Button sizes stop at 28 px. */
export function PillButton({
  tone = "secondary",
  tall = false,
  className,
  ...props
}: ComponentProps<"button"> & {
  readonly tone?: keyof typeof PILL_TONES;
  readonly tall?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-64",
        tall ? "h-6.5 px-3" : "h-6",
        PILL_TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

/** The top-bar primary action, e.g. "+ New task". */
export function TopBarAction(props: ComponentProps<"button">) {
  return (
    <PillButton tone="primary" tall {...props}>
      <svg
        aria-hidden="true"
        viewBox="0 0 12 12"
        className="size-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <path d="M6 1.5V10.5M1.5 6H10.5" />
      </svg>
      {props.children}
    </PillButton>
  );
}

export function PageHeading(props: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 grow items-baseline gap-2.5">
        <h2 className="shrink-0 text-lg leading-6 font-semibold text-label-primary">
          {props.title}
        </h2>
        {props.description ? (
          <p className="min-w-0 truncate text-xs text-label-secondary">{props.description}</p>
        ) : null}
      </div>
      {props.actions}
    </div>
  );
}

export function SectionHeading(props: {
  readonly title: ReactNode;
  readonly note?: ReactNode;
  readonly end?: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2">
      <h3 className="text-harness-nav font-semibold text-label-primary">{props.title}</h3>
      {props.note ? (
        <p className="grow text-xs text-label-secondary">{props.note}</p>
      ) : (
        <span className="grow" />
      )}
      {props.end}
    </div>
  );
}

/** A bordered list; rows separate themselves with a bottom border. */
export function ListBox({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col rounded-harness-card border border-border px-3", className)}
      {...props}
    />
  );
}

export const ROW = "flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0";
export const HEAD_ROW =
  "flex h-7.5 shrink-0 items-center gap-3 border-b border-border text-2xs leading-3.5 font-medium text-label-tertiary";

const STAGE_TONES = {
  info: "bg-info-subtle text-info",
  accent: "bg-accent-subtle text-accent-text",
  success: "bg-success-subtle text-success",
  destructive: "bg-destructive-subtle text-destructive",
} as const;

export function stageTone(stage: number): keyof typeof STAGE_TONES {
  if (stage === 13) return "destructive";
  if (stage === 12) return "success";
  if (stage <= 5) return "info";
  return "accent";
}

export function Pill(props: {
  readonly tone: keyof typeof STAGE_TONES | "warning" | "muted";
  readonly children: ReactNode;
}) {
  const tone =
    props.tone === "warning"
      ? "bg-warning-subtle text-warning"
      : props.tone === "muted"
        ? "bg-secondary text-label-secondary"
        : STAGE_TONES[props.tone];
  return (
    <span className={cn("inline-flex rounded-md px-1.5 text-2xs leading-4 font-medium", tone)}>
      {props.children}
    </span>
  );
}

/** Invoyer's `internal_stage` names, for rows that carry only the number. */
const STAGE_NAMES: Record<number, string> = {
  1: msg("Not started"),
  2: msg("Scoped"),
  3: msg("Spec approved"),
  4: msg("Plan created"),
  5: msg("UI approved"),
  6: msg("In development"),
  7: msg("Ready for testing"),
  8: msg("In testing"),
  9: msg("Accepted"),
  10: msg("Ready for shipping"),
  11: msg("Shipped"),
  12: msg("Verified live"),
  13: msg("Blocked"),
};

export function StagePill(props: { readonly stage: number; readonly label: string | null }) {
  const m = useMessages();
  const name = STAGE_NAMES[props.stage];
  return (
    <Pill tone={stageTone(props.stage)}>
      {props.stage} {props.label ?? (name ? m(name) : null)}
    </Pill>
  );
}

export function Dot(props: {
  readonly tone: "primary" | "success" | "warning" | "destructive" | "muted";
}) {
  const tone = {
    primary: "bg-primary",
    success: "bg-success",
    warning: "bg-warning",
    destructive: "bg-destructive",
    muted: "bg-input",
  }[props.tone];
  return <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", tone)} />;
}

export function ErrorLine(props: { readonly children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-md bg-destructive-subtle px-2 py-1.5 text-xs text-destructive"
    >
      {props.children}
    </p>
  );
}

export function Muted(props: { readonly children: ReactNode }) {
  return <p className="text-xs text-label-tertiary">{props.children}</p>;
}
