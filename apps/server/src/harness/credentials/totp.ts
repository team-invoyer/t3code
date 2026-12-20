// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect has no HMAC; this is a pure synchronous digest.
import * as NodeCrypto from "node:crypto";

// RFC 6238 over RFC 4226. The secret is a base32 string or an `otpauth://totp/...` URI, as
// 1Password stores it in an item's one-time password field.

interface TotpParameters {
  readonly secret: Buffer;
  readonly algorithm: "sha1" | "sha256" | "sha512";
  readonly digits: number;
  readonly period: number;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const base32Decode = (input: string): Buffer | null => {
  const clean = input.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (clean === "") return null;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

/** Null when the stored value is not a usable TOTP secret. */
export const parseTotp = (stored: string): TotpParameters | null => {
  const text = stored.trim();
  if (!text.toLowerCase().startsWith("otpauth://")) {
    const secret = base32Decode(text);
    return secret === null ? null : { secret, algorithm: "sha1", digits: 6, period: 30 };
  }
  let uri: URL;
  try {
    uri = new URL(text);
  } catch {
    return null;
  }
  if (uri.host.toLowerCase() !== "totp") return null;
  const secret = base32Decode(uri.searchParams.get("secret") ?? "");
  const algorithm = (uri.searchParams.get("algorithm") ?? "SHA1").toLowerCase();
  const digits = Number(uri.searchParams.get("digits") ?? "6");
  const period = Number(uri.searchParams.get("period") ?? "30");
  if (
    secret === null ||
    (algorithm !== "sha1" && algorithm !== "sha256" && algorithm !== "sha512") ||
    !Number.isInteger(digits) ||
    digits < 6 ||
    digits > 8 ||
    !Number.isInteger(period) ||
    period < 1
  ) {
    return null;
  }
  return { secret, algorithm, digits, period };
};

export const totpCode = (parameters: TotpParameters, nowMillis: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMillis / 1000 / parameters.period)));
  const hmac = NodeCrypto.createHmac(parameters.algorithm, parameters.secret)
    .update(counter)
    .digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** parameters.digits).padStart(parameters.digits, "0");
};
