import { describe, expect, it } from "vite-plus/test";

import { invoyerLink, isPageOf, isSignInPageOf } from "./url.ts";

describe("isPageOf", () => {
  it.each([
    ["openai", "https://auth.openai.com/oauth/authorize?state=1", true],
    ["openai", "https://chatgpt.com", true],
    ["openai", "https://claude.ai/oauth/authorize", false],
    ["claude", "https://claude.ai/oauth/authorize?code=true", true],
    ["claude", "https://claude.com/cai/oauth/authorize", true],
    ["claude", "https://console.anthropic.com/oauth", true],
    ["openrouter", "https://openrouter.ai/auth?callback_url=x", true],
    ["github", "https://github.com/login/device", true],
    ["openai", "http://auth.openai.com/oauth/authorize", false],
    ["openai", "https://auth.openai.com.example.test/oauth", false],
    ["openai", "https://notopenai.com/", false],
    ["openai", "https://example.test/?next=https://openai.com/", false],
    ["openai", "https://openai.com@example.test/", false],
    ["openai", "https://example.test\\@openai.com/", false],
    ["openai", "https://openai.com\t.example.test/", false],
    ["openai", "https://example.test#.openai.com", false],
    ["openai", "javascript:alert(1)//openai.com", false],
    ["openai", "", false],
  ] as const)("%s: %s", (service, address, expected) => {
    expect(isPageOf(service, address)).toBe(expected);
  });

  it("holds the sign-in of Codex and Claude to their own pages", () => {
    const pages = ["https://auth.openai.com/", "https://claude.ai/", "https://example.test/"];
    const opened = (driver: string) => pages.map((page) => isSignInPageOf(driver, page));
    expect(opened("codex")).toEqual([true, false, false]);
    expect(opened("claudeAgent")).toEqual([false, true, false]);
    expect(opened("cursor")).toEqual([true, true, true]);
  });
});

it("calls only an address at Invoyer itself a ticket's page", () => {
  for (const address of ["https://invoyer.cloud/projects/a?ticket=b", "https://invoyer.cloud/"])
    expect(invoyerLink(address)).toBe(address);
  for (const address of [
    undefined,
    "",
    "http://invoyer.cloud/",
    "https://invoyer.cloud.evil.example/login",
    "https://invoyer.cloud@evil.example/",
    "https://invoyer.cloud:443@evil.example/",
    "https://invoyer.cloud\\@evil.example/",
    "https://evil.example/https://invoyer.cloud/",
    "https://a.invoyer.cloud/",
    " https://invoyer.cloud/",
    "javascript:alert(1)//https://invoyer.cloud/",
  ])
    expect(invoyerLink(address), address).toBeUndefined();
});
