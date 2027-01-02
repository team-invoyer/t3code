import type { WaitingIcon } from "@t3tools/client-runtime/harness/waiting-items";
import type { ReactNode } from "react";

/** Paper 03 / 10 row icons: 18 viewBox, 1.5 stroke, drawn at 14. */
const PATHS: Record<WaitingIcon, ReactNode> = {
  question: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M7.2 7.2C7.2 6.2 8 5.5 9 5.5C10 5.5 10.8 6.2 10.8 7.1C10.8 8.3 9 8.4 9 9.8" />
      <circle cx="9" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  play: <path d="M6 4.5V13.5L13.5 9L6 4.5Z" />,
  shield: (
    <>
      <path d="M9 2L15 4.5V8.5C15 12 12.5 14.8 9 16C5.5 14.8 3 12 3 8.5V4.5L9 2Z" />
      <path d="M6.5 9L8.3 10.8L11.5 7.3" />
    </>
  ),
  pullRequest: (
    <>
      <circle cx="5" cy="4.5" r="1.8" />
      <circle cx="13" cy="13.5" r="1.8" />
      <path d="M5 6.3V15M13 11.7V7.5C13 6.4 12.1 5.5 11 5.5H8.5M8.5 5.5L10 4M8.5 5.5L10 7" />
    </>
  ),
  clock: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.5V9L11.5 10.5" />
    </>
  ),
  draft: (
    <>
      <path d="M3.5 4.5C3.5 3.7 4.2 3 5 3H13C13.8 3 14.5 3.7 14.5 4.5V11C14.5 11.8 13.8 12.5 13 12.5H8L5 15V12.5C4.2 12.5 3.5 11.8 3.5 11V4.5Z" />
    </>
  ),
  task: (
    <>
      <rect x="3.5" y="3" width="11" height="12" rx="1.5" />
      <path d="M6.5 7H11.5M6.5 10H10" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="8" width="10" height="7.5" rx="1.5" />
      <path d="M6 8V5.8C6 4.1 7.3 2.8 9 2.8C10.7 2.8 12 4.1 12 5.8V8" />
    </>
  ),
  folder: (
    <path d="M2.5 5C2.5 4.2 3.2 3.5 4 3.5H7L8.5 5H14C14.8 5 15.5 5.7 15.5 6.5V13C15.5 13.8 14.8 14.5 14 14.5H4C3.2 14.5 2.5 13.8 2.5 13V5Z" />
  ),
  branch: (
    <>
      <circle cx="5" cy="4.5" r="1.8" />
      <circle cx="5" cy="13.5" r="1.8" />
      <circle cx="13" cy="8" r="1.8" />
      <path d="M5 6.3V11.7M13 9.8C13 11.5 11.5 12 9.5 12.3L6.8 12.8" />
    </>
  ),
};

export function WaitingIconGlyph({ icon }: { readonly icon: WaitingIcon }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 18"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[icon]}
    </svg>
  );
}
