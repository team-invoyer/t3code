import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../../CommandPalette.logic";
import { localIsoDate } from "../tickets/ticketGroups";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { ALL_ITEMS, type HarnessNavTarget } from "./harnessNav";
import { harnessNavIcons } from "./HarnessNavIcons";

/** Harness screens and today's tickets for the palette root, plus "Open <CODE>" for a typed code. */
export function useHarnessPaletteItems(query: string): {
  readonly items: ReadonlyArray<CommandPaletteActionItem>;
  readonly openTicket: CommandPaletteActionItem | null;
} {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { tickets } = useTicketsToday(localIsoDate(useNowMs()));
  const go = async (target: HarnessNavTarget) => {
    await (target.kind === "route"
      ? navigate({ to: target.to })
      : navigate({ to: "/soon/$screen", params: { screen: target.screen } }));
  };
  const openCode = async (code: string) => {
    await navigate({ to: "/tickets/$code", params: { code } });
  };
  const ticketIcon = <span className={ITEM_ICON_CLASS}>{harnessNavIcons.tickets}</span>;

  const screens = ALL_ITEMS.map((item): CommandPaletteActionItem => ({
    kind: "action",
    value: `harness:${item.id}`,
    searchTerms: [m(item.label)],
    title: m(item.label),
    icon: item.icon ? (
      <span className={ITEM_ICON_CLASS}>{harnessNavIcons[item.icon]}</span>
    ) : (
      ticketIcon
    ),
    run: () => go(item.target),
  }));
  const todayTickets = (tickets ?? []).map((ticket): CommandPaletteActionItem => ({
    kind: "action",
    value: `harness-ticket:${ticket.code}`,
    searchTerms: [ticket.code, ticket.title],
    title: `${ticket.code} ${ticket.title}`,
    icon: ticketIcon,
    run: () => openCode(ticket.code),
  }));
  const code = harnessTaskCode(query);
  const openTicket: CommandPaletteActionItem | null =
    code === null
      ? null
      : {
          kind: "action",
          value: `harness-open:${code}`,
          searchTerms: [code],
          title: gt`Open ${{ code }}`,
          icon: ticketIcon,
          run: () => openCode(code),
        };
  return { items: [...screens, ...todayTickets], openTicket };
}
