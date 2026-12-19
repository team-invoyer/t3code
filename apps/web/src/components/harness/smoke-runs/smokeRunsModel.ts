import type { ScopedThreadRef } from "@t3tools/contracts";

/** One smoke run as the smoke gate records it. No server source yet (parked). */
export interface SmokeRun {
  readonly run: string;
  readonly ticket: string;
  readonly note: string;
  readonly kind: "local" | "production" | "operational";
  readonly passed: number;
  readonly steps: number;
  readonly state: "waitsOnYou" | "needsProdPass" | "staleTree" | "blocked" | "confirmed";
  /** Short reason shown after the state, e.g. "sign-in". */
  readonly stateNote: string | null;
  readonly tree: string;
  /** The chat that runs the smoke test: step answers, packet and evidence live there. */
  readonly thread: ScopedThreadRef;
}
