import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_PUSH_WS_METHODS } from "@t3tools/contracts/harnessPush";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as Application from "expo-application";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { subscribeAppActive } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { makeHarnessPushRegistration } from "./harnessPushRegistration.logic";
import { requestAgentNotificationPermission } from "./notificationPermissions";

// Harness hosts send phone alerts themselves (APNs/FCM). Each connected host gets this device's
// token; a tap opens the thread through installAgentNotificationNavigation.

const register = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: `environment-data:${HARNESS_PUSH_WS_METHODS.register}`,
  tag: HARNESS_PUSH_WS_METHODS.register,
});
const unregister = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: `environment-data:${HARNESS_PUSH_WS_METHODS.unregister}`,
  tag: HARNESS_PUSH_WS_METHODS.unregister,
});

const tokenOf = ({ data }: Notifications.DevicePushToken) =>
  typeof data === "string" ? data : null;

/** False once the system gave this build no push token, as it does for one signed with a free Apple ID. */
export const harnessPushReachableAtom = Atom.make(true).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:harness-push-reachable"),
);

const registration = makeHarnessPushRegistration({
  connected: () => appAtomRegistry.get(connectedEnvironmentIdsAtom),
  onConnected: (listener) =>
    appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, listener, { immediate: true }),
  onReturn: subscribeAppActive,
  onToken: (listener) => {
    const subscription = Notifications.addPushTokenListener((changed) => {
      const token = tokenOf(changed);
      if (token !== null) listener(token);
    });
    return () => subscription.remove();
  },
  permission: () =>
    Notifications.getPermissionsAsync().catch(() => ({ granted: false, canAskAgain: false })),
  ask: () =>
    Effect.runPromise(
      requestAgentNotificationPermission.pipe(
        Effect.map((answer) => answer.type === "granted"),
        Effect.orElseSucceed(() => null),
      ),
    ),
  token: async () => tokenOf(await Notifications.getDevicePushTokenAsync()),
  onReachable: (reachable) => appAtomRegistry.set(harnessPushReachableAtom, reachable),
  device: async (token) => {
    if (Platform.OS === "android") return { platform: "android", token };
    if (Platform.OS !== "ios") return null;
    const environment = await Application.getIosPushNotificationServiceEnvironmentAsync();
    return {
      platform: "ios",
      token,
      apnsEnvironment: environment ?? (__DEV__ ? "development" : "production"),
    };
  },
  register: async (environmentId, input) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      register,
      { environmentId, input },
      { reportFailure: false },
    );
    return result._tag === "Success";
  },
  unregister: (environmentId, token) =>
    runAtomCommand(
      appAtomRegistry,
      unregister,
      { environmentId, input: { token } },
      { reportFailure: false },
    ),
});

/** The owner's tap on Alerts; `inSettings` when only the system's Settings can change it. */
export const allowHarnessPush = registration.allow;

/** Takes this device off a host, before the host is removed from the app. */
export const unregisterHarnessPush = (environmentId: EnvironmentId): Promise<void> =>
  registration.leave(environmentId);

/** Keeps this device registered with every connected host until the returned function runs. */
export function installHarnessPushRegistration(): () => void {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return () => {};
  return registration.install();
}
