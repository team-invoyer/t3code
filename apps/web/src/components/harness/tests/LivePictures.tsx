import { liveCheckPictures, type TestCard } from "@t3tools/client-runtime/harness/test-card";

import { useEnvironmentQuery } from "~/state/query";

import { useComputers } from "../computers";
import { TestPictures } from "./TestPictures";
import { testQuery } from "./testsData";

/** The pictures of the live check. They stay on the computer that made them. */
export function LivePictures({
  at: { elsewhere, environmentId, run, ticket, title },
}: {
  readonly at: NonNullable<TestCard["livePictures"]>;
}) {
  const reached = useComputers().some(
    (computer) => computer.environmentId === environmentId && computer.connected,
  );
  const check = useEnvironmentQuery(
    reached ? testQuery({ environmentId, input: { ticket, run } }) : null,
  );
  const pictures = check.data === null ? [] : liveCheckPictures(check.data);
  return (
    <section aria-label={title} className="flex flex-col gap-3 @max-[56rem]/test:order-1">
      <h3 className="text-harness-nav font-semibold text-label-primary">{title}</h3>
      {pictures.length > 0 ? (
        <TestPictures environmentId={environmentId} test={{ ticket, run }} pictures={pictures} />
      ) : check.isPending && check.error === null ? null : (
        <p className="text-xs text-label-secondary">{elsewhere}</p>
      )}
    </section>
  );
}
