// Chrome native messaging: 32-bit little-endian length, then UTF-8 JSON.
// Chrome rejects host→extension messages over 1 MiB; a fill is far smaller,
// so the same cap guards the inbound side against a runaway length prefix.
export const MAX_FRAME_BYTES = 1024 * 1024;

export class FrameError extends Error {}

export function encodeFrame(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > MAX_FRAME_BYTES) throw new FrameError(`frame too large: ${body.length} bytes`);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export function createFrameDecoder() {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const messages = [];
    while (pending.length >= 4) {
      const length = pending.readUInt32LE(0);
      if (length > MAX_FRAME_BYTES) throw new FrameError(`frame too large: ${length} bytes`);
      if (pending.length < 4 + length) break;
      const body = pending.subarray(4, 4 + length).toString("utf8");
      pending = pending.subarray(4 + length);
      try {
        messages.push(JSON.parse(body));
      } catch (cause) {
        throw new FrameError("frame is not JSON", { cause });
      }
    }
    return messages;
  };
}
