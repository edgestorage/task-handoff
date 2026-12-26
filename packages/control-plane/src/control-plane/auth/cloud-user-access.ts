import type { CloudConnectivityService } from "../cloud-connectivity/service.ts";
import type { CloudDeviceAccessContext } from "../device-trust/access-context.ts";
import type { ControlPlaneDatabaseRepository } from "../persistence/database/repository.ts";
import type { ControlPlaneUserService } from "./user-service.ts";

export type CloudUserAuthorization = Awaited<ReturnType<ControlPlaneUserService["authorization"]>>;

function unavailable() {
  return Object.assign(new Error("The cloud access binding is no longer valid."), { statusCode: 403, code: "CLOUD_USER_BINDING_INACTIVE" });
}

export function cloudUserAccess(
  state: Pick<CloudConnectivityService, "snapshot" | "ownerUserId">,
  users: Pick<ControlPlaneUserService, "authorization">,
  database: ControlPlaneDatabaseRepository,
) {
  async function resolve(context: CloudDeviceAccessContext, repository = database, revision?: number) {
    const binding = state.snapshot();
    const userId = state.ownerUserId();
    if (binding.status !== "active" || binding.originConflict || !binding.scopes.deviceAccess
      || !userId || binding.bindingId !== context.bindingId || binding.accountId !== context.ownerAccountId
      || (revision !== undefined && binding.bindingRevision !== revision)) throw unavailable();
    const owner = context.accountId === binding.accountId;
    if (context.accessMode === "owner" ? !owner || context.shareGrantId !== undefined : owner || !context.shareGrantId) throw unavailable();
    return users.authorization(userId, repository);
  }

  async function forDevice(pinId: string) {
    const pin = await database.cloudDeviceTrust.getPin(pinId);
    if (pin?.status !== "active") throw unavailable();
    const access = await resolve(pin);
    return { pin, access };
  }

  return { resolve, forDevice };
}
