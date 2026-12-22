import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";

/** Claude's own tools that do work; an MCP tool does unless its name says that it reads. */
const WORKING_TOOLS = new Set([
  "Bash",
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
  "Agent",
  "Task",
  "Workflow",
]);
const WORKING_MCP_TOOL =
  /^mcp__(?!ccd_).+__(?!(?:get|list|read|search|find|query|fetch|resolve)(?:_|$))/u;

const REMINDERS = {
  send: {
    after: 2,
    text: `No plan is pinned for this turn: send the whole plan with ${CCD_TOOL_NAMES.updatePlan} together with your next tool call.`,
  },
  advance: {
    after: 10,
    text: `The pinned plan has not moved for a while: if a step is finished, advance it with ${CCD_TOOL_NAMES.updatePlan} together with your next tool call.`,
  },
} as const;

/**
 * Sessions read the rule to pin a plan and still start without one, so the app says it at the
 * moment it applies. It only adds words to a tool call: the gate and the owner's hooks decide.
 */
function planReminder(): HookCallback {
  let turn: string | undefined;
  let kind: keyof typeof REMINDERS = "send";
  let working = 0;
  let reminded = new Set<keyof typeof REMINDERS>();
  return async (input) => {
    // A subagent of Claude's own shows no plan.
    if (input.hook_event_name !== "PreToolUse" || input.agent_id !== undefined) return {};
    if (input.prompt_id !== turn) {
      turn = input.prompt_id;
      kind = "send";
      working = 0;
      reminded = new Set();
    }
    if (input.tool_name === CCD_TOOL_NAMES.updatePlan) {
      kind = "advance";
      working = 0;
      return {};
    }
    if (!WORKING_TOOLS.has(input.tool_name) && !WORKING_MCP_TOOL.test(input.tool_name)) return {};
    working += 1;
    if (working < REMINDERS[kind].after || reminded.has(kind)) return {};
    reminded.add(kind);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: REMINDERS[kind].text,
      },
    };
  };
}

/** The session's options with the reminder behind the hooks it has, when it has the plan tool. */
export const withPlanReminder = <O extends Pick<Options, "hooks" | "mcpServers">>(options: O): O =>
  options.mcpServers?.ccd_turn === undefined
    ? options
    : {
        ...options,
        hooks: {
          ...options.hooks,
          PreToolUse: [...(options.hooks?.PreToolUse ?? []), { hooks: [planReminder()] }],
        },
      };
