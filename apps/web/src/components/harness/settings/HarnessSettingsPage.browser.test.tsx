import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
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

  it("a connected Invoyer token rereads Projects, Waiting and the day's plan; a refused one does not", async () => {
    expect(INVOYER_REFRESHERS).toEqual([refreshProjects, refreshWaitingItems, refreshTicketsToday]);
    const refreshed: string[] = [];
    const refreshers = [() => refreshed.push("projects"), () => refreshed.push("waiting")];

    await connectThenRefresh(async () => ({ _tag: "Failure" }), refreshers);
    expect(refreshed).toEqual([]);

    const result = await connectThenRefresh(async () => ({ _tag: "Success" }), refreshers);
    expect(result._tag).toBe("Success");
    expect(refreshed).toEqual(["projects", "waiting"]);
  });
});
