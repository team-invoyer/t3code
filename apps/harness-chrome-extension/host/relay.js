import * as NodeNet from "node:net";
import { createFrameDecoder, encodeFrame } from "./framing.js";

// Contract: U22-contract.md v2 + v3 mirror. The host proves itself with the install secret in
// `hello`, then is a dumb relay of the message types below and nothing else. It never logs,
// stores or inspects message contents beyond the `type` word.
export const MAX_LINE_BYTES = 64 * 1024;
const FROM_SERVER = new Set(["fill", "mirror_start", "mirror_stop"]);
const FROM_EXTENSION = new Set(["fill_result", "mirror_frame", "mirror_state"]);

const typeOf = (message) =>
  typeof message === "object" && message !== null ? message.type : undefined;

export function runHost({ input, output, socketPath, secret, log, retryMs = 2000 }) {
  const decode = createFrameDecoder();
  let socket = null;
  let connected = false;
  let retry;
  let stopped = false;

  return new Promise((resolve) => {
    const stop = (reason) => {
      if (stopped) return;
      stopped = true;
      log(`host stopping: ${reason}`);
      clearTimeout(retry);
      socket?.destroy();
      input.removeListener("data", onInput);
      resolve();
    };

    const relayFromServer = (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        log("dropped non-JSON line from server");
        return;
      }
      if (typeOf(message) === "ready") {
        log("server accepted the host");
        return;
      }
      if (!FROM_SERVER.has(typeOf(message))) {
        log("dropped unknown message from server");
        return;
      }
      output.write(encodeFrame(message));
    };

    const connect = () => {
      if (stopped) return;
      let buffered = "";
      const current = NodeNet.createConnection(socketPath);
      socket = current;
      current.setEncoding("utf8");
      current.on("connect", () => {
        connected = true;
        log("connected to harness server");
        current.write(`${JSON.stringify({ type: "hello", version: 1, secret })}\n`);
      });
      current.on("data", (chunk) => {
        buffered += chunk;
        for (let at = buffered.indexOf("\n"); at !== -1; at = buffered.indexOf("\n")) {
          const line = buffered.slice(0, at);
          buffered = buffered.slice(at + 1);
          if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
            log("server line too long, dropping connection");
            current.destroy();
            return;
          }
          relayFromServer(line);
        }
        if (Buffer.byteLength(buffered) > MAX_LINE_BYTES) {
          log("server line too long, dropping connection");
          current.destroy();
        }
      });
      // `close` follows every error and drives the retry.
      current.on("error", () => {});
      current.on("close", () => {
        if (socket === current) {
          socket = null;
          connected = false;
        }
        if (stopped) return;
        log("harness server not reachable, retrying");
        retry = setTimeout(connect, retryMs);
      });
    };

    const onInput = (chunk) => {
      let messages;
      try {
        messages = decode(chunk);
      } catch {
        stop("bad frame from extension");
        return;
      }
      for (const message of messages) {
        const type = typeOf(message);
        if (!FROM_EXTENSION.has(type)) {
          log("dropped unknown message from extension");
        } else if (!connected || !socket) {
          // Frames come twice a second; only a dropped fill_result is worth a log line.
          if (type === "fill_result") log("dropped fill_result: server not connected");
        } else {
          socket.write(`${JSON.stringify(message)}\n`);
        }
      }
    };

    input.on("data", onInput);
    input.on("end", () => stop("extension closed the port"));
    input.on("error", () => stop("extension port error"));
    connect();
  });
}
