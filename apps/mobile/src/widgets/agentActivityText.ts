import { mSource, msg, plural, part } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";

import type { AgentActivityText } from "./AgentActivity";

function countTable(maxCount: number, format: (count: number) => string) {
  return Object.fromEntries(
    Array.from({ length: maxCount }, (_, index) => [String(index + 1), format(index + 1)]),
  );
}

/** Translated widget copy, with count tables for counts up to `maxCount`. */
export function agentActivityText(
  maxCount: number,
  resolve: MessageResolver = mSource,
): AgentActivityText {
  return {
    outOfDate: resolve(msg("Out of date")),
    failed: resolve(msg({ context: "agent work status" })`Failed`),
    done: resolve(msg({ context: "agent work status" })`Done`),
    workFailed: resolve(msg("Agent work failed")),
    workCompleted: resolve(msg("Agent work completed")),
    statusOutOfDate: resolve(msg("Agent status out of date")),
    approval: resolve(msg({ context: "agent waits for an approval" })`Approval`),
    input: resolve(msg({ context: "agent waits for user input" })`Input`),
    noActiveAgents: resolve(msg("No active agents")),
    activeAgents: countTable(maxCount, (count) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} active agent`,
            other: part`${{ count }} active agents`,
          },
        )}`,
      ),
    ),
    active: countTable(maxCount, (count) =>
      resolve(
        msg({ context: "number of agents working" })`${plural(
          { count },
          {
            one: part`${{ count }} active`,
            other: part`${{ count }} active`,
          },
        )}`,
      ),
    ),
    needAttention: countTable(maxCount, (count) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} needs attention`,
            other: part`${{ count }} need attention`,
          },
        )}`,
      ),
    ),
    needYou: countTable(maxCount, (count) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} needs you`,
            other: part`${{ count }} need you`,
          },
        )}`,
      ),
    ),
  };
}
