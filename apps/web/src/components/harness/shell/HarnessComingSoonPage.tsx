import { T, useMessages } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";

import { HarnessContentCard } from "./HarnessContentCard";
import { HarnessTopBar } from "./HarnessTopBar";
import { harnessNavItemForScreen, type HarnessPlaceholderScreen } from "./harnessNav";

export function HarnessComingSoonPage({ screen }: { readonly screen: HarnessPlaceholderScreen }) {
  const m = useMessages();
  const item = harnessNavItemForScreen(screen);
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={item ? m(item.label) : screen} />
        <HarnessContentCard>
          <T>
            <p className="text-harness-nav text-label-secondary">This screen is coming soon.</p>
          </T>
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
