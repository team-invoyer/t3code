import { describe, expect, it } from "vite-plus/test";
import { createFrameDecoder, encodeFrame, FrameError, MAX_FRAME_BYTES } from "./framing.js";

describe("native messaging framing", () => {
  it("writes a little-endian length prefix", () => {
    const frame = encodeFrame({ type: "fill_result", status: "filled" });
    expect(frame.readUInt32LE(0)).toBe(frame.length - 4);
    expect(JSON.parse(frame.subarray(4).toString("utf8"))).toEqual({
      type: "fill_result",
      status: "filled",
    });
  });

  it("reassembles frames split across chunks and several frames in one chunk", () => {
    const decode = createFrameDecoder();
    const bytes = Buffer.concat([
      encodeFrame({ n: 1 }),
      encodeFrame({ n: "ž" }),
      encodeFrame({ n: 3 }),
    ]);
    const seen = [];
    for (let at = 0; at < bytes.length; at += 3) seen.push(...decode(bytes.subarray(at, at + 3)));
    expect(seen).toEqual([{ n: 1 }, { n: "ž" }, { n: 3 }]);
  });

  it("rejects an oversize length prefix before buffering it", () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(MAX_FRAME_BYTES + 1, 0);
    expect(() => createFrameDecoder()(header)).toThrow(FrameError);
  });

  it("rejects a non-JSON body", () => {
    const body = Buffer.from("{nope");
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length, 0);
    expect(() => createFrameDecoder()(Buffer.concat([header, body]))).toThrow(FrameError);
  });

  it("refuses to encode an oversize message", () => {
    expect(() => encodeFrame({ v: "x".repeat(MAX_FRAME_BYTES) })).toThrow(FrameError);
  });
});
