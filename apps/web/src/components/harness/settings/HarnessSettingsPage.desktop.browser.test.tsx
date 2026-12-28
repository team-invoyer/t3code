import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";

import { render } from "../../../../test/render";

// Desktop detection runs when `~/env` loads, as it does after the real preload script.
const setClientSettings = vi.hoisted(() => {
  const save = vi.fn(async (_settings: ClientSettings) => undefined);
  window.desktopBridge = new Proxy(
    { setClientSettings: save },
    { get: (bridge, name) => Reflect.get(bridge, name) ?? (() => null) },
  ) as never;
  return save;
});

import { HarnessSettingsPage } from "./HarnessSettingsPage";

// The original General page has this row too, but no link leads there any more.
it.each([
  { platform: "MacIntel", shortcut: "⌘Q" },
  { platform: "Win32", shortcut: "Ctrl+Q" },
])("the desktop app on $platform saves how $shortcut quits", async ({ platform, shortcut }) => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, confirmQuit: "hold" });
  await using _screen = await render(<HarnessSettingsPage />);
  const choices = page.getByRole("group", { name: "Quit shortcut" });
  const choice = (name: string) => choices.getByRole("button", { name });
  const holdNote = `Hold ${shortcut} for about a second to quit.`;
  await expect.element(choice("Hold")).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText(holdNote)).toBeVisible();

  for (const { name, confirmQuit, note } of [
    {
      name: "Press twice",
      confirmQuit: "double-click",
      note: `Press ${shortcut} twice, quickly, to quit.`,
    },
    { name: "At once", confirmQuit: "direct", note: `One press of ${shortcut} quits.` },
    { name: "Hold", confirmQuit: "hold", note: holdNote },
  ]) {
    await userEvent.click(choice(name));
    await expect.element(choice(name)).toHaveAttribute("aria-pressed", "true");
    await expect.element(page.getByText(note)).toBeVisible();
    await vi.waitFor(() =>
      expect(setClientSettings).toHaveBeenLastCalledWith(expect.objectContaining({ confirmQuit })),
    );
  }
});
