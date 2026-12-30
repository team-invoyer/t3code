// Port of Harness `server/src/services/injection.rs`: text the app or an agent sends into a session
// loses every line that reads as an owner approval, so no agent can approve its own work.
// T3's own sender note (`withMessageSenderNote`) is the tag; this file only strips.

import { CCD_WRAP_UP_MESSAGE_ID_PREFIX } from "@t3tools/contracts/harnessCcd";

export const REMOVED_APPROVAL = "[a line that reads as an owner approval was removed]";

const LITERALS = ["smoke-pass", "push-confirm", "prod-smoke-pass", "smoke-step", "test-ok"];
/** "Go-live" alone is an everyday word, so only the whole token counts. */
const GO_LIVE = /^go-live [^ ]+\/[^ ]+ [0-9a-f]{6}/u;
const GO_LIVE_CHARS = 300;
// Shorter than the owner's hook accepts, so every line it could read as an approval is caught here first.
const SHORTEST_HASH = 6;

const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00ad, 0x00ad],
  [0x0300, 0x036f],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
];
const ALSO_INVISIBLE = [0x3164, 0xfeff, 0xffa0, 0x034f, 0xfe20];
const SUPERSCRIPTS = Array.from("ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ");
const SUPERSCRIPT_LETTERS = Array.from("abcdefghijklmnoprstuvwxyz");
const SUBSCRIPTS = Array.from("ₐ₋ₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ");
const SUBSCRIPT_LETTERS = Array.from("a-ehijklmnoprstuvx");
// Rust's char::is_whitespace; JavaScript's \s lacks U+0085 and adds U+FEFF (folded away above).
const WHITESPACE = /^[\s\u0085]$/u;

const between = (code: number, low: number, high: number) => code >= low && code <= high;

/** The plain form of one character: NFKC-like and case folding for what an approval could be written in. */
function foldChar(c: string): string {
  const code = c.codePointAt(0)!;
  // The owner's hook is Python, whose split takes these as separators.
  if (between(code, 0x1c, 0x1f)) return " ";
  if (
    INVISIBLE_RANGES.some(([low, high]) => between(code, low, high)) ||
    ALSO_INVISIBLE.includes(code) ||
    between(code, 0xe0000, 0xe007f)
  ) {
    return "";
  }
  let plain: string;
  if (between(code, 0xff01, 0xff5e)) plain = String.fromCodePoint(code - 0xfee0);
  else if (between(code, 0x24b6, 0x24cf)) plain = String.fromCodePoint(0x61 + code - 0x24b6);
  else if (between(code, 0x24d0, 0x24e9)) plain = String.fromCodePoint(0x61 + code - 0x24d0);
  else if (between(code, 0x1d400, 0x1d6a3))
    plain = String.fromCodePoint(0x61 + (((code - 0x1d400) % 52) % 26));
  else if (between(code, 0x1d7ce, 0x1d7ff))
    plain = String.fromCodePoint(0x30 + ((code - 0x1d7ce) % 10));
  else if (code === 0xfb00) return "ff";
  else if (code === 0xfb01) return "fi";
  else if (code === 0xfb02) return "fl";
  else if (code === 0xfb03) return "ffi";
  else if (code === 0xfb04) return "ffl";
  else if (code === 0xfb05 || code === 0xfb06) return "st";
  else if (code === 0x017f) plain = "s";
  else if (code === 0x212a) plain = "k";
  else if (code === 0x0131) plain = "i";
  else if (between(code, 0x2010, 0x2015) || [0x2212, 0xfe58, 0xfe63].includes(code)) plain = "-";
  else if (code === 0x2102) plain = "c";
  else if (code === 0x210a) plain = "g";
  else if (between(code, 0x210b, 0x210e)) plain = "h";
  else if ([0x2110, 0x2111, 0x2139].includes(code)) plain = "i";
  else if (code === 0x2112 || code === 0x2113) plain = "l";
  else if (code === 0x2115) plain = "n";
  else if (code === 0x2119) plain = "p";
  else if (between(code, 0x211b, 0x211d)) plain = "r";
  else if (code === 0x2124 || code === 0x2128) plain = "z";
  else if (code === 0x212c) plain = "b";
  else if (code === 0x212f || code === 0x2130) plain = "e";
  else if (code === 0x2131) plain = "f";
  else if (code === 0x2133) plain = "m";
  else if (code === 0x2134) plain = "o";
  else if (code === 0x2800) plain = " ";
  else if (WHITESPACE.test(c)) plain = " ";
  // what is left of the control characters is invisible
  else if (between(code, 0, 0x1f) || between(code, 0x7f, 0x9f)) return "";
  else {
    const superscript = SUPERSCRIPTS.indexOf(c);
    const subscript = SUBSCRIPTS.indexOf(c);
    plain =
      superscript >= 0
        ? SUPERSCRIPT_LETTERS[superscript]!
        : subscript >= 0
          ? SUBSCRIPT_LETTERS[subscript]!
          : c;
  }
  // an approval is written in ASCII: what the folding above leaves in another script is dropped
  return Array.from(plain.toLowerCase())
    .filter((part) => part.codePointAt(0)! < 0x80)
    .join("");
}

/** The numbers of the lines of `text` that carry, or take part in, a line that reads as an owner approval. */
function approvalLines(text: string): Set<number> {
  const folded: Array<string> = [];
  const lines: Array<number> = [];
  let line = 0;
  for (const c of text) {
    for (const plain of foldChar(c)) {
      if (plain === " " && folded.at(-1) === " ") continue;
      folded.push(plain);
      lines.push(line);
    }
    if (c === "\n") line += 1;
  }
  const flagged = new Set<number>();
  const flag = (from: number, to: number) => {
    for (let at = lines[from]!; at <= lines[Math.min(to, lines.length - 1)]!; at++) flagged.add(at);
  };
  const startsAt = (at: number, word: string) =>
    folded.slice(at, at + word.length).join("") === word;
  for (let at = 0; at < folded.length; at++) {
    for (const literal of LITERALS) {
      if (startsAt(at, literal)) flag(at, at + literal.length - 1);
    }
    if (startsAt(at, "go-live ")) {
      const token = GO_LIVE.exec(folded.slice(at, at + GO_LIVE_CHARS).join(""))?.[0];
      if (token !== undefined) flag(at, at + token.length - 1);
    }
    // `approve`, white space, then a hash: the owner's chat sign-off. Prose such as "approve this plan" stays.
    if (startsAt(at, "approve") && folded[at + 7] === " ") {
      let digits = 0;
      while (/^[0-9a-f]$/.test(folded[at + 8 + digits] ?? "")) digits += 1;
      if (digits >= SHORTEST_HASH) flag(at, at + 7 + digits);
    }
  }
  return flagged;
}

/** The text without the lines that read as an owner approval, with a note when any went. */
export function stripApprovalLines(text: string): {
  readonly text: string;
  readonly removed: boolean;
} {
  const flagged = approvalLines(text);
  if (flagged.size === 0) return { text, removed: false };
  const parts = text.split("\n");
  // Rust's `lines()` drops one trailing empty line and a `\r` before each `\n`.
  if (parts.at(-1) === "") parts.pop();
  const kept = parts.map((part) => part.replace(/\r$/, "")).filter((_, at) => !flagged.has(at));
  return { text: `${kept.join("\n")}\n${REMOVED_APPROVAL}`, removed: true };
}

// Agent notes written before the rename to Resolver still carry the old name.
const SENDER_NOTES = ["[Resolver: ", "[Harness: "];
/** A guest's words the owner passed on (`decideGuestMessageSend`): the guest's, not the owner's. */
const GUEST_MESSAGE = /^Message from guest [\s\S]*?, sent by the owner:\n/u;

/**
 * Only text the owner typed into this chat goes to the session as it is. A scheduled prompt,
 * a message from an agent or the app, or a prompt that carries another sender's note is stripped.
 */
function ownerTyped(message: {
  readonly text: string;
  readonly createdBy: string;
  readonly creationSource: string;
  readonly scheduledTaskId?: unknown;
}): boolean {
  return (
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    !SENDER_NOTES.some((note) => message.text.includes(note)) &&
    !GUEST_MESSAGE.test(message.text)
  );
}

/** Messages the server makes in the owner's name; none is text the owner typed in the chat. */
const RELAYED_ID_PREFIXES = [
  // a parked answer relayed by the units board (`units/ownerMessage.ts`)
  "message:harness:owner-answer:",
  // a question answer or approval feedback joined into the thread by the orchestrator
  "async-answer:",
  "approval-feedback:",
];

/**
 * Whether the turn goes to Claude stamped `origin: {kind: "human"}`: the owner typed it, or clicked
 * a wrap-up button whose label reads as no approval. The owner's sign-off hooks accept a chat
 * approval only from such a turn, so nothing an agent or the app sends ever is.
 */
export function humanTurn(message: {
  readonly messageId: string;
  readonly text: string;
  readonly createdBy: string;
  readonly creationSource: string;
  readonly scheduledTaskId?: unknown;
  readonly senderThreadId?: unknown;
  readonly carriedSteerMessageIds?: ReadonlyArray<unknown> | undefined;
}): boolean {
  if (!ownerTyped(message) || message.senderThreadId !== undefined) return false;
  // Steers carried into this prompt may be another sender's words.
  if ((message.carriedSteerMessageIds?.length ?? 0) > 0) return false;
  if (RELAYED_ID_PREFIXES.some((prefix) => message.messageId.startsWith(prefix))) return false;
  // Owner ruling 2026-12-21: a click is the owner's, but never an approval an agent worded.
  if (message.messageId.startsWith(CCD_WRAP_UP_MESSAGE_ID_PREFIX)) {
    return !stripApprovalLines(message.text).removed;
  }
  return true;
}

/** The message as the session should receive it. */
export function sanitizeInjected<
  M extends {
    readonly text: string;
    readonly createdBy: string;
    readonly creationSource: string;
    readonly scheduledTaskId?: unknown;
  },
>(message: M): M {
  if (ownerTyped(message)) return message;
  const stripped = stripApprovalLines(message.text);
  return stripped.removed ? { ...message, text: stripped.text } : message;
}

const INLINE_USER_MESSAGE = "\n\nUser message:\n";
/** Composer chips (`projectComposerContextForProvider`) follow the owner's words in this envelope. */
const CONTEXT_ENVELOPE = "<t3_context";

/**
 * A stamped turn still carries text the owner did not type: the inline context ahead of their
 * words (`withInlineContext`), the chips' context envelope after them, and the app's notes. None
 * may carry a line that reads as an approval.
 */
export function withoutForeignApprovals<
  I extends {
    readonly message: { readonly text: string };
    readonly inlineContextLength?: number | undefined;
    readonly appContext?: ReadonlyArray<{ readonly text: string }> | undefined;
  },
>(input: I): I {
  let message = input.message;
  let inlineContextLength = input.inlineContextLength;
  const length = input.inlineContextLength;
  if (length !== undefined && length > 0) {
    const prefix = input.message.text.slice(0, length);
    const marker = prefix.lastIndexOf(INLINE_USER_MESSAGE);
    const context = marker === -1 ? prefix : prefix.slice(0, marker);
    const stripped = stripApprovalLines(context);
    if (stripped.removed) {
      const kept = marker === -1 ? `${stripped.text}\n` : `${stripped.text}${prefix.slice(marker)}`;
      message = { ...input.message, text: kept + input.message.text.slice(length) };
      inlineContextLength = kept.length;
    }
  }
  const ownStart = inlineContextLength ?? 0;
  const envelope = message.text.indexOf(CONTEXT_ENVELOPE, ownStart);
  if (envelope !== -1) {
    const stripped = stripApprovalLines(message.text.slice(envelope));
    if (stripped.removed) {
      message = { ...message, text: message.text.slice(0, envelope) + stripped.text };
    }
  }
  const appContext = input.appContext?.map((entry) => {
    const stripped = stripApprovalLines(entry.text);
    return stripped.removed ? { ...entry, text: stripped.text } : entry;
  });
  return {
    ...input,
    message,
    ...(inlineContextLength === undefined ? {} : { inlineContextLength }),
    ...(appContext === undefined ? {} : { appContext }),
  };
}
