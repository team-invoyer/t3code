import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect } from "vite-plus/test";

import { __setClientSettingsForTests } from "~/hooks/useSettings";

/** Expects the clock time in the text `read` renders to follow the Time format setting. */
export async function expectTimeFormatFollowed(
  read: () => Promise<string | null | undefined>,
): Promise<void> {
  try {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat: "24-hour" });
    const in24Hours = await read();
    expect(in24Hours).toMatch(/\d:\d\d/);
    expect(in24Hours).not.toMatch(/[AP]M/);
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat: "12-hour" });
    expect(await read()).toMatch(/\d:\d\d\s[AP]M/);
  } finally {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  }
}
