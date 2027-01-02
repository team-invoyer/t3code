import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { toastManager } from "~/components/ui/toast";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { serverEnvironment } from "~/state/server";

import { knownComputers, MAC_A, MAC_B, rightsOn } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { pickedComputerAtom } from "../computers";
import { HarnessSettingsLiveProvider } from "./harnessSettingsClient";
import { HarnessSettingsPage } from "./HarnessSettingsPage";

const settingsOf = (name: string): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  harnessOpPath: `/op of ${name}`,
  harnessPush: { ...DEFAULT_SERVER_SETTINGS.harnessPush, apnsKeyId: `Key of ${name}` },
});
const settings = (picked: typeof MAC_A | null, ofB: ServerSettings | null = settingsOf("B")) => (
  <RegistryContext
    value={knownComputers({ a: "connected", b: "connected" }, [
      [pickedComputerAtom, picked],
      [serverEnvironment.settingsValueAtom(MAC_A), settingsOf("A")],
      [serverEnvironment.settingsValueAtom(MAC_B), ofB],
    ])}
  >
    <HarnessSettingsPage />
  </RegistryContext>
);
const change = (label: string) =>
  page.getByText(label, { exact: true }).element().closest(".min-h-10")!.querySelector("button")!;

const tokenOn = (picked: typeof MAC_A, isOwner: boolean) => {
  const connected = AsyncResult.success({
    trackers: [{ tracker: "invoyer", connected: true, account: "a@example.com", detail: null }],
  });
  return (
    <RegistryContext
      value={knownComputers({ a: "connected", b: "connected" }, [
        [pickedComputerAtom, picked],
        rightsOn(MAC_B, isOwner),
        ...[MAC_A, MAC_B].flatMap((environmentId) => [
          [serverEnvironment.settingsValueAtom(environmentId), settingsOf("A")] as const,
          [issueTrackerEnvironment.connections({ environmentId, input: {} }), connected] as const,
        ]),
      ])}
    >
      <HarnessSettingsLiveProvider>
        <HarnessSettingsPage />
      </HarnessSettingsLiveProvider>
    </RegistryContext>
  );
};

describe("Settings of another computer", () => {
  it("offers to replace the Invoyer token on the owner's own computers alone", async () => {
    const replace = page.getByRole("button", { name: "Replace", exact: true });
    for (const [picked, isOwner, count] of [
      [MAC_A, false, 1],
      [MAC_B, true, 1],
      [MAC_B, false, 0],
    ] as const) {
      await using _screen = await render(tokenOn(picked, isOwner));
      await expect.element(page.getByText("Signed in as a@example.com")).toBeVisible();
      expect(replace.elements(), `${picked} ${isOwner}`).toHaveLength(count);
    }
  });

  it("names it, and shows and saves its own values", async () => {
    using toast = vi.spyOn(toastManager, "add");
    await using screen = await render(settings(MAC_B));
    await expect.element(page.getByText("/op of B")).toBeVisible();
    await expect.element(page.getByText("Key of B")).toBeVisible();
    const text = screen.container.textContent;
    expect(text).not.toContain("of A");
    expect(text).toContain("SettingsMac B");

    await userEvent.click(change("Vault id"));
    await userEvent.fill(page.getByRole("textbox", { name: "Vault id" }), "abc");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    // The test's connection may not write; the refusal says where it would have gone.
    await vi.waitFor(() =>
      expect(JSON.stringify(toast.mock.calls)).toContain("change settings on Mac B"),
    );
  });

  it("changes nothing before that computer told its settings", async () => {
    await using _screen = await render(settings(MAC_B, null));
    await expect.element(page.getByText("Vault id", { exact: true })).toBeVisible();
    // Saving one alert field sends the others along, and those would be empty.
    for (const label of ["1Password CLI", "Vault id", "APNs key id"]) {
      expect(change(label).disabled).toBe(true);
    }
  });
});
