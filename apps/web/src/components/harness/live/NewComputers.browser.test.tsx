import { RegistryContext } from "@effect/atom-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { knownComputers } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { NewComputers } from "./NewComputers";

it("offers to confirm a new computer by its name and its address, and no other one", async () => {
  const registry = knownComputers({ a: "connected", b: "connected", c: "connected" }, [], {
    confirmedB: false,
  });
  await using _screen = await render(
    <RegistryContext value={registry}>
      <div style={{ width: 220 }}>
        <NewComputers />
      </div>
    </RegistryContext>,
  );
  await expect
    .element(page.getByText("New computer: Mac B · mac-b.example.test", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "This is mine" })).toBeVisible();
  expect(page.getByRole("listitem").elements()).toHaveLength(1);
});
