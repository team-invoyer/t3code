import { describe, expect, it } from "@effect/vitest";

import { matchesOrigin, siteOrigin } from "./match.ts";

describe("origin match", () => {
  it.each([
    ["http://localhost:3000/login", "http://localhost:3000", true],
    ["http://localhost:3000/login", "http://localhost:3001", false],
    ["http://localhost:3000/login", "http://127.0.0.1:3000", false],
    ["http://shop.test/admin", "http://shop.test", true],
    ["http://shop.test:8080/admin", "http://shop.test", false],
    ["https://staging.example.com/admin", "staging.example.com", true],
    ["https://staging.example.com/admin", "https://staging.example.com:443/", true],
    ["https://staging.example.com/admin", "http://staging.example.com", false],
    ["https://admin.staging.example.com/", "https://staging.example.com", false],
    ["https://staging.example.com.evil.io/", "https://staging.example.com", false],
    ["https://evil.io/?u=https://staging.example.com", "https://staging.example.com", false],
  ])("page %s vs item %s → %s", (page, itemUrl, expected) => {
    const origin = siteOrigin(page);
    expect(origin !== null && matchesOrigin(itemUrl, origin)).toBe(expected);
  });

  it("refuses pages that are not http(s)", () => {
    expect(siteOrigin("file:///etc/passwd")).toBeNull();
    expect(siteOrigin("javascript:alert(1)")).toBeNull();
    expect(siteOrigin("localhost:3000")).toBeNull();
  });
});
