import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { expect, it } from "vite-plus/test";

import { chatStep } from "./fixtures.ts";
import { rowEmoji, sessionEmoji } from "./sessionEmoji.ts";

const WORKING = { kind: "working", plan: null } as const;
const NONE = { kind: "none", recap: null, reportsTo: null } as const;
const STAGE = { kind: "stage", stage: 8, stageLabel: null, failed: false, note: null } as const;
const BROKEN = { liveBroken: { why: null } } as const;

it("shows what a chat does before what its thread last did", () => {
  const of = (
    step: HarnessNextStep | null,
    state: Parameters<typeof sessionEmoji>[0]["state"] = "ready",
    rest: Parameters<typeof chatStep>[2] = {},
  ) => sessionEmoji({ state, chat: step === null ? null : chatStep("chat", step, rest) });
  expect(of(STAGE)).toBe("✋");
  expect(of({ ...STAGE, failed: true }, "failed")).toBe("❌");
  expect(of({ kind: "unblock", reason: null })).toBe("⛔");
  expect(of(WORKING, "working")).toBe("🔨");
  expect(of({ ...WORKING, background: null }, "working")).toBe("⏳");
  expect(of({ kind: "units", titles: ["Cart"] })).toBe("⏳");
  // On hold it goes on by itself: nothing failed.
  expect(of({ kind: "held", reason: "limit" }, "limited")).toBe("⏳");
  expect(of({ ...NONE, waitsForChecks: 1 })).toBe("⏳");
  expect(of({ ...NONE, parked: true })).toBe("💤");
  expect(of({ kind: "done" })).toBe("✅");
  expect(of({ kind: "done", ...BROKEN })).toBe("❌");
  const aside = { asideUntil: "2026-12-23T08:00:00.000Z" };
  expect(of(STAGE, "ready", aside)).toBe("💤");
  expect(of(WORKING, "working", aside)).toBe("🔨");
  expect(of(NONE, "ready", { asks: { step: STAGE, text: null } })).toBe("✋");
  expect(of(WORKING, "offline")).toBe("🔌");
  expect(of(NONE, "failed")).toBe("❌");
  expect(of(NONE)).toBeNull();
  expect(of(null)).toBeNull();
});

it("tells the rows of a list apart by their state, and by their step where that says more", () => {
  expect(rowEmoji({ state: "needsYou", now: "Which list?" })).toBe("✋");
  expect(rowEmoji({ state: "needsYou", now: { kind: "unblock", reason: null } })).toBe("⛔");
  expect(rowEmoji({ state: "working", now: WORKING })).toBe("🔨");
  expect(rowEmoji({ state: "working", now: { kind: "units", titles: [] } })).toBe("⏳");
  expect(rowEmoji({ state: "lost", now: WORKING })).toBe("🔌");
  expect(rowEmoji({ state: "lost", now: { ...WORKING, ...BROKEN } })).toBe("❌");
  expect(rowEmoji({ state: "merged", now: "" })).toBe("🔀");
});
