import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { environmentThreadShells } from "~/state/threads";

import { computerValues, MAC_A, MAC_B } from "../../../../test/computers";
import { awayAtom, awayComputersAtom, environmentIdsAtom } from "./nextSteps";

/** Who is asked and who is away. `chatOn` has a chat. */
function computers(known: Parameters<typeof computerValues>[0], chatOn = MAC_B) {
  const registry = AtomRegistry.make({
    initialValues: [
      ...computerValues(known),
      [
        environmentThreadShells.quietThreadShellsAtom,
        [makeThreadFixture({ environmentId: chatOn })],
      ],
    ],
  });
  try {
    return {
      asked: registry.get(environmentIdsAtom),
      away: [...registry.get(awayAtom)],
      names: registry.get(awayComputersAtom),
    };
  } finally {
    registry.dispose();
  }
}

it("asks every computer, also without chats, and only another one can be away", () => {
  expect(computers({ a: "connected", b: "connected" })).toEqual({
    asked: [MAC_A, MAC_B],
    away: [],
    names: [],
  });
  const off = { away: [MAC_B], names: ["Mac B"] };
  expect(computers({ a: "backoff", b: "backoff" })).toEqual({ asked: [MAC_A, MAC_B], ...off });
  // Its chats were never seen here, so nobody can say that none waits.
  expect(computers({ a: "connected", b: "backoff" }, MAC_A)).toEqual({
    asked: [MAC_A, MAC_B],
    ...off,
  });
  // The hosted app has no computer of its own.
  expect(computers({ b: "backoff" })).toEqual({ asked: [MAC_B], ...off });
});
