import type { HarnessPushSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { KEYS_FOLDER, type PushConfig } from "./HarnessPush.ts";
import type { FcmServiceAccount } from "./senders.ts";

// Where the keys live: Harness settings first, then HARNESS_APNS_* / HARNESS_FCM_* env. A platform
// whose fields are missing, or whose file does not read or lies outside the keys' folder, stays off;
// nothing here fails.

/** The phone app's own id, as apps/mobile builds it. */
const BUNDLE_ID = "com.invoyer.harness";

const pick = (setting: string, env: string | undefined) =>
  setting !== "" ? setting : (env ?? "").trim();

const serviceAccountOf = (text: string): FcmServiceAccount | null => {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const { project_id: projectId, client_email: clientEmail, private_key: privateKey } = parsed;
    return typeof projectId === "string" &&
      typeof clientEmail === "string" &&
      typeof privateKey === "string"
      ? { projectId, clientEmail, privateKey }
      : null;
  } catch {
    return null;
  }
};

export const loadPushConfig = Effect.fn("HarnessPush.loadConfig")(function* (
  settings: HarnessPushSettings,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const misplaced: Array<"ios" | "android"> = [];
  const read = Effect.fnUntraced(
    function* (file: string, platform: "ios" | "android", _what: string) {
      // By the real paths, so that a link does not make a file look as if it lay there.
      const real = yield* fileSystem.realPath(file.replace(/^~(?=\/)/u, home));
      const keys = yield* fileSystem
        .realPath(`${home}/${KEYS_FOLDER}`)
        .pipe(Effect.orElseSucceed(() => null));
      if (keys === null || !real.startsWith(`${keys}/`)) {
        misplaced.push(platform);
        return null;
      }
      return yield* fileSystem.readFileString(real);
    },
    (effect, file, _platform, what) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning(`Resolver push: the ${what} does not read`, { file, error }).pipe(
            Effect.as(null),
          ),
        ),
      ),
  );

  const keyId = pick(settings.apnsKeyId, env.HARNESS_APNS_KEY_ID);
  const teamId = pick(settings.apnsTeamId, env.HARNESS_APNS_TEAM_ID);
  const bundleId = pick(settings.apnsBundleId, env.HARNESS_APNS_BUNDLE_ID) || BUNDLE_ID;
  const keyPath = pick(settings.apnsKeyPath, env.HARNESS_APNS_KEY_PATH);
  const key =
    keyId !== "" && teamId !== "" && keyPath !== ""
      ? yield* read(keyPath, "ios", "APNs key")
      : null;

  const accountPath = pick(settings.fcmServiceAccountPath, env.HARNESS_FCM_SERVICE_ACCOUNT_PATH);
  const accountText =
    accountPath === "" ? null : yield* read(accountPath, "android", "FCM service account");
  const fcm = accountText === null ? null : serviceAccountOf(accountText);
  if (accountText !== null && fcm === null) {
    yield* Effect.logWarning("Resolver push: the FCM service account file is not one", {
      file: accountPath,
    });
  }

  return {
    apns: key === null ? null : { keyId, teamId, bundleId, key },
    fcm,
    misplaced,
  } satisfies PushConfig;
});
