import { assert, describe, it } from "@effect/vitest";

import { parseHandoff } from "./handoff.ts";

const HANDOFF = `<h2>CURRENT STATE: BRC-042 - Sorting</h2>
<p><strong>Updated:</strong> 2026-12-06</p>
<p><strong>Parked Questions:</strong> open: CSV or XLSX? / CSV; answered: keep sort in URL / yes</p>
<p><strong>Deviation Log:</strong> none</p>
<p><strong>NEXT ACTION:</strong> run the smoke test</p>
<hr />
<h2>SESSION HISTORY</h2>
<p><strong>Parked Questions:</strong> a stale line from history</p>
<ul><li>first</li><li>second &amp; third</li></ul>`;

describe("parseHandoff", () => {
  it("reads current state only, keeping block kinds", () => {
    const handoff = parseHandoff(HANDOFF);
    assert.deepStrictEqual(handoff.parked, [
      "open: CSV or XLSX? / CSV; answered: keep sort in URL / yes",
    ]);
    assert.deepStrictEqual(handoff.deviations, []);
    assert.strictEqual(handoff.nextAction, "run the smoke test");
    assert.deepStrictEqual(handoff.blocks[0], {
      kind: "heading",
      text: "CURRENT STATE: BRC-042 - Sorting",
    });
    assert.deepStrictEqual(
      handoff.blocks.filter((block) => block.kind === "item").map((block) => block.text),
      ["first", "second & third"],
    );
  });

  it("drops scripts, handlers and remote loads; links show web addresses only", () => {
    const handoff = parseHandoff(
      `<p onclick="evil()">hello</p><script>alert(1)</script><img src="https://evil.test/x.png" onerror="alert(2)"><p>&lt;script&gt;</p><p><a href="https://invoyer.cloud/t/1">ticket</a> <a href="javascript:alert(1)">bad</a></p>`,
    );
    assert.deepStrictEqual(
      handoff.blocks.map((block) => block.text),
      ["hello", "<script>", "ticket (https://invoyer.cloud/t/1) bad"],
    );
  });

  it("treats 'none' plus a status word as empty, but keeps sentences starting with none", () => {
    const empty = parseHandoff(
      "<p>Parked Questions: none open</p><p>Deviation Log: None raised.</p><p>NEXT ACTION: None.</p>",
    );
    assert.deepStrictEqual(empty.parked, []);
    assert.deepStrictEqual(empty.deviations, []);
    assert.strictEqual(empty.nextAction, null);
    const listed = parseHandoff(
      "<p>Parked Questions: none. Decisions: none. Deviations: none.</p>",
    );
    assert.deepStrictEqual(listed.parked, []);
    const real = parseHandoff(
      "<p>Parked Questions: Nonexistent file missing</p><p>Deviation Log: None of the units agreed on X</p><p>NEXT ACTION: none yet, then deploy</p>",
    );
    assert.deepStrictEqual(real.parked, ["Nonexistent file missing"]);
    assert.deepStrictEqual(real.deviations, ["None of the units agreed on X"]);
    assert.strictEqual(real.nextAction, "none yet, then deploy");
  });

  it("lists no parked question once the owner answered them", () => {
    const parked = (value: string) =>
      parseHandoff(`<p><strong>Parked Questions:</strong> ${value}</p>`).parked;
    const answered = "ANSWERED 2026-12-22 by Karolis: users who may tick are managers and sales";
    assert.deepStrictEqual(parked(answered), []);
    assert.deepStrictEqual(parked(`none open. ${answered}`), []);
    const both = `open: CSV or XLSX? ${answered}`;
    assert.deepStrictEqual(parked(both), [both]);
  });

  it("reads the coding-start confirmation from CURRENT STATE only", () => {
    const confirmed = (authorization: string, history = "") =>
      parseHandoff(
        `<h2>CURRENT STATE: X</h2><p><strong>Authorization:</strong> ${authorization}</p><h2>SESSION HISTORY</h2>${history}`,
      ).authorizationConfirmed;
    assert.isTrue(confirmed("Confirmed; owner said Start coding, 2026-12-21"));
    assert.isTrue(confirmed("Coding-start confirmation: Confirmed; owner said Start coding"));
    assert.isTrue(confirmed("coding-start confirmed 2026-12-21"));
    // A coordinator's own words, INVR-598.
    assert.isTrue(
      confirmed("Coding-start confirmation CONFIRMED 2026-12-22 (owner: Start coding, scope)"),
    );
    assert.isTrue(confirmed("Coding-start confirmation \u2014 confirmed 2026-12-22"));
    assert.isFalse(confirmed("Coding-start confirmation: Pending"));
    assert.isFalse(confirmed("Coding-start confirmation PENDING"));
    assert.isFalse(confirmed("Coding-start confirmation NOT confirmed"));
    assert.isFalse(confirmed("Coding-start NOT confirmed yet"));
    assert.isFalse(confirmed("Coding-start confirmation: Confirmed / Pending / Unknown"));
    assert.isFalse(confirmed("Confirmed / Pending / Unknown; the owner's words"));
    assert.isFalse(confirmed("Unknown"));
    assert.isFalse(confirmed("Unconfirmed"));
    assert.isFalse(
      confirmed("[Coding-start confirmation: Confirmed / Pending / Unknown]; [the owner's words]"),
    );
    assert.isFalse(confirmed("Pending", "<p>Authorization: Confirmed (an older plan)</p>"));
    assert.isFalse(
      parseHandoff("<h2>SESSION HISTORY</h2><p>Authorization: Confirmed</p>")
        .authorizationConfirmed,
    );
    assert.isFalse(parseHandoff(null).authorizationConfirmed);
  });

  it("survives broken input and stays bounded", () => {
    assert.deepStrictEqual(parseHandoff(null).blocks, []);
    assert.strictEqual(parseHandoff("<p>open <b").blocks[0]?.text, "open <b");
    assert.strictEqual(
      parseHandoff("a &#xZZ; &#999999999; &bogus; b").blocks[0]?.text,
      "a &#xZZ; &#999999999; &bogus; b",
    );
    assert.isAtMost(parseHandoff("<p>ö</p>".repeat(100_000)).blocks.length, 600);
  });
});
