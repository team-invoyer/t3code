import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";

import { render, stubGlobal } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { refreshProjects } from "../HarnessDataProviders";
import { refreshTicketsToday } from "../tickets/ticketsQuery";
import { refreshWaitingItems } from "../waiting/harnessWaitingData";
import {
  connectThenRefresh,
  HarnessSettingsClientContext,
  INVOYER_REFRESHERS,
  type HarnessSettingsClient,
} from "./harnessSettingsClient";
import { HarnessSettingsPage } from "./HarnessSettingsPage";

const NEW_TOKEN = "invoyer-SENTINEL-token";

function fakeClient(overrides: Partial<HarnessSettingsClient> = {}): HarnessSettingsClient {
  return {
    invoyer: { kind: "ready", value: { connected: true, account: "Karolis", detail: null } },
    replaceInvoyerToken: async () => undefined,
    projectsRoot: { kind: "ready", value: "~/Code" },
    setProjectsRoot: async () => undefined,
    credentials: { kind: "ready", value: { unlockedUntil: "2099-01-01T10:00:00.000Z" } },
    lockCredentials: async () => undefined,
    claudeModel: {
      kind: "ready",
      value: {
        selected: null,
        models: [
          { slug: "claude-opus-5-5", name: "Opus 5.5" },
          { slug: "claude-sonnet-5-5", name: "Sonnet 5.5" },
        ],
      },
    },
    setClaudeModel: () => undefined,
    ...overrides,
  };
}

describe("Resolver settings", () => {
  it("offers Claude and no other provider", async () => {
    await using screen = await render(
      <HarnessSettingsClientContext.Provider value={fakeClient()}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );
    await expect.element(page.getByRole("heading", { name: "Claude" })).toBeVisible();
    const text = screen.container.textContent ?? "";
    for (const other of ["Codex", "Cursor", "Grok", "OpenCode", "Antigravity", "Kiro", "Gemini"]) {
      expect(text).not.toContain(other);
    }
    for (const gone of ["T3 Connect", "Devices", "Sharing"]) expect(text).not.toContain(gone);
    await expect.element(page.getByText("~/Code")).toBeVisible();
    expect(text).toContain(
      "Each Invoyer project works in one folder: an existing one you pick in Projects, or a new one made in the root folder.",
    );
  });

  // Pairing a phone or another computer exists on no other page.
  it("Phones and computers opens the pairing page", async () => {
    await using screen = await render(
      <HarnessSettingsClientContext.Provider value={fakeClient()}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );
    await expect.element(page.getByText("Phones and computers")).toBeVisible();
    await userEvent.click(page.getByRole("link", { name: "Environments →" }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/settings/connections"),
    );
  });

  it("the session model reads Claude default when unset and saves a picked model", async () => {
    const setClaudeModel = vi.fn((_model: string | null) => undefined);
    await using _screen = await render(
      <HarnessSettingsClientContext.Provider value={fakeClient({ setClaudeModel })}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );
    const trigger = page.getByRole("combobox", { name: "Session model" });
    await expect.element(trigger).toHaveTextContent("Claude default");
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("option", { name: "Sonnet 5.5" }));
    expect(setClaudeModel).toHaveBeenCalledExactlyOnceWith("claude-sonnet-5-5");
  });

  it("Lock now locks the 1Password cache", async () => {
    const lockCredentials = vi.fn(async () => undefined);
    await using _screen = await render(
      <HarnessSettingsClientContext.Provider value={fakeClient({ lockCredentials })}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Lock now" }));
    expect(lockCredentials).toHaveBeenCalledOnce();
  });

  it("a replaced Invoyer token goes to the server and is gone from the page", async () => {
    const replaceInvoyerToken = vi.fn(async (_token: string) => undefined);
    await using _screen = await render(
      <HarnessSettingsClientContext.Provider value={fakeClient({ replaceInvoyerToken })}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );
    await userEvent.click(page.getByRole("button", { name: "Replace" }));
    await userEvent.fill(page.getByLabelText("Invoyer API token"), NEW_TOKEN);
    await userEvent.click(page.getByRole("button", { name: "Save to Keychain" }));
    expect(replaceInvoyerToken).toHaveBeenCalledExactlyOnceWith(NEW_TOKEN);
    await vi.waitFor(() => expect(document.documentElement.outerHTML).not.toContain("SENTINEL"));
    for (const input of document.querySelectorAll("input")) {
      expect(input.value).not.toContain("SENTINEL");
    }
  });

  it("a connected Invoyer token runs the refreshers of Projects, Waiting and the day's plan; a refused one runs none", async () => {
    expect(INVOYER_REFRESHERS).toEqual([refreshProjects, refreshWaitingItems, refreshTicketsToday]);
    const refreshed: string[] = [];
    const refreshers = [() => refreshed.push("projects"), () => refreshed.push("waiting")];

    await connectThenRefresh(async () => ({ _tag: "Failure" }), refreshers);
    expect(refreshed).toEqual([]);

    const result = await connectThenRefresh(async () => ({ _tag: "Success" }), refreshers);
    expect(result._tag).toBe("Success");
    expect(refreshed).toEqual(["projects", "waiting"]);
  });

  it("says how long 1Password stays unlocked in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      await using _screen = await render(
        <HarnessSettingsClientContext.Provider value={fakeClient()}>
          <HarnessSettingsPage />
        </HarnessSettingsClientContext.Provider>,
      );
      const unlocked = page.getByText(/Unlocked until/);
      await expect.element(unlocked).toBeVisible();
      return unlocked.element().textContent;
    }));

  const renderPage = () =>
    render(
      <HarnessSettingsClientContext.Provider value={fakeClient()}>
        <HarnessSettingsPage />
      </HarnessSettingsClientContext.Provider>,
    );

  it("a browser, which the quit shortcut does not reach, does not offer it", async () => {
    await using _screen = await renderPage();
    await expect.element(page.getByRole("group", { name: "Time format" })).toBeVisible();
    expect(page.getByText("Quit shortcut").query()).toBeNull();
  });

  /** A browser whose notification question stays open until `answer`; "default" dismisses it. */
  function fakeBrowser(
    permission: NotificationPermission,
    mode: ClientSettings["notificationMode"],
  ) {
    let question = Promise.withResolvers<NotificationPermission>();
    const notification = { permission, requestPermission: vi.fn(() => question.promise) };
    const stub = stubGlobal("Notification", notification);
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, notificationMode: mode });
    return {
      notification,
      answer: (reply: NotificationPermission) => {
        notification.permission = reply;
        question.resolve(reply);
        question = Promise.withResolvers();
      },
      [Symbol.dispose]: () => {
        stub[Symbol.dispose]();
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };
  }

  const push = page.getByRole("switch", { name: "Push when something waits on you" });
  const allow = page.getByRole("button", { name: "Allow notifications" });
  const blocked = page.getByText(/Notifications are blocked in this browser/);

  // Browsers let a page ask only from a click, and no other reachable page asks.
  it("turning on notifications asks the browser first and stays off when it refuses", async () => {
    using browser = fakeBrowser("default", "off");
    await using _screen = await renderPage();
    await expect.element(push).toBeVisible();
    expect(allow.query()).toBeNull();

    await userEvent.click(push);
    browser.answer("denied");
    await expect.element(blocked).toBeVisible();
    await expect.element(push).not.toBeChecked();
    expect(getClientSettings().notificationMode).toBe("off");

    await userEvent.click(push);
    // Sound switched while the browser's question is still open is kept.
    await userEvent.click(page.getByRole("switch", { name: "Sound" }));
    browser.answer("granted");
    await expect.element(push).toBeChecked();
    expect(getClientSettings().notificationMode).toBe("notifications-and-sound");
    expect(blocked.query()).toBeNull();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(2);
  });

  it("offers to allow notifications until the browser has an answer", async () => {
    using browser = fakeBrowser("default", "notifications");
    await using _screen = await renderPage();

    await userEvent.click(allow);
    await expect.element(allow).toBeDisabled();
    // Closing the question answers nothing, so it can be asked again.
    browser.answer("default");
    await expect.element(allow).toBeEnabled();
    expect(blocked.query()).toBeNull();
    expect(browser.notification.requestPermission).toHaveBeenCalledOnce();

    await userEvent.click(allow);
    browser.answer("granted");
    await vi.waitFor(() => expect(allow.query()).toBeNull());
    expect(blocked.query()).toBeNull();
    await expect.element(push).toBeChecked();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(2);
  });

  it("says a browser blocks notifications until its own settings allow them", async () => {
    using browser = fakeBrowser("default", "notifications");
    await using _screen = await renderPage();

    await userEvent.click(allow);
    browser.answer("denied");
    await expect.element(blocked).toBeVisible();
    expect(allow.query()).toBeNull();
    await expect.element(push).toBeChecked();

    browser.notification.permission = "granted";
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(blocked.query()).toBeNull());
    browser.notification.permission = "denied";
    window.dispatchEvent(new Event("focus"));
    await expect.element(blocked).toBeVisible();

    await userEvent.click(push);
    await vi.waitFor(() => expect(blocked.query()).toBeNull());
    expect(getClientSettings().notificationMode).toBe("off");
  });

  it.each([
    // The desktop app reports this from the start, without asking.
    { permission: "granted", mode: "notifications", says: false },
    { permission: "denied", mode: "notifications", says: true },
    { permission: "denied", mode: "off", says: false },
  ] as const)(
    "opens with permission $permission and notifications $mode",
    async ({ permission, mode, says }) => {
      using browser = fakeBrowser(permission, mode);
      await using _screen = await renderPage();
      await expect.element(push).toBeVisible();
      expect(allow.query()).toBeNull();
      expect(blocked.query() !== null).toBe(says);
      expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    },
  );

  it.each([
    { where: "without notifications", name: "Notification", value: undefined },
    { where: "on plain HTTP", name: "isSecureContext", value: false },
  ])("a browser $where says so instead of a switch", async ({ name, value }) => {
    using _browser = stubGlobal(name, value);
    await using _screen = await renderPage();
    await expect
      .element(page.getByText(/Notifications need a supported browser over HTTPS/))
      .toBeVisible();
    expect(push.query()).toBeNull();
    expect(allow.query()).toBeNull();
    expect(blocked.query()).toBeNull();
    await expect.element(page.getByRole("switch", { name: "Sound" })).toBeVisible();
  });

  it("keeps the Allow notifications button clear of its label in a narrow card", async () => {
    const { innerWidth, innerHeight } = window;
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
    };
    await page.viewport(600, 740);
    using _browser = fakeBrowser("default", "notifications");
    await using _screen = await renderPage();
    await expect.element(allow).toBeVisible();
    const label = page.getByText("Push when something waits on you", { exact: true });
    const card = document.querySelector("#harness-settings-notifications > :last-child");
    const top = label.element().getBoundingClientRect().bottom;
    const right = card?.getBoundingClientRect().right;
    for (const control of [allow, push]) {
      const box = control.element().getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(top);
      expect(box.right).toBeLessThan(right ?? 0);
    }
  });
});
