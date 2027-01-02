// oxlint-disable effecttsgo/node-builtin-import -- It starts the real server as a process of its own.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeURL from "node:url";

import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { PUSHED_BY_ITS_CHAT } from "./mergesTicket.ts";

const BIN = NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url));

const freePort = Effect.callback<number>((resume) => {
  const server = NodeNet.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as NodeNet.AddressInfo;
    server.close(() => resume(Effect.succeed(port)));
  });
});

/** It prints its pairing link once it listens. */
const listens = (
  child: NodeChildProcess.ChildProcessByStdio<null, NodeStream.Readable, NodeStream.Readable>,
) =>
  Effect.callback<void>((resume) => {
    let said = "";
    const hears = (chunk: Buffer) => {
      said += chunk.toString();
      if (said.includes("/pair#token=")) resume(Effect.void);
    };
    child.stdout.on("data", hears);
    child.stderr.on("data", hears);
    child.once("exit", () => resume(Effect.die(`The server did not start:\n${said.slice(-4000)}`)));
  });

const socketTicket = Effect.fn("socketTicket")(function* (origin: string, token: string) {
  const answer = yield* HttpClientRequest.post(`${origin}/api/auth/websocket-ticket`).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClient.execute,
  );
  return ((yield* answer.json) as { ticket: string }).ticket;
}, Effect.provide(FetchHttpClient.layer));

/** The whole server as it is started, in a home of its own and with no way to the outside. */
const startServer = Effect.fn("startServer")(function* (root: string) {
  const port = yield* freePort;
  const nowhere = "http://127.0.0.1:9";
  const env = {
    HOME: NodePath.join(root, "home"),
    TMPDIR: NodePath.join(root, "tmp"),
    SHELL: "/bin/sh",
    PATH: `${NodePath.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HTTPS_PROXY: nowhere,
    HTTP_PROXY: nowhere,
    NO_PROXY: "127.0.0.1",
    NODE_USE_ENV_PROXY: "1",
  };
  const data = NodePath.join(root, "data");
  const origin = `http://127.0.0.1:${port}`;
  const args = ["serve", "--base-dir", data, "--host", "127.0.0.1", "--port", String(port)];
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeChildProcess.spawn(process.execPath, [BIN, ...args, "--no-browser"], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ),
    (started) =>
      Effect.callback<void>((resume) => {
        if (started.exitCode !== null || started.signalCode !== null) return resume(Effect.void);
        started.once("exit", () => resume(Effect.void));
        started.kill("SIGKILL");
      }),
  );
  yield* listens(child);
  /** Without scopes it is the owner's. */
  const tokenFor = (...scopes: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync(
      process.execPath,
      [
        BIN,
        "auth",
        "session",
        "issue",
        "--token-only",
        "--base-dir",
        data,
        ...scopes.flatMap((scope) => ["--scope", scope]),
      ],
      { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  return { origin, token: tokenFor(), tokenFor };
});

const connect = Effect.fn("connect")(function* (server: { origin: string; token: string }) {
  const ticket = yield* socketTicket(server.origin, server.token);
  const query = `orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(`${server.origin.replace("http", "ws")}/ws?${query}`).pipe(
          Layer.provide(NodeWS.layerWebSocketConstructor),
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
});

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", ["-c", "user.name=A", "-c", "user.email=a@b", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const makeRoot = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "own-push-"))),
    ),
    (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
  );
  for (const folder of ["home", "tmp", "shop"]) NodeFS.mkdirSync(NodePath.join(root, folder));
  return root;
});

it.live("only a project that the owner makes in the running app counts with what it holds", () =>
  Effect.gen(function* () {
    const root = yield* makeRoot;
    const data = NodePath.join(root, "data");
    const at = (name: string) => NodePath.join(root, name);
    for (const folder of ["theirs", "data/scratch"])
      NodeFS.mkdirSync(at(folder), { recursive: true });
    for (const folder of ["shop", "theirs", "data/scratch"]) git(at(folder), "init", "-q", "api");
    git(root, "init", "-q", "source");
    git(at("source"), "commit", "-q", "--allow-empty", "-m", "one");
    const server = yield* startServer(root);
    const owner = yield* connect(server);
    const other = yield* connect({
      ...server,
      token: server.tokenFor("orchestration:read", "orchestration:operate"),
    });
    for (const [client, name] of [
      [owner, "shop"],
      [other, "theirs"],
    ] as const)
      yield* client[WS_METHODS.projectsMutate]({
        type: "project.create",
        commandId: CommandId.make(`make-${name}`),
        projectId: ProjectId.make(`project-${name}`),
        title: name,
        workspaceRoot: at(name),
      });
    // Chats work in it, whoever asks for it.
    yield* owner[WS_METHODS.projectsEnsureScratch]({});
    yield* owner[WS_METHODS.projectCloneStart]({
      projectId: ProjectId.make("project-clone"),
      title: "clone",
      remoteUrl: `file://${at("source")}`,
      destinationPath: at("clone"),
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    yield* owner[WS_METHODS.subscribeProjectClones]({}).pipe(
      Stream.takeUntil((clones) => clones.some(({ phase }) => phase !== "running")),
      Stream.runDrain,
    );
    const file = NodeFS.readdirSync(data, { recursive: true, encoding: "utf8" }).find((name) =>
      name.endsWith("harness-known-repositories.json"),
    );
    const lists: unknown = JSON.parse(NodeFS.readFileSync(NodePath.join(data, file!), "utf8"));
    assert.sameDeepMembers(
      (lists as Array<{ root: string; names: Array<string> }>).map(({ root: folder, names }) => ({
        root: folder,
        names,
      })),
      [
        { root: at("shop"), names: ["api"] },
        { root: at("theirs"), names: [] },
        { root: at("data/scratch"), names: [] },
        { root: at("clone"), names: ["."] },
      ],
    );
  }).pipe(Effect.scoped),
);

it.live("the running app pushes nothing itself, whoever asks", () =>
  Effect.gen(function* () {
    const root = yield* makeRoot;
    const shop = NodePath.join(root, "shop");
    git(root, "init", "-q", "--bare", "remote.git");
    git(shop, "init", "-q", "-b", "fix/one");
    git(shop, "commit", "-q", "--allow-empty", "-m", "one");
    git(shop, "remote", "add", "origin", NodePath.join(root, "remote.git"));

    const client = yield* connect(yield* startServer(root));
    for (const action of ["push", "commit_push"] as const) {
      const refused = yield* client[WS_METHODS.gitRunStackedAction]({
        actionId: action,
        cwd: shop,
        action,
      }).pipe(Stream.runDrain, Effect.flip);
      assert.include(String(refused.message), PUSHED_BY_ITS_CHAT, action);
    }
    assert.strictEqual(git(NodePath.join(root, "remote.git"), "for-each-ref"), "");
  }).pipe(Effect.scoped),
);
