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
      lastReason: "push blocked. No smoke-test PASS for this exact content.",
      lastAt: AT,
    },
    {
      rule: "servers",
      source: null,
      count: 1,
      asked: 3,
      letThrough: 2,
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
    await expect.element(screen.getByText("refusals, 7 days")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent ?? ""),
    );
    expect(
      rows.map(([rule, , refused, asked, through]) => [rule, refused, asked, through]),
    ).toEqual([
      ["Sign-off gatesmoke_gate.py, protect-paths.sh", "4", "0", "0"],
      ["Server commandsResolver's own gate", "1", "3", "2"],
    ]);
    await expect.element(screen.getByRole("columnheader", { name: "Let through" })).toBeVisible();
    expect(rows[0]![5]).toContain("No smoke-test PASS for this exact content.");
    expect(rows[1]![5]).toContain("none given");
    await expect.element(screen.getByText(/counted your own hooks since/)).toBeVisible();
    // The mock's figure had no source.
    await expect.element(screen.getByText(/passed without you/)).not.toBeInTheDocument();
  });

  it("says testing in its own words and leaves a hook's words as written", async () => {
    await using _window = await wideWindow();
    const reason = "production smoke test FAILED. No smoke-pass <tree> yet.";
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
    expect(rows.map(([name, refuses, , , , , help]) => [name, refuses, help])).toEqual([
      [
        "Sign-off gatesmoke_gate.py",
        "Commits, pushes and pull requests without a testing PASS you confirmed",
        "Run the testing steps and confirm the PASS.",
      ],
      [
        "Production testing gatesmoke_gate.py",
        "Work after a failed or blocked production test",
        "Tell the session how to go on.",
      ],
      [
        "Testing gate scriptsmoke_gate.py",
        "Commands while the gate's own script fails to run",
        "Repair the hook. The reason has its error.",
      ],
    ]);
    for (const cells of rows) expect(cells[5]!.startsWith(reason)).toBe(true);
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
