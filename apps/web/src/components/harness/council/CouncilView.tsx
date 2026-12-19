import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import {
  findingCounts,
  type CouncilDecision,
  type CouncilFinding,
  type CouncilLens,
  type CouncilReview,
  type CouncilSeverity,
} from "./councilModel";

export interface CouncilViewProps {
  readonly review: CouncilReview;
  readonly decisions: Readonly<Record<string, CouncilDecision>>;
  /** The owner's verdict on a finding Opus rejected; Reopen makes it a Part 3 question. */
  readonly onDecide: (findingId: string, decision: CouncilDecision) => void;
}

const SEVERITY_PILL: Record<CouncilSeverity, string> = {
  high: "bg-destructive-subtle text-destructive",
  medium: "bg-warning-subtle text-warning",
  low: "bg-card text-label-secondary",
};

function lensRing(lens: CouncilLens, target: number) {
  const last = lens.scores.at(-1);
  return last === undefined || last >= target ? "border-success" : "border-warning";
}

export function CouncilView({ review, decisions, onDecide }: CouncilViewProps) {
  const gt = useGT();
  const scored = review.lenses.filter((lens) => lens.part === 2);
  const [selectedId, setSelectedId] = useState(
    () => scored.find((lens) => lens.summary !== null)?.id ?? scored[0]?.id ?? "",
  );
  const selected = review.lenses.find((lens) => lens.id === selectedId);
  const counts = findingCounts(review.findings);
  const lensFindings = review.findings.filter((finding) => finding.lensId === selectedId);
  const rejected = lensFindings.filter((finding) => finding.verdict.kind === "rejected");
  const open = rejected.find((finding) => decisions[finding.id] === undefined);
  const severityLabel: Record<CouncilSeverity, string> = {
    high: gt`High`,
    medium: gt`Medium`,
    low: gt`Low`,
  };
  const below = scored.filter((lens) => (lens.scores.at(-1) ?? 0) < review.target);

  const verdictPill = (finding: CouncilFinding) => {
    const verdict = finding.verdict;
    if (verdict.kind === "fixed")
      return (
        <span className="rounded-md bg-success-subtle px-1.5 text-2xs font-medium text-success">
          {gt`Fixed · ${{ commit: verdict.commit }}`}
        </span>
      );
    if (verdict.kind === "parked")
      return (
        <span className="rounded-md bg-warning-subtle px-1.5 text-2xs font-medium text-warning">
          <T>Parked · not in plan</T>
        </span>
      );
    const decision = decisions[finding.id];
    return (
      <span className="rounded-md border border-destructive bg-card px-1.5 text-2xs font-medium text-destructive">
        {decision === "agree"
          ? gt`Rejected · you agreed`
          : decision === "reopen"
            ? gt`Reopened`
            : gt`Rejected`}
      </span>
    );
  };

  return (
    <div className="flex min-h-0 grow">
      <div className="flex w-62 shrink-0 flex-col gap-1 border-r border-border px-4 py-5">
        <div className="flex items-baseline">
          <p className="grow text-harness-nav font-semibold text-label-primary">
            <T>Fable council</T>
          </p>
          <p className="font-mono text-2xs text-label-secondary">
            {gt`round ${{ round: review.round }}/${{ rounds: review.rounds }}`}
          </p>
        </div>
        <p className="text-xs text-label-secondary">{review.brief}</p>
        {([1, 2] as const).map((part) => (
          <div key={part} className="flex flex-col gap-1">
            <p className="pt-2.5 text-2xs font-medium tracking-wide text-label-tertiary uppercase">
              {part === 1 ? gt`Part 1 · spec and plan` : gt`Part 2 · ticket diff`}
            </p>
            {review.lenses
              .filter((lens) => lens.part === part)
              .map((lens) => {
                const active = lens.id === selectedId;
                const scores = lens.scores;
                return (
                  <button
                    key={lens.id}
                    type="button"
                    aria-pressed={active}
                    disabled={part === 1}
                    onClick={() => setSelectedId(lens.id)}
                    className={cn(
                      "flex h-6.5 shrink-0 items-center gap-2 rounded-harness-row px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      active && "bg-accent-subtle",
                    )}
                  >
                    <span
                      className={cn(
                        "size-3.5 shrink-0 rounded-full",
                        active ? "bg-primary" : cn("border", lensRing(lens, review.target)),
                      )}
                    />
                    <span
                      className={cn(
                        "grow text-harness-nav",
                        part === 1 ? "text-label-secondary" : "text-label-primary",
                        active && "font-semibold",
                      )}
                    >
                      {lens.name}
                    </span>
                    <span className="font-mono text-2xs text-label-secondary">
                      {scores.length === 0 ? (lens.note ?? "") : scores.join(" → ")}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
        <div className="flex items-baseline gap-2 pt-3">
          <p className="text-lg font-semibold text-label-primary">{review.findings.length}</p>
          <p className="text-xs text-label-secondary">
            <T>findings, each checked by Opus</T>
          </p>
        </div>
        <div className="flex gap-0.5 pt-0.5">
          <span className="h-1 rounded-xs bg-success" style={{ flexGrow: counts.fixed }} />
          <span className="h-1 rounded-xs bg-warning" style={{ flexGrow: counts.parked }} />
          <span className="h-1 rounded-xs bg-destructive" style={{ flexGrow: counts.rejected }} />
        </div>
        {(
          [
            ["bg-success", gt`Fixed inside the plan`, counts.fixed],
            ["bg-warning", gt`Parked, outside the plan`, counts.parked],
            ["bg-destructive", gt`Rejected, reason logged`, counts.rejected],
          ] as const
        ).map(([dot, label, count]) => (
          <div key={label} className="flex items-center gap-2 pt-1">
            <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
            <p className="grow text-xs text-label-primary">{label}</p>
            <p className="text-2xs text-label-secondary">{count}</p>
          </div>
        ))}
      </div>

      <div className="flex min-w-0 grow flex-col gap-1 overflow-y-auto px-7 py-5">
        {selected ? (
          <>
            <p className="text-xs font-medium text-accent-text">
              {gt`Lens ${{ index: scored.indexOf(selected) + 1 }} of ${{ count: scored.length }} · Fable · read-only`}
            </p>
            <p className="text-lg font-semibold text-label-primary">{selected.name}</p>
            {selected.summary ? (
              <p className="text-xs text-label-secondary">{selected.summary}</p>
            ) : null}
            <div className="flex gap-2 pt-2">
              {selected.scores
                .map((score, at) => ({ score, round: at + 1 }))
                .map(({ score, round }) => {
                  const last = round === selected.scores.length;
                  const meets = last && score >= review.target;
                  return (
                    <div
                      key={round}
                      className={cn(
                        "flex grow basis-0 items-center gap-2 rounded-harness-card border p-3",
                        meets ? "border-success bg-success-subtle" : "border-border",
                      )}
                    >
                      <p
                        className={cn(
                          "text-xl font-medium",
                          meets ? "text-success" : "text-label-primary",
                        )}
                      >
                        {score}
                        <span className={meets ? undefined : "text-label-tertiary"}>/10</span>
                      </p>
                      <p
                        className={cn(
                          "text-3xs font-semibold tracking-wide uppercase",
                          meets ? "text-success" : "text-label-secondary",
                        )}
                      >
                        {meets ? gt`Round ${{ round }} · meets target` : gt`Round ${{ round }}`}
                      </p>
                    </div>
                  );
                })}
            </div>
            {lensFindings.length > 0 ? (
              <div className="mt-3 flex min-h-0 flex-col overflow-clip rounded-harness-card border border-border">
                <div className="flex h-7 shrink-0 items-center gap-3 border-b border-border bg-muted px-3 text-3xs font-semibold tracking-wide text-label-secondary uppercase">
                  <p className="w-16 shrink-0">
                    <T>Severity</T>
                  </p>
                  <p className="grow">
                    <T>Fable found</T>
                  </p>
                  <p>
                    <T>Opus verdict</T>
                  </p>
                </div>
                {lensFindings.map((finding) => {
                  const verdict = finding.verdict;
                  return (
                    <div
                      key={finding.id}
                      className={cn(
                        "flex flex-col gap-1.5 border-b border-border px-3 py-1.5 last:border-b-0",
                        verdict.kind === "rejected" && "bg-destructive-subtle",
                      )}
                      data-harness-finding={finding.id}
                    >
                      <div className="flex min-h-6 items-center gap-3">
                        <span className="flex w-16 shrink-0">
                          <span
                            className={cn(
                              "rounded-md px-1.5 text-2xs font-medium",
                              SEVERITY_PILL[finding.severity],
                            )}
                          >
                            {severityLabel[finding.severity]}
                          </span>
                        </span>
                        <div className="flex grow flex-col">
                          <p className="text-harness-nav font-medium text-label-primary">
                            {finding.title}
                          </p>
                          <p className="font-mono text-2xs text-label-secondary">
                            {finding.location}
                          </p>
                        </div>
                        {verdictPill(finding)}
                      </div>
                      {verdict.kind === "rejected" ? (
                        <div className="flex gap-4 ps-19">
                          <div className="flex grow basis-0 flex-col gap-0.75">
                            <p className="text-3xs font-semibold tracking-wide text-label-secondary uppercase">
                              <T>Fable</T>
                            </p>
                            <p className="text-xs text-label-primary">{verdict.fable}</p>
                          </div>
                          <div className="flex grow basis-0 flex-col gap-0.75">
                            <p className="text-3xs font-semibold tracking-wide text-destructive uppercase">
                              <T>Opus, why not</T>
                            </p>
                            <p className="text-xs text-label-primary">{verdict.opus}</p>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {open ? (
              <div className="mt-4 flex items-center gap-2 rounded-harness-card border border-border p-3">
                <div className="flex grow flex-col gap-0.5">
                  <p className="text-harness-nav font-semibold text-label-primary">
                    <T>Was Opus right to reject this?</T>
                  </p>
                  <p className="text-xs text-label-secondary">
                    <T>
                      <Var>{open.title}</Var>. Reopen makes it a Part 3 question.
                    </T>
                  </p>
                </div>
                <Button size="xs" variant="outline" onClick={() => onDecide(open.id, "reopen")}>
                  <T>Reopen</T>
                </Button>
                <Button size="xs" onClick={() => onDecide(open.id, "agree")}>
                  <T>Agree</T>
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="flex w-70 shrink-0 flex-col gap-3 border-l border-border p-4">
        <RailSection title={gt`Reviewed diff`}>
          <RailRow label={gt`Ticket branch`} value={review.diff.branch} />
          <RailRow label={gt`Base → HEAD`} value={review.diff.range} />
          <RailRow label={gt`Code`} value={review.diff.code} />
          <RailRow label={gt`Skipped`} value={review.diff.skipped} muted />
        </RailSection>
        <RailSection title={gt`Fable usage`}>
          <div className="flex items-baseline gap-2">
            <p className="font-mono text-lg font-medium text-label-primary">{review.usage.total}</p>
            <p className="text-xs text-label-secondary">
              {gt`tokens · ${{ estimate: review.usage.estimate }}`}
            </p>
          </div>
          <div className="flex h-1 shrink-0 rounded-xs bg-secondary">
            <div
              className="h-1 rounded-xs bg-primary"
              style={{ width: `${Math.round(review.usage.share * 100)}%` }}
            />
          </div>
          {review.usage.parts.map((part) => (
            <RailRow key={part.label} label={part.label} value={part.tokens} />
          ))}
        </RailSection>
        <RailSection title={gt`Into the review packet`} last>
          <RailRow
            label={gt`Scores per lens and round`}
            value={`${scored.length} × ${review.rounds}`}
          />
          <RailRow label={gt`Fixes, deviation log`} value={String(counts.fixed)} />
          <RailRow label={gt`Parked questions, one batch`} value={String(counts.parked)} />
          <RailRow label={gt`Rejected, with Opus's reason`} value={String(counts.rejected)} />
          {below.map((lens) => (
            <p key={lens.id} className="pt-1 text-xs font-semibold text-warning">
              {gt`${{ lens: lens.name }} stayed at ${{ score: lens.scores.at(-1) ?? 0 }}/10`}
            </p>
          ))}
        </RailSection>
      </div>
    </div>
  );
}

function RailSection({
  title,
  last,
  children,
}: {
  readonly title: string;
  readonly last?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn("flex flex-col gap-1.5", !last && "border-b border-border pb-3")}
    >
      <p className="text-2xs font-semibold text-label-secondary">{title}</p>
      {children}
    </section>
  );
}

function RailRow({
  label,
  value,
  muted,
}: {
  readonly label: string;
  readonly value: string;
  readonly muted?: boolean;
}) {
  return (
    <div className="flex">
      <p className="grow text-xs text-label-secondary">{label}</p>
      <p className={cn("font-mono text-2xs", muted ? "text-label-tertiary" : "text-label-primary")}>
        {value}
      </p>
    </div>
  );
}
