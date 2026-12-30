import { describe, expect, it } from "vite-plus/test";

import {
  collectMobileAssistantTextSelectors,
  writtenSelection,
} from "./assistantCitationSelection";
import { ownerMarkdown } from "./ownerMarkdown";

describe("ownerMarkdown", () => {
  it.each([
    ["**Smoke** test: PASS", "**Test**: PASS"],
    ["Smoke **test** now", "Test now"],
    ["Run `pnpm smoke`, then a smoke run.", "Run `pnpm smoke`, then a test run."],
    [
      "See [the smoke plan](https://example.com/smoke).",
      "See [the test plan](https://example.com/smoke).",
    ],
    ["https://example.com/smoke", "https://example.com/smoke"],
    ["`smoke-step ab12cd34 1/3` Cart opens", "Cart opens"],
    ["**smoke-step ab12cd34 1/3** Cart opens", "Cart opens"],
    [
      "| Smoke test | PASS |\n| - | - |\n| smoke run | `smoke` |",
      "| Test | PASS |\n| - | - |\n| test run | `smoke` |",
    ],
    ["```\nsmoke --all\n```\n\nSmoke NOT RUN", "```\nsmoke --all\n```\n\nTest NOT RUN"],
    ["smoke-pass 111111111111", "111111111111"],
    ["`test-ok 111111111111` Does it work?", "Does it work?"],
    ["Put it live now? go-live origin/main 1a2b3c4d5e6f", "Put it live now?"],
    ["Nothing to see", "Nothing to see"],
  ])("%j shows as %j", (written, shown) => {
    expect(
      ownerMarkdown(written)
        .replace(/ +(?=\S)/g, " ")
        .trim(),
    ).toBe(shown);
  });
});

describe("what no agent wrote", () => {
  const written = "**Smoked** sausages, a smoke detector and a smoke test\n\nmore smoked ham";

  it("shows as it stands, and of an agent's same words only the test changes", () => {
    expect(ownerMarkdown(written, true)).toBe(written);
    expect(ownerMarkdown(written)).toBe(
      "**Smoked** sausages, a smoke detector and a test\n\nmore smoked ham",
    );
  });

  it("is copied as it was written", () => {
    const text = "Smoked sausages, a smoke detector and a test";
    expect(writtenSelection(written, text)).toBe(
      "Smoked sausages, a smoke detector and a smoke test",
    );
    expect(writtenSelection(written, text, true)).toBeNull();
  });
});

describe("a quote of reworded text", () => {
  const reply = "First the test.\n\nThen the **smoke** test of `smoke.sh`: PASS";
  const quote = (text: string) =>
    collectMobileAssistantTextSelectors(reply, "0:0", text).map(({ selector, count }) => [
      selector.text,
      count,
    ]);

  it("holds what the agent wrote", () => {
    expect(quote("Then the test of smoke.sh")).toEqual([["Then the smoke test of smoke.sh", 1]]);
    expect(quote("the test")).toEqual([
      ["the test", 2],
      ["the smoke test", 2],
    ]);
    expect(quote("PASS")).toEqual([["PASS", 1]]);
  });

  it("is what a selection copies", () => {
    expect(writtenSelection(reply, "Then the test of smoke.sh")).toBe(
      "Then the smoke test of smoke.sh",
    );
    expect(writtenSelection(reply, "the test")).toBeNull();
    expect(writtenSelection(reply, "PASS")).toBeNull();
  });
});
