// oxlint-disable effecttsgo/node-builtin-import -- the fixture is a raw local host that also tunnels as a proxy.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ClaudeReach from "./ClaudeReach.ts";

/** An API host that knows no page, as Anthropic's does at `/`, and tunnels as a proxy too. */
const localHost = Effect.acquireRelease(
  Effect.callback<{ readonly server: NodeHttp.Server; readonly origin: string }>((resume) => {
    const server = NodeHttp.createServer((_request, response) => {
      response.statusCode = 404;
      response.end();
    });
    server.on("connect", (_request, socket) => {
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      server.emit("connection", socket);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as NodeNet.AddressInfo;
      resume(Effect.succeed({ server, origin: `http://127.0.0.1:${port}` }));
    });
  }),
  ({ server }) =>
    Effect.sync(() => {
      server.closeAllConnections();
      server.close();
    }),
);

/** Only ever asked through the proxy, which is this machine. */
const NOWHERE = "http://claude.invalid";
const REFUSED = "http://127.0.0.1:1";

describe("ClaudeReach", () => {
  it.live("asks the host and proxy the session itself would use", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const reach = yield* ClaudeReach.ClaudeReach;
      const { origin } = yield* localHost;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "harness-claude-reach-" });
      const settings = (env: Record<string, string>) =>
        fileSystem.writeFileString(path.join(home, "settings.json"), JSON.stringify({ env }));
      const answers = (env: Record<string, string>) =>
        reach.answers({ CLAUDE_CONFIG_DIR: home, ...env });

      yield* settings({});
      assert.isTrue(yield* answers({ ANTHROPIC_BASE_URL: origin }));
      assert.isFalse(yield* answers({ ANTHROPIC_BASE_URL: REFUSED }));
      assert.isTrue(yield* answers({ ANTHROPIC_BASE_URL: NOWHERE, HTTP_PROXY: origin }));
      assert.isFalse(yield* answers({ ANTHROPIC_BASE_URL: origin, HTTP_PROXY: REFUSED }));
      assert.isTrue(
        yield* answers({
          ANTHROPIC_BASE_URL: origin,
          HTTP_PROXY: REFUSED,
          NO_PROXY: "127.0.0.1",
        }),
      );
      // Claude's own settings win over the environment, as they do in the CLI.
      yield* settings({ ANTHROPIC_BASE_URL: NOWHERE, HTTP_PROXY: origin });
      assert.isTrue(yield* answers({ ANTHROPIC_BASE_URL: REFUSED }));
    }).pipe(
      Effect.scoped,
      Effect.provide(ClaudeReach.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  );
});
