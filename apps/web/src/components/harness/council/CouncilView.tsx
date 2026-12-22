import type {
  HarnessCouncilFinding,
  HarnessCouncilReview,
  HarnessCouncilSeverity,
  HarnessCouncilTarget,
} from "@t3tools/contracts/harnessCouncil";
import { part, plural, T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { HarnessNotice, HarnessPill, type HarnessTone } from "../accounts/HarnessParts";
import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { COUNCIL_TARGET_SCORE, lensScores, reviewsByTicket, verdictCounts } from "./councilModel";

const SEVERITY_TONE: Record<HarnessCouncilSeverity, HarnessTone> = {
  High: "destructive",
  Medium: "warning",
  Low: "neutral",
};

/** Read-only: the owner answers a rejected finding in the ticket's session. */
export function CouncilView({
  reviews,
  error,
}: {
  /** null until the first answer. */
  readonly reviews: ReadonlyArray<HarnessCouncilReview> | null;
  readonly error: string | null;
}) {
  const gt = useGT();
  const [pickedTicket, setPickedTicket] = useState<string | null>(null);
  const tickets = reviewsByTicket(reviews ?? []);
  const ticket =
    pickedTicket !== null && tickets.has(pickedTicket) ? pickedTicket : reviews?.[0]?.ticketCode;
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar
          title={gt`Council`}
          subtitle={gt`Read-only · you answer rejected findings in the ticket's session`}
        />
        {ticket === undefined ? (
          <HarnessContentCard className="text-xs">
            <HarnessNotice>
              {reviews !== null ? (
                <T>
                  No council review is recorded yet. Sessions could not record one before this
                  version, so earlier reviews are only in their chats.
                </T>
              ) : (
                (error ?? <T>Reading council reviews…</T>)
              )}
            </HarnessNotice>
          </HarnessContentCard>
        ) : (
          <HarnessContentCard className="overflow-hidden p-0">
            <TicketCouncil
              key={ticket}
              reviews={tickets.get(ticket)!}
              picker={
                <Select
                  value={ticket}
                  onValueChange={(value) => {
                    if (typeof value === "string") setPickedTicket(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Ticket`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {[...tickets.keys()].map((code) => (
                      <SelectItem key={code} hideIndicator value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
          </HarnessContentCard>
        )}
      </div>
    </SidebarInset>
  );
}

function TicketCouncil({
  reviews,
  picker,
}: {
  /** One ticket's, newest first, at least one. */
  readonly reviews: ReadonlyArray<HarnessCouncilReview>;
  readonly picker: ReactNode;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [picked, setPicked] = useState({ target: reviews[0]!.target, round: reviews[0]!.round });
  const roundsOf = (target: HarnessCouncilTarget) =>
    reviews.filter((review) => review.target === target).toSorted((a, b) => a.round - b.round);
  const rounds = roundsOf(picked.target);
  const review = rounds.find(({ round }) => round === picked.round) ?? reviews[0]!;
  const lenses = lensScores(rounds);
  const counts = verdictCounts(review);
  const missing = gt`not recorded`;
  const targetLabel: Record<HarnessCouncilTarget, string> = {
    plan: gt`Part 1 · spec and plan`,
    diff: gt`Part 2 · ticket diff`,
  };

  return (
    <div className="flex min-h-0 grow overflow-x-auto text-xs">
      <div className="flex w-62 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border px-4 py-5">
        {picker}
        {(["plan", "diff"] as const).map((target) => (
          <div key={target} className="flex flex-col gap-1">
            <p className="pt-2.5 text-2xs font-medium tracking-wide text-label-tertiary uppercase">
              {targetLabel[target]}
            </p>
            {roundsOf(target).map((entry) => {
              const active = entry === review;
              return (
                <button
                  key={entry.round}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPicked({ target, round: entry.round })}
                  className={cn(
                    "flex h-6.5 shrink-0 items-center gap-2 rounded-harness-row px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    active && "bg-accent-subtle font-semibold",
                  )}
                >
                  <span className="grow text-harness-nav text-label-primary">
                    {gt`Round ${{ round: entry.round }}`}
                  </span>
                  <span className="text-2xs text-label-secondary">
                    {gt`${plural({ count: entry.findings.length }, { one: part`${{ count: entry.findings.length }} finding`, other: part`${{ count: entry.findings.length }} findings` })}`}
                  </span>
                </button>
              );
            })}
            {roundsOf(target).length === 0 ? (
              <p className="px-2 text-label-tertiary">{missing}</p>
            ) : null}
          </div>
        ))}
      </div>

      <div className="flex min-w-120 grow basis-0 flex-col gap-4 overflow-y-auto px-7 py-5">
        <section aria-label={gt`Scores`} className="flex flex-col gap-1.5">
          <h2 className="text-lg font-semibold text-label-primary">
            <T>Scores per lens and round</T>
          </h2>
          {lenses.length === 0 ? (
            <p className="text-label-tertiary">{missing}</p>
          ) : (
            <div className="overflow-clip rounded-harness-card border border-border">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-2xs text-label-secondary [&>th]:border-b [&>th]:border-border [&>th]:px-3 [&>th]:py-1.5 [&>th]:font-medium">
                    <th scope="col">
                      <T>Lens</T>
                    </th>
                    {rounds.map(({ round }) => (
                      <th key={round} scope="col">{gt`Round ${{ round }}`}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lenses.map(({ lens, scores }) => (
                    <tr key={lens} className="[&>*]:px-3 [&>*]:py-1.5">
                      <th scope="row" className="font-medium wrap-anywhere text-label-primary">
                        {lens}
                      </th>
                      {scores.map((score, index) => (
                        <td
                          key={rounds[index]!.round}
                          className={cn(
                            "font-mono",
                            score === null
                              ? "text-label-tertiary"
                              : score >= COUNCIL_TARGET_SCORE
                                ? "text-success"
                                : "text-warning",
                          )}
                        >
                          {score === null ? missing : `${score}/10`}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-label={gt`Findings`} className="flex flex-col gap-1.5">
          <h2 className="text-lg font-semibold text-label-primary">
            {gt`Findings of round ${{ round: review.round }}`}
          </h2>
          {review.findings.length === 0 ? (
            <p className="text-label-secondary">
              <T>This round recorded no findings.</T>
            </p>
          ) : (
            <ul className="flex flex-col overflow-clip rounded-harness-card border border-border">
              {review.findings.map((finding) => (
                // An agent can give two findings one id.
                <Finding
                  key={`${finding.id} ${finding.title}`}
                  finding={finding}
                  target={review.target}
                  missing={missing}
                />
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="flex w-70 shrink-0 flex-col gap-3 overflow-y-auto border-l border-border p-4">
        <RailSection title={gt`This round`}>
          <RailRow
            label={gt`Recorded`}
            value={formatDateTimeTimestamp(review.recordedAt, timestampFormat)}
          />
          <RailRow
            label={gt`Files`}
            value={review.diff === null ? missing : String(review.diff.files)}
          />
          <RailRow
            label={gt`Lines`}
            value={review.diff === null ? missing : `+${review.diff.added} −${review.diff.removed}`}
          />
          <RailRow
            label={gt`Reviewer tokens`}
            value={review.tokens === null ? missing : review.tokens.toLocaleString()}
          />
        </RailSection>
        <RailSection title={gt`Verdicts`}>
          <RailRow label={gt`Fixed`} value={String(counts.fixed)} />
          <RailRow label={gt`Parked`} value={String(counts.parked)} />
          <RailRow label={gt`Rejected`} value={String(counts.rejected)} />
        </RailSection>
      </div>
    </div>
  );
}

function Finding({
  finding,
  target,
  missing,
}: {
  readonly finding: HarnessCouncilFinding;
  readonly target: HarnessCouncilTarget;
  readonly missing: string;
}) {
  const gt = useGT();
  const severity: Record<HarnessCouncilSeverity, string> = {
    High: gt`High`,
    Medium: gt`Medium`,
    Low: gt`Low`,
  };
  const rejected = finding.verdict === "rejected";
  return (
    <li
      className={cn(
        "flex flex-col gap-1.5 border-b border-border px-3 py-2 last:border-b-0",
        rejected && "bg-destructive-subtle",
      )}
    >
      <div className="flex items-start gap-3">
        <span className="flex w-16 shrink-0">
          <HarnessPill tone={SEVERITY_TONE[finding.severity]}>
            {severity[finding.severity]}
          </HarnessPill>
        </span>
        <div className="flex min-w-0 grow flex-col">
          <p className="text-harness-nav font-medium wrap-anywhere text-label-primary">
            {finding.title}
          </p>
          <p className="text-2xs wrap-anywhere text-label-secondary">
            <span className="font-mono">{finding.id}</span>
            {" · "}
            {finding.location === null ? (
              gt`place not recorded`
            ) : (
              <span className="font-mono">{finding.location}</span>
            )}
          </p>
        </div>
        {finding.verdict === "fixed" ? (
          <HarnessPill tone="success">
            {/* A plan is not committed, so its fixes have no commit to miss. */}
            {target === "plan"
              ? gt`Fixed`
              : finding.commit === null
                ? gt`Fixed · commit not recorded`
                : gt`Fixed · ${{ commit: finding.commit }}`}
          </HarnessPill>
        ) : (
          <HarnessPill tone={rejected ? "destructive" : "warning"}>
            {rejected ? gt`Rejected` : gt`Parked`}
          </HarnessPill>
        )}
      </div>
      {rejected || finding.claim !== null || finding.reason !== null ? (
        <dl className="flex gap-4 ps-19">
          {(
            [
              [gt`Reviewer's claim`, finding.claim],
              [rejected ? gt`Why it was rejected` : gt`Reason`, finding.reason],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex min-w-0 grow basis-0 flex-col gap-0.75">
              <dt className="text-2xs font-semibold text-label-secondary">{label}</dt>
              <dd
                className={cn(
                  "wrap-anywhere whitespace-pre-line",
                  value === null ? "text-label-tertiary" : "text-label-primary",
                )}
              >
                {value ?? missing}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

function RailSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-1.5 border-b border-border pb-3 last:border-b-0"
    >
      <h2 className="text-2xs font-semibold text-label-secondary">{title}</h2>
      {children}
    </section>
  );
}

function RailRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex">
      <p className="grow text-label-secondary">{label}</p>
      <p className="font-mono text-2xs text-label-primary">{value}</p>
    </div>
  );
}
