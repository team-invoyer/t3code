import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as CredentialsService from "./credentials/CredentialsService.ts";
import * as ExtensionBridge from "./credentials/extensionBridge.ts";

// The Harness services server.ts provides, built from T3's config and settings.

/**
 * The installed server listens where the native host looks (`~/.harness/run`); a dev or test
 * server keeps its socket under its own state dir, so it never replaces the live one.
 */
const credentialsSocketPath = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const runDir =
    config.stateDir === path.join(config.baseDir, "userdata")
      ? path.join(config.baseDir, "run")
      : path.join(config.stateDir, "run");
  return path.join(runDir, "credentials.sock");
});

/** The 1Password bridge. `op` path and vault id come from settings, read at start. */
export const layerCredentials = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    const socketPath = yield* credentialsSocketPath;
    const secretPath = ExtensionBridge.secretFilePath(
      yield* HostProcess.HomeDirectory,
      yield* HostProcess.Environment,
    );
    const bridge = ExtensionBridge.layerUnixSocket(socketPath, secretPath).pipe(
      // No socket (path too long, folder not writable): fills answer extension_unavailable.
      Layer.catchCause((cause) =>
        Layer.unwrap(
          Effect.logWarning("Harness credentials socket unavailable", cause).pipe(
            Effect.as(ExtensionBridge.layerUnavailable),
          ),
        ),
      ),
    );
    return CredentialsService.layer({
      opPath: current?.harnessOpPath ?? "",
      vaultId: current?.harnessVaultId ?? "",
    }).pipe(Layer.provide(bridge));
  }),
);
