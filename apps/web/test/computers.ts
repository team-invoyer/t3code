// Two made-up computers as the app's catalog knows them, for a test registry's `initialValues`.
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/state/session";

export const MAC_A = EnvironmentId.make("mac-a");
export const MAC_B = EnvironmentId.make("mac-b");

const macA = new PrimaryConnectionTarget({
  environmentId: MAC_A,
  label: "Mac A",
  httpBaseUrl: "https://mac.example.test",
  wsBaseUrl: "wss://mac.example.test",
});
const another = (environmentId: EnvironmentId, label: string) =>
  new BearerConnectionTarget({ environmentId, connectionId: environmentId, label });
const macC = another(EnvironmentId.make("mac-c"), "Mac C");

const profileOf = (target: PrimaryConnectionTarget | BearerConnectionTarget) =>
  target._tag === "PrimaryConnectionTarget"
    ? Option.none()
    : Option.some(
        new BearerConnectionProfile({
          connectionId: target.connectionId,
          environmentId: target.environmentId,
          label: target.label,
          httpBaseUrl: `https://${target.environmentId}.example.test`,
          wsBaseUrl: `wss://${target.environmentId}.example.test`,
        }),
      );

type Phase = SupervisorConnectionState["phase"];

/** What a computer says of this device's rights there: the owner's, or only to look and to chat. */
export const rightsOn = (environmentId: EnvironmentId, isOwner = true) =>
  [
    environmentSession.sessionStateAtom(environmentId),
    AsyncResult.success({
      authenticated: true,
      scopes: ["orchestration:read", ...(isOwner ? [AuthAccessWriteScope] : [])],
    }),
  ] as const;

/**
 * Mac A is this computer, the others are not; one that is left out is not known at all. The owner
 * confirmed them, except Mac B where `confirmedB` is false.
 */
export function computerValues(
  known: { readonly a?: Phase; readonly b?: Phase; readonly c?: Phase },
  { enabledB = true, confirmedB = true, nameB = "Mac B" } = {},
): Seeds {
  const macB = another(MAC_B, nameB);
  const computers = [
    ...(known.b === undefined ? [] : [{ target: macB, phase: known.b, enabled: enabledB }]),
    ...(known.c === undefined ? [] : [{ target: macC, phase: known.c, enabled: true }]),
    ...(known.a === undefined ? [] : [{ target: macA, phase: known.a, enabled: true }]),
  ];
  return [
    [
      environmentCatalog.catalogAtom,
      AsyncResult.success({
        isReady: true,
        entries: new Map(
          computers.map(({ target, enabled }) => [
            target.environmentId,
            {
              target,
              profile: profileOf(target),
              enabled,
              ...(target === macB && !confirmedB ? {} : { confirmed: true }),
            },
          ]),
        ),
      }),
    ],
    ...computers.map(
      ({ target, phase }) =>
        [
          environmentCatalog.stateAtom(target.environmentId),
          AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase }),
        ] as const,
    ),
    ...computers.map(({ target }) => rightsOn(target.environmentId)),
  ];
}

type Seeds = ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]>;

/** A registry for a screen that knows these computers and these answers. They stay as they are. */
export function knownComputers(
  known: Parameters<typeof computerValues>[0],
  answers: Seeds = [],
  options?: Parameters<typeof computerValues>[1],
): AtomRegistry.AtomRegistry {
  const values = [...computerValues(known, options), ...answers];
  const registry = AtomRegistry.make({
    // Without this the app's own connections would replace them once the screen is mounted.
    initialValues: values.map(([atom, value]) => [atom, value, { skipInitialRun: true }] as const),
  });
  // Nothing holds them until then, and what nobody holds is dropped.
  for (const [atom] of values) registry.mount(atom);
  return registry;
}
