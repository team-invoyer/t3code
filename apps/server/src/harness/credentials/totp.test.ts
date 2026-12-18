import { describe, expect, it } from "@effect/vitest";

import { parseTotp, totpCode } from "./totp.ts";

// RFC 6238 Appendix B: ASCII seeds "12345678901234567890" (SHA1), 32 bytes (SHA256), 64 bytes
// (SHA512), 8 digits, 30 s period.
const base32 = (ascii: string) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const byte of Buffer.from(ascii)) bits += byte.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i < bits.length; i += 5)
    out += alphabet[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return out;
};
const SEEDS = {
  SHA1: "12345678901234567890",
  SHA256: "12345678901234567890123456789012",
  SHA512: "1234567890123456789012345678901234567890123456789012345678901234",
};
const VECTORS: ReadonlyArray<[number, keyof typeof SEEDS, string]> = [
  [59, "SHA1", "94287082"],
  [59, "SHA256", "46119246"],
  [59, "SHA512", "90693936"],
  [1111111109, "SHA1", "07081804"],
  [1111111109, "SHA256", "68084774"],
  [1111111109, "SHA512", "25091201"],
  [1234567890, "SHA1", "89005924"],
  [1234567890, "SHA256", "91819424"],
  [1234567890, "SHA512", "93441116"],
  [20000000000, "SHA1", "65353130"],
  [20000000000, "SHA256", "77737706"],
  [20000000000, "SHA512", "47863826"],
];

describe("totp", () => {
  it.each(VECTORS)("RFC 6238 at %i with %s", (seconds, algorithm, expected) => {
    const parameters = parseTotp(
      `otpauth://totp/test?secret=${base32(SEEDS[algorithm])}&algorithm=${algorithm}&digits=8&period=30`,
    );
    expect(parameters).not.toBeNull();
    expect(totpCode(parameters!, seconds * 1000)).toBe(expected);
  });

  it("reads a bare base32 secret as SHA1, 6 digits, 30 s", () => {
    const parameters = parseTotp(base32(SEEDS.SHA1).toLowerCase());
    expect(totpCode(parameters!, 59_000)).toBe("287082");
  });

  it("rejects secrets it cannot use", () => {
    expect(parseTotp("not base32!")).toBeNull();
    expect(parseTotp("otpauth://hotp/x?secret=GEZDGNBV")).toBeNull();
    expect(parseTotp("otpauth://totp/x?secret=GEZDGNBV&algorithm=MD5")).toBeNull();
  });
});
