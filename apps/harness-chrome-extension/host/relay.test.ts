import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodeEvents from "node:events";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createFrameDecoder, encodeFrame } from "./framing.js";
import { MAX_LINE_BYTES, runHost } from "./relay.js";

const SENTINEL = "s3ntinel-Pa55-do-not-leak";
const SECRET = "install-secret-0123456789abcdef0123456789";
const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

// Closing a listening unix-socket server unlinks the socket file.
const socketPath = () => `${NodeOS.tmpdir()}/hch-${NodeCrypto.randomUUID().slice(0, 8)}.sock`;

// Fake Harness server half of U22-contract.md: NDJSON over a unix socket.
function fakeServer(path: string) {
  const server = NodeNet.createServer();
  cleanups.push(() => server.close());
  const peers: Array<{ socket: NodeNet.Socket; lines: AsyncIterator<string> }> = [];
  const waiting: Array<(peer: (typeof peers)[number]) => void> = [];
  server.on("connection", (socket) => {
    socket.setEncoding("utf8");
    const queue: string[] = [];
    const readers: Array<(line: string) => void> = [];
    let buffered = "";
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (let at = buffered.indexOf("\n"); at !== -1; at = buffered.indexOf("\n")) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        const reader = readers.shift();
        if (reader) reader(line);
        else queue.push(line);
      }
    });
    const peer = {
      socket,
      lines: {
        next: () =>
          new Promise<IteratorResult<string>>((resolve) => {
            const line = queue.shift();
            if (line !== undefined) resolve({ value: line, done: false });
            else readers.push((value) => resolve({ value, done: false }));
          }),
      },
    };
    const waiter = waiting.shift();
    if (waiter) waiter(peer);
    else peers.push(peer);
  });
  return {
    listen: () => new Promise<void>((resolve) => server.listen(path, resolve)),
    nextPeer: () =>
      new Promise<(typeof peers)[number]>((resolve) => {
        const peer = peers.shift();
        if (peer) resolve(peer);
        else waiting.push(resolve);
      }),
  };
}

// Chrome's side of the port: frames in on the host's stdin, frames out on its stdout.
function fakeExtension() {
  const input = new NodeEvents.EventEmitter();
  const decode = createFrameDecoder();
  const received: unknown[] = [];
  const readers: Array<(message: unknown) => void> = [];
  const output = {
    write: (chunk: Buffer) => {
      for (const message of decode(chunk)) {
        const reader = readers.shift();
        if (reader) reader(message);
        else received.push(message);
      }
      return true;
    },
  };
  return {
    input,
    output,
    send: (message: unknown) => input.emit("data", encodeFrame(message)),
    sendRaw: (bytes: Buffer) => input.emit("data", bytes),
    close: () => input.emit("end"),
    next: () =>
      new Promise<unknown>((resolve) => {
        const message = received.shift();
        if (message !== undefined) resolve(message);
        else readers.push(resolve);
      }),
    received,
  };
}

const fill = {
  type: "fill",
  id: "f1",
  tabId: 12,
  expectedOrigin: "http://localhost:8000",
  fields: [
    { kind: "username", value: "tester" },
    { kind: "password", value: SENTINEL },
  ],
};

describe("native host relay", () => {
  it("says hello, relays fill to the extension and fill_result to the server, and logs no values", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    await server.listen();
    const extension = fakeExtension();
    const log: string[] = [];
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: (line: string) => log.push(line),
    });

    const peer = await server.nextPeer();
    expect(JSON.parse((await peer.lines.next()).value)).toEqual({
      type: "hello",
      version: 1,
      secret: SECRET,
    });

    peer.socket.write(`${JSON.stringify({ type: "ready" })}\n`);

    peer.socket.write("not json\n");
    peer.socket.write(`${JSON.stringify({ type: "debug", value: SENTINEL })}\n`);
    peer.socket.write(`${JSON.stringify(fill)}\n`);
    expect(await extension.next()).toEqual(fill);

    extension.send({ type: "something_else", id: "f1" });
    extension.send({
      type: "fill_result",
      id: "f1",
      status: "filled",
      filled: ["username", "password"],
    });
    expect(JSON.parse((await peer.lines.next()).value)).toEqual({
      type: "fill_result",
      id: "f1",
      status: "filled",
      filled: ["username", "password"],
    });

    extension.close();
    await done;
    expect(extension.received).toEqual([]);
    expect(log.join("\n")).not.toContain(SENTINEL);
    expect(log.join("\n")).not.toContain("tester");
    expect(log.join("\n")).not.toContain(SECRET);
    expect(log).toContain("server accepted the host");
    expect(
      log.filter((line) => line.startsWith("dropped unknown message from server")),
    ).toHaveLength(1);
  });

  it("relays mirror start/stop down and frames (over 64 KiB) and states up", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    await server.listen();
    const extension = fakeExtension();
    const log: string[] = [];
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: (line: string) => log.push(line),
    });
    const peer = await server.nextPeer();
    await peer.lines.next();
    peer.socket.write(`${JSON.stringify({ type: "ready" })}\n`);

    peer.socket.write(`${JSON.stringify({ type: "mirror_start", tabId: 12 })}\n`);
    expect(await extension.next()).toEqual({ type: "mirror_start", tabId: 12 });
    const frame = {
      type: "mirror_frame",
      tabId: 12,
      jpeg: "j".repeat(MAX_LINE_BYTES * 4),
      url: "https://shop.test/orders/1",
      title: "Order",
    };
    extension.send(frame);
    expect(JSON.parse((await peer.lines.next()).value)).toEqual(frame);
    extension.send({ type: "mirror_state", tabId: 12, state: "paused" });
    expect(JSON.parse((await peer.lines.next()).value)).toEqual({
      type: "mirror_state",
      tabId: 12,
      state: "paused",
    });
    peer.socket.write(`${JSON.stringify({ type: "mirror_stop" })}\n`);
    expect(await extension.next()).toEqual({ type: "mirror_stop" });

    extension.close();
    await done;
    expect(log.join("\n")).not.toContain("jjjj");
  });

  it("keeps retrying until the server listens", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    const extension = fakeExtension();
    const log: string[] = [];
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: (line: string) => log.push(line),
      retryMs: 10,
    });

    await server.listen();
    const peer = await server.nextPeer();
    expect(JSON.parse((await peer.lines.next()).value).type).toBe("hello");
    expect(log).toContain("harness server not reachable, retrying");

    extension.close();
    await done;
  });

  it("reconnects after the server drops it", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    await server.listen();
    const extension = fakeExtension();
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: () => {},
      retryMs: 10,
    });

    const first = await server.nextPeer();
    await first.lines.next();
    first.socket.destroy();
    const second = await server.nextPeer();
    expect(JSON.parse((await second.lines.next()).value).type).toBe("hello");

    extension.close();
    await done;
  });

  it("drops the connection on a server line over the cap", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    await server.listen();
    const extension = fakeExtension();
    const log: string[] = [];
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: (line: string) => log.push(line),
      retryMs: 10,
    });

    const first = await server.nextPeer();
    await first.lines.next();
    first.socket.write("x".repeat(MAX_LINE_BYTES + 1));
    const second = await server.nextPeer();
    await second.lines.next();
    expect(log).toContain("server line too long, dropping connection");

    extension.close();
    await done;
  });

  it("stops on a malformed frame from the extension", async () => {
    const path = socketPath();
    const server = fakeServer(path);
    await server.listen();
    const extension = fakeExtension();
    const log: string[] = [];
    const done = runHost({
      input: extension.input,
      output: extension.output,
      socketPath: path,
      secret: SECRET,
      log: (line: string) => log.push(line),
    });
    await (await server.nextPeer()).lines.next();

    const header = Buffer.alloc(4);
    header.writeUInt32LE(2, 0);
    extension.sendRaw(Buffer.concat([header, Buffer.from("{x")]));
    await done;
    expect(log).toContain("host stopping: bad frame from extension");
  });
});
