/**
 * The handoff (`internal_description`) is HTML written by agents, so it is untrusted: it is
 * reduced to plain blocks of text and no tag, attribute, script or remote load survives.
 * Ported from Harness `handoff.rs`.
 */
import type { TicketHandoff, TicketHandoffBlock } from "@t3tools/contracts/tickets";
import { htmlTextBlocks } from "@t3tools/shared/htmlTextBlocks";

import { parksNothing } from "../units/board.ts";

const HISTORY_HEADING = "SESSION HISTORY";

export function parseHandoff(html: string | null): TicketHandoff {
  const all = htmlTextBlocks(html ?? "");
  const historyAt = all.findIndex(
    (block) => block.kind === "heading" && block.text.includes(HISTORY_HEADING),
  );
  const state = historyAt === -1 ? all : all.slice(0, historyAt);
  const listAfter = (label: string) => {
    const value = valueAfter(state, label);
    return value === null || isNone(value) ? [] : [value];
  };
  const next = valueAfter(state, "NEXT ACTION");
  return {
    blocks: all,
    parked: listAfter("Parked Questions").filter((entry) => !parksNothing(entry)),
    deviations: listAfter("Deviation Log"),
    nextAction: next === null || isNone(next) ? null : next,
    authorizationConfirmed: CONFIRMED.test(valueAfter(state, "Authorization") ?? ""),
  };
}

// "Confirmed …", "Coding-start confirmed …" or "Coding-start confirmation[:] Confirmed …"; never the
// template's "Coding-start confirmation: Confirmed / Pending / Unknown".
const CONFIRMED =
  /^(?:coding-start\s+(?:confirmation\s*[:\u2013\u2014-]?\s*)?)?confirmed\b(?!\s*\/)/iu;

function valueAfter(blocks: ReadonlyArray<TicketHandoffBlock>, label: string): string | null {
  for (const block of blocks) {
    if (block.kind === "heading" || !block.text.startsWith(`${label}:`)) continue;
    const value = block.text.slice(label.length + 1).trim();
    return value === "" ? null : value;
  }
  return null;
}

const isNone = (value: string) =>
  /^none(\s+(open|raised|parked|pending|yet|so far))?[.!]*$/iu.test(value.trim());
