import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";

export interface HarnessTopBarProps {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  /** The primary action, e.g. a filled "Open ticket" button. */
  readonly action?: ReactNode;
}

export function HarnessTopBar({ title, subtitle, action }: HarnessTopBarProps) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const searchLabel = gt`Ticket, session or branch`;
  return (
    <header
      className="flex h-11 shrink-0 items-center gap-2.5 rounded-harness-panel border border-card bg-muted ps-4 pe-2.25 text-xs antialiased"
      data-harness-topbar=""
    >
      <h1 className="shrink-0 text-harness-title font-semibold text-label-primary">{title}</h1>
      <p className="min-w-0 grow truncate text-label-secondary">{subtitle}</p>
      <button
        type="button"
        className="flex h-6.5 w-69 shrink-0 cursor-pointer items-center gap-2 rounded-harness-row bg-secondary ps-2.5 pe-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={gt`Search`}
        onClick={() => openCommandPalette()}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 14 14"
          className="size-3.5 shrink-0 text-label-tertiary"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        >
          <circle cx="6" cy="6" r="4.3" />
          <path d="M9.3 9.3L12.5 12.5" />
        </svg>
        <span className="min-w-0 grow truncate text-label-tertiary">{searchLabel}</span>
        {shortcut ? (
          <kbd className="rounded-sm bg-card px-1.25 py-px font-sans text-3xs text-label-secondary">
            {shortcut}
          </kbd>
        ) : null}
      </button>
      {action}
    </header>
  );
}
