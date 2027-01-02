import {
  connectionRoutes,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  routeHttpBaseUrl,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_PUSH_WS_METHODS } from "@t3tools/contracts/harnessPush";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Application from "expo-application";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { subscribeAppActive } from "../../lib/appState";
import { runtime } from "../../lib/runtime";
import { loadHarnessPushHolders, saveHarnessPushHolders } from "../../persistence/imperative";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { leaveHarnessHost } from "./harnessPushLeave";
import {
  computersThatAlert,
  connectedThatAlert,
  makeHarnessPushRegistration,
} from "./harnessPushRegistration.logic";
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

/** The computers whose alerts the owner wants, also one that is away; null until the list is read. */
const savedEnvironmentIdsAtom = Atom.make((get) => {
  const { entries, isReady } = get(environmentCatalog.catalogValueAtom);
  return isReady ? computersThatAlert(entries) : null;
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness-push-saved"));

const connectedToTellAtom = Atom.make((get) =>
  connectedThatAlert(get(connectedEnvironmentIdsAtom), get(savedEnvironmentIdsAtom)),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile:harness-push-connected"));

/** Where a connected computer is reached now, and its other saved addresses that are its own for sure. */
const readAddresses = createEnvironmentCommand(connectionAtomRuntime, {
  label: "harness-push:addresses",
  execute: Effect.fn("harnessPush.addresses")(function* (
    _input: null,
    _registry,
    environmentId: EnvironmentId,
  ) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const connection = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
    const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
    const saved = entry === undefined ? [] : connectionRoutes(entry).map(routeHttpBaseUrl);
    // `leaveHarnessHost` takes the first for the one it was connected over.
    return [
      ...new Set([
        ...(connection === null ? [] : [connection.httpBaseUrl]),
        ...saved.filter((address) => address?.startsWith("https:")),
      ]),
    ].filter((address) => typeof address === "string");
  }),
});

const tokenOf = ({ data }: Notifications.DevicePushToken) =>
  typeof data === "string" ? data : null;

/** False once the system gave this build no push token, as it does for one signed with a free Apple ID. */
export const harnessPushReachableAtom = Atom.make(true).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:harness-push-reachable"),
);

const registration = makeHarnessPushRegistration({
  connected: () => appAtomRegistry.get(connectedToTellAtom),
  onConnected: (listener) =>
    appAtomRegistry.subscribe(connectedToTellAtom, listener, { immediate: true }),
  saved: () => appAtomRegistry.get(savedEnvironmentIdsAtom),
  onSaved: (listener) =>
    appAtomRegistry.subscribe(savedEnvironmentIdsAtom, listener, { immediate: true }),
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
  key: () =>
    Array.from(Crypto.getRandomBytes(32), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  register: async (environmentId, device, leaveKey) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      register,
      { environmentId, input: { ...device, leaveKey } },
      { reportFailure: false },
    );
    if (result._tag === "Success") return "taken";
    return isAtomCommandOutcomeUnknown(result) || Cause.hasInterruptsOnly(result.cause)
      ? "unknown"
      : "refused";
  },
  unregister: async (environmentId, token) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      unregister,
      { environmentId, input: { token } },
      { reportFailure: false },
    );
    return result._tag === "Success";
  },
  addresses: async (environmentId) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      readAddresses,
      { environmentId, input: null },
      { reportFailure: false },
    );
    return AsyncResult.getOrThrow(result);
  },
  leave: (host) => runtime.runPromise(leaveHarnessHost(host)),
  holders: { load: loadHarnessPushHolders, save: saveHarnessPushHolders },
  now: () => Date.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

/** The owner's tap on Alerts; `inSettings` when only the system's Settings can change it. */
export const allowHarnessPush = registration.allow;

const PART_MS = 3_000;
/**
 * Before the owner removes a computer or switches it off: ends its alerts while the sign-in is
 * still there. Nothing waits for longer than this; what is left ends with the computer's key.
 */
export const endHarnessPush = (environmentId: EnvironmentId): Promise<void> =>
  Promise.race([
    registration.part(environmentId),
    new Promise<void>((resolve) => setTimeout(resolve, PART_MS)),
  ]);

/** Keeps this device registered with every connected host until the returned function runs. */
export function installHarnessPushRegistration(): () => void {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return () => {};
  return registration.install();
}
