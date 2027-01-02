import { T } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

/** Says that a box goes on below what it shows, and leads there. It lies on nothing. */
export function MoreBelow({ onClick }: { readonly onClick: () => void }) {
  return (
    <button
      type="button"
      className="flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-input bg-card ps-2.5 pe-2 text-2xs font-medium whitespace-nowrap text-label-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={onClick}
    >
      <T>More below</T>
      <ChevronDownIcon aria-hidden className="size-3" />
    </button>
  );
}
