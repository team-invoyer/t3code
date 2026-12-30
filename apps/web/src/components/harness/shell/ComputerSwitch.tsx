import { useGT } from "gt-react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { useChosenComputerId, useComputerLabel, useComputers, usePickComputer } from "../computers";

/** Which computer a page shows. With one computer there is nothing to pick. */
export function ComputerSwitch() {
  const gt = useGT();
  const computers = useComputers();
  const label = useComputerLabel();
  const chosen = useChosenComputerId();
  const pick = usePickComputer();
  if (computers.length < 2) return null;
  const shown = computers.find(({ environmentId }) => environmentId === chosen);
  return (
    <Select value={chosen} onValueChange={(next) => next !== null && pick(next)}>
      <SelectTrigger
        size="xs"
        variant="ghost"
        className="max-w-56 shrink-0"
        aria-label={gt`Computer this page shows`}
        data-harness-computer={chosen}
      >
        <SelectValue>{shown === undefined ? null : label(shown)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {computers.map((computer) => (
          <SelectItem key={computer.environmentId} value={computer.environmentId}>
            {label(computer)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
