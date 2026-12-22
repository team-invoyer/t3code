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
      lastReason: "push blocked. No smoke-test PASS for this exact content.",
      lastAt: AT,
    },
    { rule: "servers", source: null, count: 1, asked: 3, lastReason: null, lastAt: AT },
  ],
};

async function wideWindow() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 900);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

describe("Rules & gates", () => {
  it("lists what each rule refused and asked, with whose rule it is", async () => {
    await using _window = await wideWindow();
    await using screen = await render(<RulesView report={REPORT} error={null} />, {
      router: "/rules",
    });
    await expect.element(screen.getByText("refusals, 7 days")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent ?? ""),
    );
    expect(rows.map(([rule, , refused, asked]) => [rule, refused, asked])).toEqual([
      ["Sign-off gatesmoke_gate.py, protect-paths.sh", "4", "0"],
      ["Server commandsResolver's own gate", "1", "3"],
    ]);
    expect(rows[0]![4]).toContain("No smoke-test PASS for this exact content.");
    expect(rows[1]![4]).toContain("none given");
    await expect.element(screen.getByText(/counted your own hooks since/)).toBeVisible();
    // The mock's figure had no source.
    await expect.element(screen.getByText(/passed without you/)).not.toBeInTheDocument();
  });

  it("tells a quiet week from a failed read", async () => {
    await using _window = await wideWindow();
    await using screen = await render(
      <RulesView report={{ ...REPORT, refusals: 0, rows: [] }} error={null} />,
      { router: "/rules" },
    );
    await expect
      .element(screen.getByText("Nothing was refused or asked in the last 7 days."))
      .toBeVisible();
    await screen.rerender(<RulesView report={null} error="The server is not connected." />);
    await expect.element(screen.getByText("The server is not connected.")).toBeVisible();
    await expect.element(screen.getByText(/Nothing was refused/)).not.toBeInTheDocument();
  });
});
