// Port of Harness `server/src/services/injection.rs`: text the app or an agent sends into a session
// loses every line that reads as an owner approval, so no agent can approve its own work.
// T3's own sender note (`withMessageSenderNote`) is the tag; this file only strips.

import { CCD_WRAP_UP_MESSAGE_ID_PREFIX } from "@t3tools/contracts/harnessCcd";
import { stripApprovalLines } from "@t3tools/shared/approvalLines";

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
