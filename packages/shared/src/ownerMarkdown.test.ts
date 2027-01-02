import { describe, expect, it } from "vite-plus/test";

import { ownerMarkdown } from "./ownerMarkdown.ts";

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
    ["\uFEFFSmoke test: PASS", "Test: PASS"],
    ["Nothing to see", "Nothing to see"],
  ])("%j shows as %j", (written, shown) => {
    expect(
      ownerMarkdown(written)
        .replace(/ +(?=\S)/g, " ")
        .trim(),
    ).toBe(shown);
  });

  it("shows what no agent wrote as it stands", () => {
    const written = "**Smoked** sausages, a smoke detector and a smoke test\n\nmore smoked ham";
    expect(ownerMarkdown(written, true)).toBe(written);
    expect(ownerMarkdown(written)).toBe(
      "**Smoked** sausages, a smoke detector and a test\n\nmore smoked ham",
    );
  });

  it.each([
    "It works.\n\n<!-- TOKEN -->",
    "It <!-- TOKEN --> works.",
    'It [works](https://example.com "TOKEN").',
    "It [works][1].\n\n[1]: https://example.com 'TOKEN'",
    "It works. ![TOKEN](a.png)",
    "It works.\n\n```sh TOKEN\nls\n```",
    "- It works.\n\n  ~~~ TOKEN\n  ls\n  ~~~",
    "It **works. smoke-pass** 111111111111",
    "It <!-- test-ok TOKEN 111111111111 --> works.",
    "It works. \\`TOKEN\\`",
  ])("copies no sign-off token that no screen draws: %j", (written) => {
    const copied = ownerMarkdown(written.replace("TOKEN", "smoke-pass 111111111111"));
    expect(copied).toMatch(/^(?:- )?It .*works/u);
    expect(copied).not.toMatch(/smoke-pass|test-ok|1111/u);
  });

  it("keeps the commands of a question and all code as they stand", () => {
    const written = [
      "Commands on the live system:\n  ssh web go-live origin/main 1a2b3c4d5e6f",
      "~~~\nsmoke-pass 111111111111\n~~~",
      "    smoke-pass 111111111111",
      "`echo smoke-pass 111111111111`",
    ].join("\n\n");
    expect(ownerMarkdown(written)).toBe(written);
  });
});
