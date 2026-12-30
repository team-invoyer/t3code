import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { computerValues, MAC_A, MAC_B } from "../../../test/computers";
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
  { picked = null as typeof MAC_A | null, enabledB = true } = {},
) =>
  AtomRegistry.make({
    initialValues: [...computerValues(known, { enabledB }), [pickedComputerAtom, picked]],
  });

describe("the computers of the Mac app", () => {
  it("lists every switched-on computer, this one first", () => {
    const both = registryOf({ a: "connected", b: "backoff" });
    expect(both.get(computersAtom)).toEqual([
      { environmentId: MAC_A, name: "Mac A", connected: true },
      { environmentId: MAC_B, name: "Mac B", connected: false },
    ]);
    const off = registryOf({ a: "connected", b: "available" }, { enabledB: false });
    expect(off.get(computersAtom).map(({ name }) => name)).toEqual(["Mac A"]);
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
  });
});
