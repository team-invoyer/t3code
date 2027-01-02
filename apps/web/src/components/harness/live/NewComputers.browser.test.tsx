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
  await expect.element(page.getByText("Mac B", { exact: true })).toBeVisible();
  expect(page.getByRole("listitem").element().textContent).toMatch(/^New computer:\sMac B/u);
  await expect.element(page.getByText("mac-b.example.test", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "This is mine" })).toBeVisible();
  expect(page.getByRole("listitem").elements()).toHaveLength(1);
});

it("names what a computer hides in its own name, and keeps its address out of it", async () => {
  const registry = knownComputers({ a: "connected", b: "connected" }, [], {
    confirmedB: false,
    nameB: "Office \u00b7 192.168.1.20\u202e",
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <NewComputers />
    </RegistryContext>,
  );
  await expect.element(page.getByText("mac-b.example.test", { exact: true })).toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).not.toContain("\u202e");
  expect(text).toContain("202E");
  expect(screen.container.querySelector("bdi")?.textContent).toContain("192.168.1.20");
  expect(screen.container.querySelector("bdi")?.textContent).not.toContain("mac-b");
});
