// Ported from Harness `server/src/services/rollover.rs`: what decides a context rollover and
// the two messages it sends. The supervisor (U6b) runs the steps.

import { testTokenIn } from "../steps/signoff.ts";

export const HANDOFF_REQUEST =
  "Your context is nearly full, so this work continues in a fresh session. Write the handoff now and reply with nothing else. " +
  "Cover: the goal, the decisions made, the state of the work, the files touched, open questions, and the exact next action. " +
  "If this session has an Invoyer ticket, bring the ticket's handoff up to date first, as the owner's rules require.";

export const CONTINUE_AFTER_LIMIT =
  "Your last turn was cut off by a usage limit and this session now runs on another account. " +
  "Continue from where you stopped. Do not repeat steps that are already finished, and check the state of the work before redoing anything.";

export interface TurnUsage {
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  /** What the turn's last request held; the four counts above add up over every request. */
  readonly contextTokens: number | null;
}

/** How full the context is, 0..1. A stopped turn reports no usage: that is no reading, not an empty context. */
export function contextFill(usage: TurnUsage, window: number | null): number | null {
  const held =
    usage.contextTokens ??
    usage.inputTokens +
      usage.cacheCreationInputTokens +
      usage.cacheReadInputTokens +
      usage.outputTokens;
  if (window === null || window <= 0 || held <= 0) return null;
  return Math.min(held / window, 1);
}

/** The first message of the fresh session: the handoff, and where the old session's record is. */
export function resumePrompt(input: {
  readonly oldSession: string;
  readonly claudeSessionId: string;
  readonly transcript: string | null;
  readonly ticket: string | null;
  readonly handoff: string;
}): string {
  return [
    `You are continuing the work of session ${input.oldSession} in a fresh session, because that one's context was nearly full. Its handoff follows. Start working on the current task at once.`,
    ...(input.ticket === null ? [] : [`Ticket: ${input.ticket}`]),
    `Old session id: ${input.claudeSessionId}`,
    ...(input.transcript === null
      ? []
      : [`Old transcript, for details the handoff lacks: ${input.transcript}`]),
    "",
    `Handoff:\n${input.handoff}`,
  ].join("\n");
}

/** Where the CLI keeps a transcript: the folder path with every non-alphanumeric character as `-`. */
export function transcriptPath(home: string, cwd: string, claudeSessionId: string): string {
  return `${home}/.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, "-")}/${claudeSessionId}.jsonl`;
}

export interface SmokeStep {
  readonly run: string;
  readonly n: number;
  readonly total: number;
}

/** The `smoke-step <run> <n>/<N>` a question names; the run is 8 hex characters. */
export function smokeStep(text: string): SmokeStep | null {
  for (const match of text.matchAll(/smoke-step\s+(\S+)\s+(\d+)\/(\d+)/g)) {
    const [, run, n, total] = match;
    if (run !== undefined && /^[0-9a-fA-F]{8}$/.test(run)) {
      return { run, n: Number(n), total: Number(total) };
    }
  }
  return null;
}

/** The step a question is, for the rule below; one about a test's result is a run of its own. */
export const ownersStep = (text: string): SmokeStep | null =>
  smokeStep(text) ?? (testTokenIn(text) === null ? null : { run: "", n: 1, total: 1 });

/**
 * A smoke run keeps all its step answers in one transcript for the owner's hooks, so no
 * rollover cuts it: not while its newest step is open or answered this turn, and not before
 * the last step has been asked.
 */
export function smokeRunBlocks(
  newest: { readonly step: SmokeStep; readonly open: boolean; readonly thisTurn: boolean } | null,
): boolean {
  return newest !== null && (newest.open || newest.thisTurn || newest.step.n < newest.step.total);
}
