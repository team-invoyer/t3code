import { RegistryContext } from "@effect/atom-react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { chosenComputerAtom, pickedComputerAtom } from "../computers";
import { HarnessDataProviders } from "../HarnessDataProviders";
import { HarnessTopBar } from "./HarnessTopBar";

/** A page with something the owner ticked, as the night queue has. */
function Page() {
  const [ticked, setTicked] = useState(false);
  return (
    <>
      <HarnessTopBar title="Night queue" oneComputer />
      <input
        type="checkbox"
        aria-label="Queue ABC-160"
        checked={ticked}
        onChange={() => setTicked(!ticked)}
      />
    </>
  );
}
const pageOf = (registry: ReturnType<typeof knownComputers>) => (
  <RegistryContext value={registry}>
    <HarnessDataProviders>
      <Page />
    </HarnessDataProviders>
  </RegistryContext>
);
const computer = page.getByRole("combobox", { name: "Computer this page shows" });

it("switches the page to another computer, and nothing ticked goes along", async () => {
  const registry = knownComputers({ a: "connected", b: "backoff" }, [[pickedComputerAtom, null]]);
  await using _screen = await render(pageOf(registry));
  const box = page.getByRole("checkbox", { name: "Queue ABC-160" });
  await userEvent.click(box);
  await expect.element(box).toBeChecked();
  expect(registry.get(chosenComputerAtom)).toBe(MAC_A);

  await userEvent.click(computer);
  await userEvent.click(page.getByRole("option", { name: "Mac B · not connected" }));
  await expect.element(computer).toHaveTextContent("Mac B · not connected");
  expect(registry.get(chosenComputerAtom)).toBe(MAC_B);
  await expect.element(box).not.toBeChecked();
});

it("has nothing to switch with one computer", async () => {
  await using _screen = await render(pageOf(knownComputers({ a: "connected" })));
  await expect.element(page.getByRole("heading", { name: "Night queue" })).toBeVisible();
  expect(computer.query()).toBeNull();
});
