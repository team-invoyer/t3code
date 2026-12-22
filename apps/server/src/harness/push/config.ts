import type { HarnessPushSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { PushConfig } from "./HarnessPush.ts";
import type { FcmServiceAccount } from "./senders.ts";

// Where the keys live: Harness settings first, then HARNESS_APNS_* / HARNESS_FCM_* env. A platform
// whose fields are missing or whose file does not read stays off; nothing here fails.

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
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const read = (file: string, what: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.map((text): string | null => text),
      Effect.catch((error) =>
        Effect.logWarning(`Resolver push: the ${what} does not read`, { file, error }).pipe(
          Effect.as(null),
        ),
      ),
    );

  const keyId = pick(settings.apnsKeyId, env.HARNESS_APNS_KEY_ID);
  const teamId = pick(settings.apnsTeamId, env.HARNESS_APNS_TEAM_ID);
  const bundleId = pick(settings.apnsBundleId, env.HARNESS_APNS_BUNDLE_ID);
  const keyPath = pick(settings.apnsKeyPath, env.HARNESS_APNS_KEY_PATH);
  const key =
    keyId !== "" && teamId !== "" && bundleId !== "" && keyPath !== ""
      ? yield* read(keyPath, "APNs key")
      : null;

  const accountPath = pick(settings.fcmServiceAccountPath, env.HARNESS_FCM_SERVICE_ACCOUNT_PATH);
  const accountText = accountPath === "" ? null : yield* read(accountPath, "FCM service account");
  const fcm = accountText === null ? null : serviceAccountOf(accountText);
  if (accountText !== null && fcm === null) {
    yield* Effect.logWarning("Resolver push: the FCM service account file is not one", {
      file: accountPath,
    });
  }

  return {
    apns: key === null ? null : { keyId, teamId, bundleId, key },
    fcm,
  } satisfies PushConfig;
});
