// oxlint-disable t3code/no-untranslated-copy -- Paper fixture data standing in for server records, not UI copy; removed when the RPC is wired.
import { useState } from "react";

export type SmokeStepState = "pass" | "asking" | "pending" | "paused" | "feedback";

export interface SmokeStep {
  readonly n: number;
  readonly title: string;
  readonly state: SmokeStepState;
  /** A note under the row, e.g. the earlier feedback of a step that passed on rerun. */
  readonly note?: string;
  readonly rerun?: boolean;
}

export interface SmokeCapture {
  /** The tab URL in the owner's real Chrome. */
  readonly url: string;
  readonly tab: number;
}

export interface SmokeRun {
  readonly id: string;
  readonly ticketCode: string;
  readonly ticketTitle: string;
  readonly branch: string;
  readonly head: string;
  readonly tree: string;
  readonly tests: number;
  readonly fixes: number;
  readonly account: string;
  /** Claude in Chrome reaches the owner's headed Chrome. There is no other browser. */
  readonly chromeConnected: boolean;
  readonly steps: ReadonlyArray<SmokeStep>;
  readonly current: {
    readonly n: number;
    readonly title: string;
    readonly criterion?: string;
    /** The page the step opens in the owner's Chrome. */
    readonly url?: string;
    readonly action: string;
    readonly expected: string;
    readonly actual: string | null;
    readonly matches: boolean;
  } | null;
  readonly capture: SmokeCapture | null;
  /** The tree hash the owner's final `smoke-pass` click confirms. */
  readonly passTree: string;
}

export type SmokeAnswer =
  | { readonly kind: "pass" }
  | { readonly kind: "feedback"; readonly note: string };

// shortcut: Paper fixtures until the smoke run RPC is wired (parked P1).
export const SMOKE_RUN_SESSION_FIXTURE: SmokeRun = {
  id: "3f9a2c1e",
  ticketCode: "KAS-042",
  ticketTitle: "Marketplace buyer journey",
  branch: "feature/KAS-042",
  head: "8c41e02",
  tree: "8c41e02",
  tests: 412,
  fixes: 1,
  account: "Main",
  chromeConnected: true,
  steps: [
    { n: 1, title: "Cart with sellers from LT and LV", state: "pass" },
    { n: 2, title: "VAT line per seller at checkout", state: "pass" },
    { n: 3, title: "Shipping split per seller", state: "pass" },
    {
      n: 4,
      title: "Order summary total VAT, mobile",
      state: "pass",
      note: "Feedback first: VAT line cut off at 375 px · fixed, asked again",
    },
    { n: 5, title: "Invoice PDF shows both VAT rates", state: "asking" },
    { n: 6, title: "Order email in Mailpit", state: "pending" },
    { n: 7, title: "LT-only cart unchanged", state: "pending" },
  ],
  current: {
    n: 5,
    title: "Invoice PDF shows both VAT rates",
    action: "Opened order #1042 in your Chrome, downloaded the invoice.",
    expected: "LT 21% and LV 21% lines, one per seller.",
    actual: "Both lines shown, totals match the cart.",
    matches: true,
  },
  capture: { url: "kas.test/orders/1042", tab: 2 },
  passTree: "8c41e02",
};

const PLAN_STEPS: ReadonlyArray<SmokeStep> = [
  { n: 1, title: "Sign up with email", state: "pass" },
  { n: 2, title: "Verify email in Mailpit", state: "pass" },
  { n: 3, title: "Enrol two-factor code", state: "pass" },
  { n: 4, title: "Add a passkey", state: "pass", rerun: true },
  { n: 5, title: "Create a workspace", state: "pass" },
  { n: 6, title: "Invite a member", state: "pass" },
  { n: 7, title: "Member cannot open billing", state: "pass" },
  { n: 8, title: "Find company by code", state: "asking" },
  { n: 9, title: "Add company manually", state: "pending" },
  { n: 10, title: "Edit company, history row", state: "pending" },
  { n: 11, title: "Archive company, confirm", state: "pending" },
  { n: 12, title: "Leave workspace", state: "pending" },
  { n: 13, title: "Dark mode pass", state: "pending" },
  { n: 14, title: "Lithuanian texts", state: "pending" },
];

const RUN_PAGE_FIXTURE: SmokeRun = {
  id: "7c2e91a4",
  ticketCode: "INVOYER-021",
  ticketTitle: "Workspaces, roles and companies",
  branch: "feature/INVOYER-021",
  head: "a41c09e",
  tree: "3f9a1c0e",
  tests: 565,
  fixes: 1,
  account: "Main",
  chromeConnected: true,
  steps: PLAN_STEPS,
  current: {
    n: 8,
    title: "Find company by code",
    criterion: "AC-5",
    url: "invoyer-rs.test/companies/create",
    action:
      "Claude typed 110053842 in Companies → Add, pressed Look up, and waited for the registry answer.",
    expected:
      "Name, VAT and registered address fill in from the registry within 3 s. No error toast.",
    actual: "All three fields filled in 1.2 s. Console clean, 1 request to the registry, 200.",
    matches: true,
  },
  capture: { url: "invoyer-rs.test/companies/create", tab: 3 },
  passTree: "3f9a1c0e",
};

const RUN_PAGE_DISCONNECTED: SmokeRun = {
  ...RUN_PAGE_FIXTURE,
  chromeConnected: false,
  steps: PLAN_STEPS.map((step) => (step.n === 8 ? { ...step, state: "paused" } : step)),
  current: {
    ...RUN_PAGE_FIXTURE.current!,
    action:
      "Next: type 110053842 in Companies → Add, press Look up, and wait for the registry answer. Not started.",
    actual: null,
    matches: false,
  },
  capture: null,
};

const RUN_FIXTURES: Record<string, SmokeRun> = {
  [SMOKE_RUN_SESSION_FIXTURE.id]: SMOKE_RUN_SESSION_FIXTURE,
  [RUN_PAGE_FIXTURE.id]: RUN_PAGE_FIXTURE,
  // Paper 09b: the same run with Chrome disconnected.
  [`${RUN_PAGE_FIXTURE.id}-offline`]: RUN_PAGE_DISCONNECTED,
};

export function smokeRunFixture(id: string): SmokeRun | null {
  return RUN_FIXTURES[id] ?? null;
}

export const passedCount = (run: SmokeRun) =>
  run.steps.filter((step) => step.state === "pass").length;

export interface SmokeRunControls {
  readonly run: SmokeRun;
  /** The owner's click on Pass or Feedback for the current step. */
  readonly answer: (answer: SmokeAnswer) => void;
  /** The owner's click on the final `smoke-pass` confirmation. */
  readonly confirmPass: (confirmed: boolean) => void;
  readonly passConfirmed: boolean | null;
  readonly reconnectChrome: () => void;
}

/**
 * The run and the owner's click actions. Answers stay local until the smoke RPC is wired:
 * they advance the fixture so the screen walks like the real run.
 */
export function useSmokeRunControls(initial: SmokeRun): SmokeRunControls {
  const [state, setState] = useState({ source: initial, run: initial });
  const [passConfirmed, setPassConfirmed] = useState<boolean | null>(null);
  const run = state.source === initial ? state.run : initial;
  if (state.source !== initial) setState({ source: initial, run: initial });

  const answer = (value: SmokeAnswer) => {
    const current = run.current;
    if (current === null || !run.chromeConnected) return;
    const steps = run.steps.map((step) => {
      if (step.n === current.n) {
        return value.kind === "pass"
          ? { ...step, state: "pass" as const }
          : { ...step, state: "feedback" as const, note: value.note };
      }
      if (value.kind === "pass" && step.n === current.n + 1)
        return { ...step, state: "asking" as const };
      return step;
    });
    const next = value.kind === "pass" ? steps.find((step) => step.n === current.n + 1) : undefined;
    setState({
      source: initial,
      run: {
        ...run,
        steps,
        current:
          value.kind === "feedback"
            ? current
            : next
              ? {
                  n: next.n,
                  title: next.title,
                  action: "",
                  expected: "",
                  actual: null,
                  matches: false,
                }
              : null,
      },
    });
  };

  return {
    run,
    answer,
    confirmPass: setPassConfirmed,
    passConfirmed,
    // shortcut: reconnect is a no-op until the Claude in Chrome bridge (U21) lands.
    reconnectChrome: () => {},
  };
}
