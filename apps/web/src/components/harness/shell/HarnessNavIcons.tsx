import type { ReactNode } from "react";

// Stroke icons drawn in Paper (Harness screens, sidebar); they take the row's text colour.
function NavSvg({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 18"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const harnessNavIcons = {
  today: (
    <NavSvg>
      <rect x="2" y="2" width="5.5" height="5.5" rx="1.2" />
      <rect x="10.5" y="2" width="5.5" height="5.5" rx="1.2" />
      <rect x="2" y="10.5" width="5.5" height="5.5" rx="1.2" />
      <rect x="10.5" y="10.5" width="5.5" height="5.5" rx="1.2" />
    </NavSvg>
  ),
  waiting: (
    <NavSvg>
      <path d="M2 10L4.2 4.4C4.4 3.9 4.9 3.5 5.5 3.5H12.5C13.1 3.5 13.6 3.9 13.8 4.4L16 10V13.5C16 14.1 15.6 14.5 15 14.5H3C2.4 14.5 2 14.1 2 13.5V10Z" />
      <path d="M2 10H6L7 11.5H11L12 10H16" />
    </NavSvg>
  ),
  tickets: (
    <NavSvg>
      <path d="M2 5C2 4.4 2.4 4 3 4H15C15.6 4 16 4.4 16 5V7C14.9 7 14 7.9 14 9C14 10.1 14.9 11 16 11V13C16 13.6 15.6 14 15 14H3C2.4 14 2 13.6 2 13V11C3.1 11 4 10.1 4 9C4 7.9 3.1 7 2 7V5Z" />
    </NavSvg>
  ),
  projects: (
    <NavSvg>
      <path d="M2 5.5C2 4.7 2.7 4 3.5 4H7L8.5 5.5H14.5C15.3 5.5 16 6.2 16 7V13C16 13.8 15.3 14.5 14.5 14.5H3.5C2.7 14.5 2 13.8 2 13V5.5Z" />
    </NavSvg>
  ),
  sessions: (
    <NavSvg>
      <rect x="2" y="3" width="14" height="12" rx="2" />
      <path d="M5 7L7 9L5 11M9 11H12" />
    </NavSvg>
  ),
  testingRuns: (
    <NavSvg>
      <path d="M15 4.5V14C15 14.6 14.6 15 14 15H4C3.4 15 3 14.6 3 14V4C3 3.4 3.4 3 4 3H12" />
      <path d="M6.5 8.5L9 11L16 4" />
    </NavSvg>
  ),
  council: (
    <NavSvg>
      <circle cx="9" cy="5.5" r="2.2" />
      <circle cx="4" cy="8" r="1.8" />
      <circle cx="14" cy="8" r="1.8" />
      <path d="M5.5 15C5.5 12.5 7 10.8 9 10.8C11 10.8 12.5 12.5 12.5 15M1.5 14C1.5 12.3 2.6 11.2 4 11.2M16.5 14C16.5 12.3 15.4 11.2 14 11.2" />
    </NavSvg>
  ),
  accounts: (
    <NavSvg>
      <circle cx="7" cy="6.5" r="2.8" />
      <path d="M2 15C2 12.5 4.2 10.8 7 10.8C9.8 10.8 12 12.5 12 15" />
      <path d="M11.5 3.8C12.9 4 14 5.1 14 6.5C14 7.9 12.9 9 11.5 9.2M13.5 11.2C15 11.7 16 13 16 15" />
    </NavSvg>
  ),
  nightQueue: (
    <NavSvg>
      <path d="M14.5 11.2A6 6 0 0 1 6.8 3.5 6 6 0 1 0 14.5 11.2Z" />
    </NavSvg>
  ),
  units: (
    <NavSvg>
      <rect x="2" y="3" width="3.6" height="12" rx="1" />
      <rect x="7.2" y="3" width="3.6" height="8" rx="1" />
      <rect x="12.4" y="3" width="3.6" height="10" rx="1" />
    </NavSvg>
  ),
  clientDrafts: (
    <NavSvg>
      <path d="M3 4C3 3.4 3.4 3 4 3H14C14.6 3 15 3.4 15 4V11C15 11.6 14.6 12 14 12H8L5 15V12H4C3.4 12 3 11.6 3 11V4Z" />
      <path d="M6 6.5H12M6 9H10" />
    </NavSvg>
  ),
  runPreview: (
    <NavSvg>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M7.5 6.3V11.7L11.6 9L7.5 6.3Z" />
    </NavSvg>
  ),
  scheduled: (
    <NavSvg>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.5V9L11.5 10.5" />
    </NavSvg>
  ),
  usage: (
    <NavSvg>
      <path d="M3 15H15M5 12V9M9 12V5M13 12V7.5" />
    </NavSvg>
  ),
  search: (
    <NavSvg>
      <circle cx="8" cy="8" r="5" />
      <path d="M11.8 11.8L15.5 15.5" />
    </NavSvg>
  ),
  servers: (
    <NavSvg>
      <rect x="2.5" y="3" width="13" height="5" rx="1.2" />
      <rect x="2.5" y="10" width="13" height="5" rx="1.2" />
      <path d="M5 5.5H6M5 12.5H6" />
    </NavSvg>
  ),
  archived: (
    <NavSvg>
      <rect x="2.5" y="3.5" width="13" height="3.5" rx="1" />
      <path d="M3.5 7V14C3.5 14.6 3.9 15 4.5 15H13.5C14.1 15 14.5 14.6 14.5 14V7M7.5 10H10.5" />
    </NavSvg>
  ),
  rules: (
    <NavSvg>
      <path d="M9 2L15 4.5V8.5C15 12 12.5 14.8 9 16C5.5 14.8 3 12 3 8.5V4.5L9 2Z" />
    </NavSvg>
  ),
  settings: (
    <NavSvg>
      <circle cx="9" cy="9" r="2.3" />
      <path d="M9 2.5V4.3M9 13.7V15.5M15.5 9H13.7M4.3 9H2.5M13.6 4.4L12.3 5.7M5.7 12.3L4.4 13.6M13.6 13.6L12.3 12.3M5.7 5.7L4.4 4.4" />
    </NavSvg>
  ),
} as const;

export type HarnessNavIconName = keyof typeof harnessNavIcons;
