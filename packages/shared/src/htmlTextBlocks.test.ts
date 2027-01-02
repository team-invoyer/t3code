import { describe, expect, it } from "vite-plus/test";

import { htmlTextBlocks } from "./htmlTextBlocks.ts";

const texts = (html: string) => htmlTextBlocks(html).map((block) => block.text);

describe("htmlTextBlocks", () => {
  it("reads Invoyer's text as it was written", () => {
    expect(
      htmlTextBlocks(
        "<p>Kaina &euro;5 &ndash; su PVM</p><script>x</script><ul><li>Šlepetės</li></ul>",
      ),
    ).toEqual([
      { kind: "paragraph", text: "Kaina €5 – su PVM" },
      { kind: "item", text: "Šlepetės" },
    ]);
    expect(texts("&bdquo;a&ldquo; &rdquo; &laquo;b&raquo; it&rsquo;s &mdash; c&hellip;")).toEqual([
      "„a“ ” «b» it’s — c…",
    ]);
  });

  it("keeps no script, also in odd casing, unclosed, or after letters that change length", () => {
    expect(texts("a<SCRIPT>evil()</ScRiPt>b")).toEqual(["ab"]);
    expect(texts("a<script>evil()")).toEqual(["a"]);
    // "İ" in lower case is two characters long.
    expect(texts(`${"İ".repeat(9)}<style>${"İ".repeat(9)}</style>end`)).toEqual([
      `${"İ".repeat(9)}end`,
    ]);
  });

  it("reads the letters and signs an editor writes as names", () => {
    expect(texts("&Scaron;lepet&#279;s, i&scaron;pardavimas 2 &times; 5 &deg;")).toEqual([
      "Šlepetės, išpardavimas 2 × 5 °",
    ]);
  });
  it("knows no entity by a name every object has", () => {
    expect(texts("&valueOf; &amp;")).toEqual(["&valueOf; &"]);
  });
});
