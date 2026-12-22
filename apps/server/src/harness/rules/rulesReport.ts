import { HarnessRule, type HarnessRulesReport } from "@t3tools/contracts/harnessGate";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CountedRow } from "../gate/gateLog.ts";
import { maskSecrets } from "../gate/maskSecrets.ts";
import { OWNER_SECRET } from "../gate/ownerSecrets.ts";

const REASON_LENGTH = 200;
const DAY_MS = 86_400_000;

/** The owner's hooks in `~/.claude/hooks`, by the fixed start of what each says when it refuses. */
const OWNER_HOOKS: ReadonlyArray<{
  readonly says: string;
  readonly rule: HarnessRule;
  readonly file: string;
}> = [
  { says: "SIGN-OFF GATE:", rule: "signOff", file: "smoke_gate.py, protect-paths.sh" },
  { says: "PUSH GUARD:", rule: "pushGuard", file: "smoke_gate.py" },
  { says: "PR GUARD:", rule: "prGuard", file: "smoke_gate.py" },
  { says: "PRODUCTION SMOKE GATE:", rule: "productionSmoke", file: "smoke_gate.py" },
  { says: "SMOKE-TEST GATE:", rule: "smokeTest", file: "smoke-gate.sh" },
  { says: "PEST CAP:", rule: "pestCap", file: "pest_cap.py" },
];

/** Masked first: a cut through the middle of a secret would hide it from the mask. */
const shortReason = (reason: string) =>
  maskSecrets(reason, "prose").replace(/\s+/gu, " ").trim().slice(0, REASON_LENGTH);

/** Which of the owner's hooks refused a tool call, by a failed tool result; the CLI names the hook first. */
export const ownerHookRefusal = (
  output: string,
): { readonly rule: HarnessRule; readonly reason: string } | undefined => {
  const said = output.replace(/^PreToolUse:\S{1,200} hook error: /u, "");
  const hook = OWNER_HOOKS.find(({ says }) => said.startsWith(says));
  return hook && { rule: hook.rule, reason: shortReason(said.slice(hook.says.length)) };
};

const decodeHooks = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      disableAllHooks: Schema.optional(Schema.Unknown),
      hooks: Schema.Struct({
        PreToolUse: Schema.Array(
          Schema.Struct({
            matcher: Schema.optional(Schema.String),
            hooks: Schema.Array(Schema.Struct({ command: Schema.optional(Schema.String) })),
          }),
        ),
      }),
    }),
  ),
);

/** Whether the owner's sign-off hook judges every call of `tool`, by the text of their settings. */
export const signsOffPushes = (settings: string, tool: string): boolean =>
  Option.match(decodeHooks(settings), {
    onNone: () => false,
    onSome: ({ disableAllHooks, hooks }) =>
      disableAllHooks === undefined &&
      hooks.PreToolUse.some(
        ({ matcher = "*", hooks: run }) =>
          ["", "*", tool].some((name) => matcher.split("|").includes(name)) &&
          run.some(({ command }) => /\bsmoke(?:-gate\.sh|_gate\.py)\b/.test(command ?? "")),
      ),
  });

const isRule = Schema.is(HarnessRule);

const ruleOf = (row: CountedRow): HarnessRule | undefined => {
  if (row.rule !== undefined) return isRule(row.rule) ? row.rule : undefined;
  // lines from before the rule was kept: the gate refused only for these two reasons then
  if (row.status === "refused") return row.reason === OWNER_SECRET ? "secrets" : "worktree";
  return row.hosts.length === 0 ? "outside" : "servers";
};

const REFUSED = ["refused", "denied", "hook_refused"];
const LET_THROUGH = ["allowed_once", "allowed_for_session"];
const ASKED = [...LET_THROUGH, "denied", "closed"];

/** `log`: oldest first. */
export const rulesReport = (
  log: ReadonlyArray<CountedRow>,
  { days, now, hooksSince }: { days: number; now: number; hooksSince: number },
): HarnessRulesReport => {
  const rows = new Map<HarnessRule, HarnessRulesReport["rows"][number]>();
  for (const entry of log) {
    const rule = ruleOf(entry);
    if (rule === undefined || entry.at < now - days * DAY_MS) continue;
    const refused = REFUSED.includes(entry.status);
    const asked = ASKED.includes(entry.status);
    if (!refused && !asked) continue;
    const row = rows.get(rule) ?? {
      rule,
      source: OWNER_HOOKS.find((hook) => hook.rule === rule)?.file ?? null,
      count: 0,
      asked: 0,
      letThrough: 0,
      lastReason: null,
      lastAt: 0,
    };
    const reason = refused && entry.reason !== null ? shortReason(entry.reason) : null;
    rows.set(rule, {
      ...row,
      count: row.count + (refused ? 1 : 0),
      asked: row.asked + (asked ? 1 : 0),
      letThrough: row.letThrough + (LET_THROUGH.includes(entry.status) ? 1 : 0),
      lastReason: reason ?? row.lastReason,
      lastAt: reason === null && row.lastReason !== null ? row.lastAt : entry.at,
    });
  }
  const sorted = [...rows.values()].toSorted((a, b) => b.count - a.count || b.asked - a.asked);
  return {
    days,
    refusals: sorted.reduce((sum, { count }) => sum + count, 0),
    hooksSince,
    rows: sorted,
  };
};
