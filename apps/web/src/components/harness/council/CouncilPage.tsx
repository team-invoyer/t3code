import { useEnvironmentQuery } from "~/state/query";

import { useChosenComputerId } from "../computers";
import { councilReviewsQuery } from "./councilQuery";
import { CouncilView } from "./CouncilView";

export function CouncilPage() {
  const environmentId = useChosenComputerId();
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : councilReviewsQuery({ environmentId, input: {} }),
  );
  return <CouncilView reviews={data} error={error} />;
}
