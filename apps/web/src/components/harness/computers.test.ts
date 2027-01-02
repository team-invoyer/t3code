import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { computerValues, MAC_A, MAC_B, rightsOn } from "../../../test/computers";
import {
  chosenComputerAtom,
  computersAtom,
  connectionsAtom,
  invoyerReadersAtom,
  offlineComputerAtom,
  pickedComputerAtom,
} from "./computers";

const registryOf = (
  known: Parameters<typeof computerValues>[0],
  {
    picked = null as typeof MAC_A | null,
    enabledB = true,
    confirmedB = true,
    /** Computers where this device may only look and chat. */
    others = [] as ReadonlyArray<typeof MAC_A>,
  } = {},
) => {
  const values = new Map<Atom.Atom<unknown>, unknown>([
    ...computerValues(known, { enabledB, confirmedB }),
    ...others.map((id) => rightsOn(id, false)),
    [pickedComputerAtom, picked],
  ]);
  return AtomRegistry.make({ initialValues: [...values] });
};

describe("the computers of the Mac app", () => {
  it("lists every switched-on computer, this one first", () => {
    const both = registryOf({ a: "connected", b: "backoff" });
    expect(both.get(computersAtom)).toEqual([
      { environmentId: MAC_A, name: "Mac A", connected: true, isOwn: true },
      { environmentId: MAC_B, name: "Mac B", connected: false, isOwn: true },
    ]);
    const off = registryOf({ a: "connected", b: "available" }, { enabledB: false });
    expect(off.get(computersAtom).map(({ name }) => name)).toEqual(["Mac A"]);
  });

  it("asks a computer nothing until the owner confirmed it, whatever rights it reports", () => {
    const registry = registryOf(
      { a: "connected", b: "connected" },
      { confirmedB: false, picked: MAC_B },
    );
    expect(registry.get(computersAtom).map(({ name }) => name)).toEqual(["Mac A"]);
    expect(registry.get(chosenComputerAtom)).toBe(MAC_A);
    expect(registry.get(invoyerReadersAtom)).toEqual([MAC_A]);
    expect(registry.get(connectionsAtom).connected).toBe(MAC_A);
    // Also when it is the only one there is.
    const alone = registryOf({ b: "connected" }, { confirmedB: false });
    expect(alone.get(computersAtom)).toEqual([]);
    expect(alone.get(invoyerReadersAtom)).toEqual([]);
  });

  it("shows this computer until another one is picked, and again once that one is gone", () => {
    const known = { a: "connected", b: "connected" } as const;
    expect(registryOf(known).get(chosenComputerAtom)).toBe(MAC_A);
    expect(registryOf(known, { picked: MAC_B }).get(chosenComputerAtom)).toBe(MAC_B);
    expect(registryOf({ a: "connected" }, { picked: MAC_B }).get(chosenComputerAtom)).toBe(MAC_A);
    // Without a computer of its own the app has nothing to show for one, and takes the first of several.
    expect(registryOf({ b: "connected" }).get(chosenComputerAtom)).toBeNull();
    expect(registryOf({ b: "connected", c: "connected" }).get(chosenComputerAtom)).toBe(MAC_B);
    // One that is only off stays picked: its pages say that it is not connected.
    expect(
      registryOf({ a: "connected", b: "backoff" }, { picked: MAC_B }).get(chosenComputerAtom),
    ).toBe(MAC_B);
  });

  it("reads Invoyer through the picked computer, else through the next connected one", () => {
    const readers = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args).get(invoyerReadersAtom);
    expect(readers({ a: "connected", b: "connected" }, { picked: MAC_B })).toEqual([MAC_B, MAC_A]);
    expect(readers({ a: "connected", b: "backoff" }, { picked: MAC_B })).toEqual([MAC_A]);
    expect(readers({ a: "backoff", b: "backoff" }, { picked: MAC_B })).toEqual([MAC_B]);
    expect(readers({ a: "backoff" })).toEqual([MAC_A]);
  });

  it("reads Invoyer through no computer that is not the owner's, unless it is the only one", () => {
    const readers = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args).get(invoyerReadersAtom);
    const both = { a: "connected", b: "connected" } as const;
    expect(readers(both, { others: [MAC_B] })).toEqual([MAC_A]);
    expect(readers(both, { others: [MAC_B], picked: MAC_B })).toEqual([MAC_A]);
    expect(readers({ a: "backoff", b: "connected" }, { others: [MAC_B] })).toEqual([MAC_A]);
    expect(readers({ a: "backoff", b: "connected" }, { others: [MAC_B], picked: MAC_B })).toEqual(
      [],
    );
    expect(readers({ a: "connected" }, { others: [MAC_A] })).toEqual([MAC_A]);
    // Its own chats still show.
    expect(
      registryOf(both, { others: [MAC_B] })
        .get(computersAtom)
        .map(({ isOwn, name }) => [name, isOwn]),
    ).toEqual([
      ["Mac A", true],
      ["Mac B", false],
    ]);
  });

  it("knows a computer that is off, but never calls the only one so", () => {
    const both = registryOf({ a: "connected", b: "backoff" });
    expect(both.get(offlineComputerAtom(MAC_A))).toBeNull();
    expect(both.get(offlineComputerAtom(MAC_B))?.name).toBe("Mac B");
    expect(registryOf({ a: "backoff" }).get(offlineComputerAtom(MAC_A))).toBeNull();
  });

  it("tells a page's computer that is still being reached from one that is off", () => {
    const connections = (...args: Parameters<typeof registryOf>) =>
      registryOf(...args).get(connectionsAtom);
    expect(connections({ a: "connecting", b: "connected" })).toEqual({
      connected: MAC_B,
      connecting: true,
    });
    expect(connections({ a: "connected", b: "connecting" })).toEqual({
      connected: MAC_A,
      connecting: false,
    });
    expect(connections({ a: "backoff" })).toEqual({ connected: "", connecting: false });
    // Nothing is read from one that is not the owner's.
    expect(connections({ a: "connected", b: "connected" }, { others: [MAC_B] }).connected).toBe(
      MAC_A,
    );
  });
});
