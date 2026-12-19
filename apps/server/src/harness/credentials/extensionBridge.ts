// oxlint-disable effecttsgo/node-builtin-import -- a Unix socket server with a 0600 socket file has no Effect platform API; setup runs once inside listen().
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

// Server half of the U22 contract: the Chrome native host connects to a Unix socket and speaks
// newline-delimited JSON. Values leave the server only inside a `fill` line to that host.
// v3 mirror: the same authenticated host carries tab frames up and start/stop down.

export type FieldKind = "username" | "password" | "otp";

export interface FillRequest {
  readonly tabId: number;
  readonly expectedOrigin: string;
  readonly fields: ReadonlyArray<{ readonly kind: FieldKind; readonly value: Redacted.Redacted }>;
}

export type FillReply =
  | { readonly status: "filled"; readonly filled: ReadonlyArray<FieldKind> }
  | { readonly status: "origin_mismatch" | "field_not_found" | "extension_unavailable" };

/** Contract v3 mirror: the server asks the extension to mirror one tab, or to stop. */
export type MirrorCommand =
  | { readonly type: "mirror_start"; readonly tabId: number }
  | { readonly type: "mirror_stop" };

/** What the mirror relay hears: the host's frames and states, and the host coming and going. */
export type MirrorHostEvent =
  | {
      readonly type: "mirror_frame";
      readonly tabId: number;
      readonly jpeg: string;
      readonly url: string;
      readonly title: string;
    }
  | { readonly type: "mirror_state"; readonly tabId: number; readonly state: "paused" | "closed" }
  | { readonly type: "host"; readonly connected: boolean };

export class ExtensionBridge extends Context.Service<
  ExtensionBridge,
  {
    readonly send: (request: FillRequest) => Effect.Effect<FillReply>;
    /** False when no host is connected. */
    readonly mirror: (command: MirrorCommand) => Effect.Effect<boolean>;
    /** Listens for the scope's lifetime. */
    readonly onMirror: (
      listener: (event: MirrorHostEvent) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/harness/credentials/extensionBridge") {}

const UNAVAILABLE: FillReply = { status: "extension_unavailable" };

/** Until the host is wired, every fill answers `extension_unavailable` and nothing mirrors. */
export const layerUnavailable = Layer.succeed(
  ExtensionBridge,
  ExtensionBridge.of({
    send: Effect.fn("ExtensionBridge.sendUnavailable")(() => Effect.succeed(UNAVAILABLE)),
    mirror: Effect.fn("ExtensionBridge.mirrorUnavailable")(() => Effect.succeed(false)),
    onMirror: Effect.fn("ExtensionBridge.onMirrorUnavailable")(() => Effect.void),
  }),
);

/** A mirror frame line (base64 JPEG ≤ 900 000 chars) fits; anything longer closes the host. */
const MAX_LINE = 1024 * 1024;
const REPLY_TIMEOUT = "15 seconds";

const Kind = Schema.Literals(["username", "password", "otp"]);
const HostMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("hello"),
    version: Schema.Literal(1),
    secret: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("fill_result"),
    id: Schema.String,
    status: Schema.Literals(["filled", "origin_mismatch", "field_not_found", "tab_not_found"]),
    filled: Schema.optional(Schema.Array(Kind)),
  }),
  Schema.Struct({
    type: Schema.Literal("mirror_frame"),
    tabId: Schema.Int,
    jpeg: Schema.String,
    url: Schema.String,
    title: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("mirror_state"),
    tabId: Schema.Int,
    state: Schema.Literals(["paused", "closed"]),
  }),
]);
const decodeHostMessage = Schema.decodeUnknownOption(Schema.fromJsonString(HostMessage));
const FillLine = Schema.Struct({
  type: Schema.Literal("fill"),
  id: Schema.String,
  tabId: Schema.Number,
  expectedOrigin: Schema.String,
  fields: Schema.Array(Schema.Struct({ kind: Kind, value: Schema.String })),
});
const encodeFillLine = Schema.encodeEffect(Schema.fromJsonString(FillLine));
const MirrorLine = Schema.Union([
  Schema.Struct({ type: Schema.Literal("mirror_start"), tabId: Schema.Int }),
  Schema.Struct({ type: Schema.Literal("mirror_stop") }),
]);
const encodeMirrorLine = Schema.encodeEffect(Schema.fromJsonString(MirrorLine));
const READY_LINE = '{"type":"ready"}\n';

const toReply = (message: Extract<typeof HostMessage.Type, { type: "fill_result" }>): FillReply =>
  message.status === "filled"
    ? { status: "filled", filled: message.filled ?? [] }
    : message.status === "tab_not_found"
      ? { status: "origin_mismatch" }
      : { status: message.status };

const SECRET_FILE_ENV = "HARNESS_CREDENTIALS_SECRET_FILE";

/** Where the native host installer keeps the per-install secret (contract v2). */
export const secretFilePath = (home: string, env: NodeJS.ProcessEnv) =>
  env[SECRET_FILE_ENV]?.trim() ||
  NodePath.join(home, "Library", "Application Support", "Harness", "native-host", "host.secret");

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text, "utf8").digest();

type HelloCheck = "ok" | "secret mismatch" | "secret file unusable";

/** Read at every hello, so a rotated secret works without a restart. */
const checkHello = (secretPath: string, given: string): HelloCheck => {
  let expected: string;
  try {
    const stat = NodeFS.lstatSync(secretPath);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
      return "secret file unusable";
    }
    expected = NodeFS.readFileSync(secretPath, "utf8").trim();
  } catch {
    return "secret file unusable";
  }
  if (expected.length < 32) return "secret file unusable";
  // Hashed first: equal lengths for timingSafeEqual, and no length leak.
  return NodeCrypto.timingSafeEqual(sha256(given.trim()), sha256(expected))
    ? "ok"
    : "secret mismatch";
};

/** The socket address (`d0x...`) of the first file in an `lsof -F d` listing. */
export const socketDevice = (listing: string): string | null =>
  listing
    .split("\n")
    .find((line) => line.startsWith("d"))
    ?.slice(1) ?? null;

/** The process, other than `self`, whose socket is connected to `device` in an `lsof -F pn` listing. */
export const pidConnectedTo = (listing: string, device: string, self: number): number | null => {
  let pid: number | null = null;
  for (const line of listing.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line === `n->${device}` && pid !== null && pid !== self) return pid;
  }
  return null;
};

/** Where Chrome lives; the same list the native host checks its own launch against (host/launch.js). */
export const chromeExecutables = (home: string) => [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  NodePath.join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
];

/** The full path must be Chrome's own: a copy named "Google Chrome" elsewhere is not Chrome. */
export const isChromeExecutable = (command: string, home: string = NodeOS.homedir()) =>
  chromeExecutables(home).includes(command.trim());

const commandText = (file: string, args: ReadonlyArray<string>) =>
  new Promise<string>((resolve) =>
    NodeChildProcess.execFile(file, [...args], { timeout: 5000 }, (error, stdout) =>
      resolve(error === null ? stdout : ""),
    ),
  );

export interface PeerProcess {
  readonly pid: number;
  /** The executable of the process that started the peer. */
  readonly parentPath: string;
}

/** The process at the other end of `socket` and its parent's executable; null when unknown. */
export const peerProcess = async (socket: NodeNet.Socket): Promise<PeerProcess | null> => {
  const fd = (socket as unknown as { readonly _handle?: { readonly fd?: number } })._handle?.fd;
  if (typeof fd !== "number" || fd < 0) return null;
  const own = await commandText("/usr/sbin/lsof", [
    "-a",
    "-p",
    String(process.pid),
    "-d",
    String(fd),
    "-U",
    "-F",
    "d",
  ]);
  const device = socketDevice(own);
  if (device === null) return null;
  const peer = pidConnectedTo(
    await commandText("/usr/sbin/lsof", ["-U", "-F", "pn"]),
    device,
    process.pid,
  );
  if (peer === null) return null;
  const parent = Number((await commandText("/bin/ps", ["-o", "ppid=", "-p", String(peer)])).trim());
  if (!Number.isInteger(parent) || parent <= 1) return null;
  const parentPath = (await commandText("/bin/ps", ["-o", "comm=", "-p", String(parent)])).trim();
  return parentPath === "" ? null : { pid: peer, parentPath };
};

/**
 * Whether the process at the other end of `socket` was started by Google Chrome, as the native
 * host is. The host secret alone is a file an agent could read. Any doubt (an lsof that times
 * out included) refuses.
 */
export const peerIsChromeHost = async (socket: NodeNet.Socket): Promise<boolean> => {
  const peer = await peerProcess(socket);
  return peer !== null && isChromeExecutable(peer.parentPath);
};

export const layerUnixSocket = (
  socketPath: string,
  secretPath: string,
  peerIsHost: (socket: NodeNet.Socket) => Promise<boolean> = peerIsChromeHost,
) =>
  Layer.effect(
    ExtensionBridge,
    Effect.gen(function* () {
      const runSync = Effect.runSyncWith(yield* Effect.context<never>());
      let host: NodeNet.Socket | null = null;
      const pending = new Map<string, (reply: FillReply) => void>();
      const mirrorListeners = new Set<(event: MirrorHostEvent) => void>();
      const emitMirror = (event: MirrorHostEvent) => {
        for (const listener of mirrorListeners) listener(event);
      };

      const dropHost = (socket: NodeNet.Socket) => {
        if (host !== socket) return;
        host = null;
        for (const resolve of pending.values()) resolve(UNAVAILABLE);
        pending.clear();
        emitMirror({ type: "host", connected: false });
      };

      const onConnection = (socket: NodeNet.Socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        let checking = false;
        // Reads every whole line in the buffer; stops while the peer check holds the socket.
        const drain = () => {
          let newline = buffer.indexOf("\n");
          while (newline !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
            const message = decodeHostMessage(line);
            if (Option.isNone(message)) continue;
            if (message.value.type === "hello") {
              const check = checkHello(secretPath, message.value.secret);
              // The current host stays: a rejected hello must not knock out the real one.
              const reject = (reason: string) => {
                runSync(Effect.logWarning("credentials host rejected", { reason }));
                socket.destroy();
              };
              if (check !== "ok") {
                reject(check);
                return;
              }
              // Nothing else is read from this socket until its peer is known.
              checking = true;
              socket.pause();
              void peerIsHost(socket).then(
                (isHost) => {
                  checking = false;
                  if (socket.destroyed) return;
                  if (!isHost) return reject("peer is not started by Google Chrome");
                  if (host !== null && host !== socket) host.destroy();
                  host = socket;
                  socket.write(READY_LINE);
                  emitMirror({ type: "host", connected: true });
                  // Lines that came with the hello wait in the buffer; read them now.
                  drain();
                  socket.resume();
                },
                () => reject("peer check failed"),
              );
              return;
            }
            if (host !== socket) continue;
            if (message.value.type === "mirror_frame" || message.value.type === "mirror_state") {
              emitMirror(message.value);
              continue;
            }
            const resolve = pending.get(message.value.id);
            if (resolve === undefined) continue;
            pending.delete(message.value.id);
            resolve(toReply(message.value));
          }
        };
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          // Only the new chunk can hold a newline the last scan missed (frame lines are ~1 MiB).
          if (buffer.length > MAX_LINE && !chunk.includes("\n")) {
            socket.destroy();
            return;
          }
          if (!checking) drain();
        });
        socket.on("close", () => dropHost(socket));
        socket.on("error", () => socket.destroy());
      };

      yield* Effect.acquireRelease(
        Effect.callback<NodeNet.Server>((resume) => {
          NodeFS.mkdirSync(NodePath.dirname(socketPath), { recursive: true, mode: 0o700 });
          NodeFS.chmodSync(NodePath.dirname(socketPath), 0o700);
          NodeFS.rmSync(socketPath, { force: true });
          const server = NodeNet.createServer(onConnection);
          server.listen(socketPath, () => {
            NodeFS.chmodSync(socketPath, 0o600);
            resume(Effect.succeed(server));
          });
          server.on("error", (cause) => resume(Effect.die(cause)));
        }),
        (server) =>
          Effect.callback<void>((resume) => {
            host?.destroy();
            server.close(() => {
              NodeFS.rmSync(socketPath, { force: true });
              resume(Effect.void);
            });
          }),
      );

      const send = Effect.fn("ExtensionBridge.send")(function* (request: FillRequest) {
        const socket = host;
        if (socket === null) return UNAVAILABLE;
        const id = NodeCrypto.randomUUID();
        const json = yield* encodeFillLine({
          type: "fill",
          id,
          tabId: request.tabId,
          expectedOrigin: request.expectedOrigin,
          fields: request.fields.map((field) => ({
            kind: field.kind,
            value: Redacted.value(field.value),
          })),
        }).pipe(Effect.option);
        // A schema error would quote the values, so it is dropped, never logged.
        if (Option.isNone(json)) return UNAVAILABLE;
        const line = `${json.value}\n`;
        const reply = yield* Effect.callback<FillReply>((resume) => {
          pending.set(id, (answer) => resume(Effect.succeed(answer)));
          socket.write(line);
          return Effect.sync(() => pending.delete(id));
        }).pipe(Effect.timeoutOption(REPLY_TIMEOUT));
        return Option.getOrElse(reply, () => UNAVAILABLE);
      });

      const mirror = Effect.fn("ExtensionBridge.mirror")(function* (command: MirrorCommand) {
        const socket = host;
        if (socket === null) return false;
        const json = yield* encodeMirrorLine(command).pipe(Effect.option);
        if (Option.isNone(json)) return false;
        socket.write(`${json.value}\n`);
        return true;
      });

      const onMirror = (listener: (event: MirrorHostEvent) => void) =>
        Effect.acquireRelease(
          Effect.sync(() => mirrorListeners.add(listener)),
          () => Effect.sync(() => mirrorListeners.delete(listener)),
        ).pipe(Effect.asVoid);

      return ExtensionBridge.of({ send, mirror, onMirror });
    }),
  );
