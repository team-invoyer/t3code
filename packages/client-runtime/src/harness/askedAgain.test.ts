import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { createAskedAtoms, type TellWord } from "./askedAgain.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const step = (kind: "working" | "held" | "none", since: string) =>
  ({ threadId: "chat", step: { kind }, since, asideUntil: null }) as unknown as HarnessChatStep;
const chat = (status: "running" | "completed", completedAt: string | null) =>
  ({
    runtime: {
      status,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("claude"),
      providerName: null,
      lastError: null,
      updatedAt: "",
    },
    latestRun: {
      runId: RunId.make("run-1"),
      status,
      requestedAt: null,
      startedAt: null,
      completedAt,
      assistantMessageId: null,
    },
  }) as unknown as EnvironmentThreadShell;

function setup(first: HarnessChatStep | null, shell: EnvironmentThreadShell | null = null) {
  const registry = AtomRegistry.make();
  const stepAtom = Atom.make(first);
  const shellAtom = Atom.make(shell);
  const asked = createAskedAtoms({ chatStepAtom: () => stepAtom, shellAtom: () => shellAtom })({
    environmentId: EnvironmentId.make("mac-a"),
    threadId: ThreadId.make("chat"),
  });
  registry.mount(asked);
  return {
    step: (next: HarnessChatStep | null) => registry.set(stepAtom, next),
    shell: (next: EnvironmentThreadShell) => registry.set(shellAtom, next),
    note: (...words: ReadonlyArray<TellWord>) => {
      for (const word of words) registry.set(asked, word);
    },
    isAsked: () => registry.get(asked).isAsked,
    isRemark: () => registry.get(asked).isRemark,
  };
}

it("holds from the press until the chat rests again", () => {
  const { isAsked, note, step: stands } = setup(step("none", "10:00"));
  expect(isAsked()).toBe(false);
  note("sent", "told");
  expect(isAsked()).toBe(true);
  stands(step("working", "10:01"));
  vi.advanceTimersByTime(600_000);
  expect(isAsked()).toBe(true);
  stands(step("none", "10:12"));
  expect(isAsked()).toBe(false);
  // It works on something else now.
  stands(step("working", "10:20"));
  expect(isAsked()).toBe(false);
});

it("tells the owner's own words from a question that the chat was asked to put", () => {
  const { isAsked, isRemark, note, step: stands } = setup(step("none", "10:00"));
  note("remark", "told");
  expect([isAsked(), isRemark()]).toEqual([true, true]);
  stands(step("working", "10:01"));
  expect([isAsked(), isRemark()]).toEqual([true, true]);
  stands(step("none", "10:05"));
  expect([isAsked(), isRemark()]).toEqual([false, false]);
  note("sent", "told");
  expect([isAsked(), isRemark()]).toEqual([true, false]);
});

it("holds also when the chat was at work already", () => {
  const { isAsked, note, step: stands } = setup(step("working", "10:00"));
  note("sent", "told");
  expect(isAsked()).toBe(true);
  stands(step("none", "10:05"));
  expect(isAsked()).toBe(false);
});

it("lets the owner ask again when the chat has not begun after a minute", () => {
  const { isAsked, note, step: stands } = setup(step("none", "10:00"));
  note("sent", "told");
  // A limit holds it: the message still waits, but nobody knows for how long.
  stands(step("held", "10:01"));
  vi.advanceTimersByTime(59_000);
  expect(isAsked()).toBe(true);
  vi.advanceTimersByTime(1_000);
  expect(isAsked()).toBe(false);
  note("sent", "told");
  expect(isAsked()).toBe(true);
});

it("takes a chat that starts to work as asked when the answer was lost", () => {
  const { isAsked, note, step: stands } = setup(step("none", "10:00"));
  note("sent");
  // Maybe it never arrived: then the owner can press again.
  expect(isAsked()).toBe(false);
  stands(step("working", "10:01"));
  expect(isAsked()).toBe(true);
  stands(step("none", "10:05"));
  expect(isAsked()).toBe(false);
});

it("forgets what was refused", () => {
  const { isAsked, note, step: stands } = setup(step("none", "10:00"));
  note("sent", "refused");
  stands(step("working", "10:01"));
  expect(isAsked()).toBe(false);
});

it("knows by the chat itself when it rests where the server tells no next step", () => {
  const { isAsked, note, shell } = setup(null, chat("completed", "10:00"));
  note("sent", "told");
  shell(chat("running", null));
  vi.advanceTimersByTime(600_000);
  expect(isAsked()).toBe(true);
  shell(chat("completed", "10:12"));
  expect(isAsked()).toBe(false);
});
