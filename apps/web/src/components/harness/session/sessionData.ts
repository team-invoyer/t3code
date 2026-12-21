// oxlint-disable t3code/no-untranslated-copy -- Paper fixture data standing in for server records, not UI copy; removed when the RPC is wired.
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useQuietThreadShellSelector } from "~/state/entities";

import { SMOKE_RUN_SESSION_FIXTURE, type SmokeRun } from "../smoke/smokeData";

export type DeliveryStage = "scoping" | "testing" | "verified";

export interface ShippingGate {
  readonly label: string;
  readonly done: boolean;
}

export interface TicketComment {
  readonly id: string;
  readonly author: string;
  readonly mine: boolean;
  readonly fromClient: boolean;
  readonly internal: boolean;
  readonly when: string;
  readonly body: string;
}

export interface HarnessSessionInfo {
  readonly ticketCode: string;
  readonly ticketTitle: string;
  readonly branch: string;
  /** "clean" or a change count such as "3 changed". */
  readonly treeState: string;
  readonly pullRequest: string | null;
  /** The Invoyer delivery strip: the current stage is the one highlighted. */
  readonly stage: DeliveryStage;
  readonly stageLabel: string;
  /** Internal stage 1–12 for the rail ladder. */
  readonly internalStage: number;
  readonly shipping: {
    readonly gates: ReadonlyArray<ShippingGate>;
    readonly waiting: string;
    readonly action: string | null;
  } | null;
  readonly contextLine: string;
  readonly description: {
    readonly summary: string;
    readonly bullets: ReadonlyArray<string>;
  };
  readonly comments: ReadonlyArray<TicketComment>;
  readonly status: {
    readonly flowchart: ReadonlyArray<{
      readonly label: string;
      readonly state: "done" | "active" | "todo";
    }>;
    readonly parked: ReadonlyArray<string>;
    readonly deviations: ReadonlyArray<string>;
    readonly nextAction: string;
    readonly handoffUpdated: string;
  };
  readonly smokeRun: SmokeRun | null;
}

// shortcut: fixture from Paper G4 until the Harness session RPC is wired (parked P1).
const SESSION_FIXTURE: HarnessSessionInfo = {
  ticketCode: "KAS-042",
  ticketTitle: "Marketplace buyer journey",
  branch: "feature/KAS-042",
  treeState: "clean",
  pullRequest: "PR #18 · open",
  stage: "testing",
  stageLabel: "8 In testing",
  internalStage: 8,
  shipping: {
    gates: [
      { label: "Testing confirmed", done: true },
      { label: "PR #18", done: true },
      { label: "Merged", done: false },
      { label: "Deployed", done: false },
      { label: "Production testing", done: false },
      { label: "Verified live", done: false },
    ],
    waiting: "Waiting for you: the pull request is open, nothing is merged or deployed.",
    action: "Merge and ship",
  },
  contextLine:
    "Part 3 · Testing and shipping · main session · Chrome on · Claude Opus · Main account",
  description: {
    summary:
      "Buyers browse kasdar, add items from several sellers to one cart and pay once. Each seller ships on their own.",
    bullets: [
      "Browse, product page and help pages",
      "Cart and checkout split per seller",
      "Orders, returns and the buyer account",
    ],
  },
  comments: [
    {
      id: "c1",
      author: "Demo Client",
      mine: false,
      fromClient: true,
      internal: false,
      when: "14d ago",
      body: "Pricing looks right on staging, thanks.",
    },
    {
      id: "c2",
      author: "Karolis",
      mine: true,
      fromClient: false,
      internal: false,
      when: "14d ago",
      body: "Deployed to production, verified live.",
    },
    {
      id: "c3",
      author: "Karolis",
      mine: true,
      fromClient: false,
      internal: true,
      when: "4d ago",
      body: "Client answered VAT: per seller line. Logged in the plan and the deviation log.",
    },
  ],
  status: {
    flowchart: [
      { label: "Spec and plan", state: "done" },
      { label: "U0–U6 merged", state: "done" },
      { label: "Testing 7/7 confirmed", state: "done" },
      { label: "PR #18 review", state: "active" },
      { label: "Deploy + production testing", state: "todo" },
    ],
    parked: ["Latvian seller VAT at checkout → answered Dec 14: per seller line."],
    deviations: [
      "Testing step 4 fix: CheckoutSummary.vue only.",
      "Shipping per seller: approved Dec 14.",
    ],
    nextAction: "Owner reviews PR #18; on OK merge, deploy, production testing.",
    handoffUpdated: "14:02",
  },
  smokeRun: SMOKE_RUN_SESSION_FIXTURE,
};

const TICKET_TITLE = /^([A-Z][A-Z0-9]*-\d+)\b[\s·:–-]*(.*)$/;

/** Reads the ticket code a Harness session puts first in its thread title. */
function ticketFromThreadTitle(
  title: string | null | undefined,
): { readonly code: string; readonly title: string } | null {
  const match = title ? TICKET_TITLE.exec(title.trim()) : null;
  return match ? { code: match[1]!, title: match[2] ?? "" } : null;
}

/** The Harness ticket bound to a thread, or null when the thread has no ticket. */
export function useHarnessSession(threadRef: ScopedThreadRef | null): HarnessSessionInfo | null {
  const title = useQuietThreadShellSelector(threadRef, (shell) => shell?.title ?? null);
  const ticket = ticketFromThreadTitle(title);
  if (ticket === null) return null;
  return {
    ...SESSION_FIXTURE,
    ticketCode: ticket.code,
    branch: `feature/${ticket.code}`,
    ticketTitle: ticket.title || SESSION_FIXTURE.ticketTitle,
  };
}
