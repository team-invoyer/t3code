import type { HarnessRulesReport } from "@t3tools/contracts/harnessGate";
import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { RulesView } from "./RulesView";

const AT = Date.parse("2026-12-22T10:00:00Z");

const REPORT: HarnessRulesReport = {
  days: 7,
  refusals: 5,
  hooksSince: AT,
  rows: [
    {
      rule: "signOff",
      source: "smoke_gate.py, protect-paths.sh",
      count: 4,
      asked: 0,
      letThrough: 0,
      lastReason: "push blocked. No test PASS for this exact content.",
      lastAt: AT,
    },
    {
      rule: "servers",
      source: null,
      count: 1,
      asked: 3,
      letThrough: 2,
      lastReason: "Not on your list of hosts.",
      lastAt: AT,
    },
    // Its questions count for themselves, whatever became of their reasons.
    {
      rule: "outside",
      source: null,
      count: 0,
      asked: 2,
      letThrough: 1,
      lastReason: null,
      lastAt: AT,
    },
    {
      rule: "merge",
      source: null,
      count: 0,
      asked: 0,
      letThrough: 1,
      lastReason: " ",
      lastAt: AT,
    },
    // It tells nothing, so it is not listed.
    {
      rule: "worktree",
      source: null,
      count: 2,
      asked: 0,
      letThrough: 0,
      lastReason: null,
      lastAt: AT,
    },
  ],
};

async function wideWindow() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

describe("Rules & gates", () => {
  it("lists what each rule refused, asked and let through, with whose rule it is", async () => {
    await using _window = await wideWindow();
    await using screen = await render(<RulesView report={REPORT} error={null} />, {
      router: "/rules",
    });
    await expect.element(screen.getByRole("heading", { name: "5 refusals" })).toBeVisible();
    const rows = [...screen.container.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent ?? ""),
    );
    expect(rows.map((cells) => cells.slice(0, 4))).toEqual([
      ["Sign-off gateprotect-paths.sh", "4", "", ""],
      ["Server commandsResolver's own gate", "1", "3", "2"],
      ["Outside the projectResolver's own gate", "", "2", "1"],
      ["Merge by an agentResolver's own gate", "", "", "1"],
    ]);
    expect(rows.slice(2).map((cells) => cells[4])).toEqual(["", ""]);
    await expect.element(screen.getByRole("columnheader", { name: "Let through" })).toBeVisible();
    expect(rows[0]![4]).toContain("No test PASS for this exact content.");
    // The mock's figure had no source.
    await expect.element(screen.getByText(/passed without you/)).not.toBeInTheDocument();
  });

  it("says testing in its own words, also for a hook named after another one", async () => {
    await using _window = await wideWindow();
    const reason = "production test FAILED.";
    const row = {
      source: "smoke_gate.py",
      count: 1,
      asked: 0,
      letThrough: 0,
      lastReason: reason,
      lastAt: AT,
    };
    const rules = ["signOff", "productionSmoke", "smokeTest"] as const;
    await using screen = await render(
      <RulesView
        report={{ ...REPORT, rows: rules.map((rule) => ({ ...row, rule })) }}
        error={null}
      />,
      { router: "/rules" },
    );
    await expect.element(screen.getByText("Sign-off gate")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("tbody tr")].map((element) =>
      [...element.children].map((cell) => cell.textContent ?? ""),
    );
    expect(rows.map(([name, , , , , help]) => [name, help])).toEqual([
      ["Sign-off gateYour own hook", "Run the testing steps and confirm the PASS."],
      ["Production testing gateYour own hook", "Tell the session how to go on."],
      ["Testing gate scriptYour own hook", "Repair the hook."],
    ]);
    for (const cells of rows) expect(cells[4]!.startsWith(reason)).toBe(true);
  });

  it("tells a quiet week from a failed read", async () => {
    await using _window = await wideWindow();
    await using screen = await render(
      <RulesView report={{ ...REPORT, refusals: 0, rows: [] }} error={null} />,
      { router: "/rules" },
    );
    await expect.element(screen.getByText("Nothing refused")).toBeVisible();
    await screen.rerender(<RulesView report={null} error="The server is not connected." />);
    await expect.element(screen.getByText("The server is not connected.")).toBeVisible();
    await expect.element(screen.getByText("Nothing refused")).not.toBeInTheDocument();
  });
});
