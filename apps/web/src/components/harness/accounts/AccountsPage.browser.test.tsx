import type {
  HarnessAccountAddInput,
  HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import { useState, type ReactNode } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { AccountsPage } from "./AccountsPage";
import { HarnessAccountsClientContext, type HarnessAccountsClient } from "./harnessAccountsClient";

const TOKEN = "sk-ant-oat01-SENTINEL-must-not-render";

const MAIN: HarnessAccountView = {
  id: "main",
  label: "Main",
  kind: "signedIn",
  reservedFor: null,
  identity: null,
  meter: {
    fiveHour: { utilization: 0.96, resetsAt: 4_000_000_000 },
    sevenDay: { utilization: 0.54, resetsAt: 4_000_400_000 },
    status: "usable",
    updatedAt: null,
  },
};

/** Stands in for the server: keeps the token on its side, answers with a view without it. */
function FakeServer(props: {
  readonly onAdd: (input: HarnessAccountAddInput) => void;
  readonly children: ReactNode;
}) {
  const [accounts, setAccounts] = useState<ReadonlyArray<HarnessAccountView>>([MAIN]);
  const client: HarnessAccountsClient = {
    accounts: { kind: "ready", value: { accounts, switchAt: 0.98, rolloverAt: 0.8 } },
    add: async (input) => {
      props.onAdd(input);
      const view: HarnessAccountView = {
        id: "acct-1",
        label: input.label,
        kind: "token",
        reservedFor: input.reservedFor,
        identity: input.identity,
        meter: { fiveHour: null, sevenDay: null, status: "usable", updatedAt: null },
      };
      setAccounts((current) => [...current, view]);
      return view;
    },
    remove: async () => undefined,
    setIdentity: async () => undefined,
    markSignedIn: null,
  };
  return (
    <HarnessAccountsClientContext.Provider value={client}>
      {props.children}
    </HarnessAccountsClientContext.Provider>
  );
}

describe("Accounts & usage", () => {
  it("sends the setup token once and never shows it after save", async () => {
    const onAdd = vi.fn<(input: HarnessAccountAddInput) => void>();
    await using _screen = await render(
      <FakeServer onAdd={onAdd}>
        <AccountsPage />
      </FakeServer>,
    );
    await expect.element(page.getByText("Main is near its limit")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "BRC");
    await userEvent.fill(page.getByPlaceholder("sk-ant-oat01-…"), TOKEN);
    await userEvent.click(page.getByRole("radio", { name: "Only these tickets", exact: false }));
    await userEvent.fill(page.getByRole("textbox", { name: "Signs in as (email)" }), "o@brc.lt");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Add account" }));

    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledOnce());
    expect(onAdd.mock.calls[0]![0]).toEqual({
      label: "BRC",
      reservedFor: "BRC",
      token: TOKEN,
      identity: { email: "o@brc.lt", organizationId: null },
    });
    await expect.element(page.getByText("BRC-*").first()).toBeVisible();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(document.documentElement.outerHTML).not.toContain("SENTINEL");
    for (const input of document.querySelectorAll("input")) {
      expect(input.value).not.toContain("SENTINEL");
    }

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await expect.element(page.getByPlaceholder("sk-ant-oat01-…")).toHaveValue("");
  });

  it("says when a limit resets today in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
      vi.setSystemTime(new Date("2026-12-22T14:00:00"));
      const resetsAt = Date.parse("2026-12-22T17:40:00") / 1000;
      const soon: HarnessAccountView = {
        ...MAIN,
        meter: { ...MAIN.meter, fiveHour: { utilization: 0.96, resetsAt }, sevenDay: null },
      };
      const client: HarnessAccountsClient = {
        accounts: { kind: "ready", value: { accounts: [soon], switchAt: 0.98, rolloverAt: 0.8 } },
        add: async () => soon,
        remove: async () => undefined,
        setIdentity: async () => undefined,
        markSignedIn: null,
      };
      await using screen = await render(
        <HarnessAccountsClientContext.Provider value={client}>
          <AccountsPage />
        </HarnessAccountsClientContext.Provider>,
      );
      // The headline and the meter both say it.
      const resets = screen.container.textContent?.match(/resets \d+:\d\d(\s[AP]M)?/g) ?? [];
      expect(resets).toHaveLength(2);
      expect(resets[0]).toBe(resets[1]);
      return resets[0];
    }));

  it("offers Signed in again on a signed-out account only, to the owner", async () => {
    const markSignedIn = vi.fn(async (_accountId: string) => undefined);
    const spare: HarnessAccountView = {
      ...MAIN,
      id: "spare",
      label: "Spare",
      kind: "token",
      meter: { ...MAIN.meter, fiveHour: null, sevenDay: null },
    };
    const signedOut: HarnessAccountView = {
      ...MAIN,
      meter: { ...MAIN.meter, status: "needsSignIn", updatedAt: 1 },
    };
    const client = (owner: boolean): HarnessAccountsClient => ({
      accounts: {
        kind: "ready",
        value: { accounts: [signedOut, spare], switchAt: 0.98, rolloverAt: 0.8 },
      },
      add: async () => spare,
      remove: async () => undefined,
      setIdentity: async () => undefined,
      markSignedIn: owner ? markSignedIn : null,
    });
    const button = () =>
      document.querySelectorAll("[data-harness-account] button[data-signed-in-again]");

    await using screen = await render(
      <HarnessAccountsClientContext.Provider value={client(true)}>
        <AccountsPage />
      </HarnessAccountsClientContext.Provider>,
    );
    await expect.element(page.getByRole("button", { name: "Signed in again" })).toBeVisible();
    expect(button()).toHaveLength(1);
    expect(
      button()[0]!.closest("[data-harness-account]")?.getAttribute("data-harness-account"),
    ).toBe("main");
    await userEvent.click(page.getByRole("button", { name: "Signed in again" }));
    await vi.waitFor(() => expect(markSignedIn).toHaveBeenCalledExactlyOnceWith("main"));

    await screen.rerender(
      <HarnessAccountsClientContext.Provider value={client(false)}>
        <AccountsPage />
      </HarnessAccountsClientContext.Provider>,
    );
    await vi.waitFor(() => expect(button()).toHaveLength(0));
  });
});
