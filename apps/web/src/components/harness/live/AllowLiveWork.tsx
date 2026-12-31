import { RegistryContext } from "@effect/atom-react";
import { allowing, takesFrom } from "@t3tools/client-runtime/harness/live-computer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessNamedComputer } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { use, useState } from "react";

import { Button } from "~/components/ui/button";
import { steady } from "~/lib/steadyPresses";

import { useComputers } from "../computers";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { chooseLiveComputer, useLiveComputer } from "./liveComputer";

/** One of the owner's computers while the one for live work does not take its tickets, else null. */
export function useNotAllowed(environmentId: EnvironmentId | null): HarnessNamedComputer | null {
  const { chosen } = useLiveComputer();
  const computer = useComputers().find((entry) => entry.environmentId === environmentId);
  return chosen == null ||
    computer === undefined ||
    computer.isOwn !== true ||
    takesFrom(chosen, computer.environmentId)
    ? null
    : computer;
}

/** Puts one of the owner's computers on the list for live work, or takes it off. */
function useAllowing(computer: HarnessNamedComputer, allowed: boolean) {
  const registry = use(RegistryContext);
  const { chosen } = useLiveComputer();
  const [saving, setSaving] = useState(false);
  return {
    disabled: saving || chosen == null,
    onClick: () => {
      if (chosen == null) return;
      setSaving(true);
      void chooseLiveComputer(registry, allowing(chosen, computer, allowed)).then(() =>
        setSaving(false),
      );
    },
  };
}

export function AllowLiveWork({
  computer,
  className,
}: {
  readonly computer: HarnessNamedComputer;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <HarnessPillButton
      {...steady(computer.environmentId)}
      {...useAllowing(computer, true)}
      className={className}
    >
      {gt`Allow live work`}
    </HarnessPillButton>
  );
}

/** A computer that the one for live work takes tickets from, with the way off its list. */
export function TakenFrom({ computer }: { readonly computer: HarnessNamedComputer }) {
  const gt = useGT();
  return (
    <li className="flex h-6 items-center rounded-full bg-secondary ps-2.5 pe-0.5 text-label-primary">
      {computer.name}
      <Button
        size="icon-micro"
        variant="ghost-muted"
        aria-label={gt`Don't take work from ${{ computer: computer.name }}`}
        {...useAllowing(computer, false)}
      >
        <XIcon />
      </Button>
    </li>
  );
}
