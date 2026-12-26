import type { ControlPlaneDatabase } from "../persistence/database/index.ts";
import type {
  ControlPlaneDatabaseRepository,
} from "../persistence/database/repository.ts";

export type { ControlPlaneCloudDeviceTrustRepository } from "../persistence/database/repository.ts";
export type { CloudDeviceAccessContext } from "./access-context.ts";

export type ControlPlaneDeviceTrustTransaction = ControlPlaneDatabaseRepository;

export type ControlPlaneDeviceTrustStore = {
  transaction<T>(operation: (repository: ControlPlaneDeviceTrustTransaction) => Promise<T>): Promise<T>;
};

export function createControlPlaneDeviceTrustStore(
  database: Pick<ControlPlaneDatabase, "transaction">,
): ControlPlaneDeviceTrustStore {
  return {
    transaction: (operation) => database.transaction(operation),
  };
}
