export function assertWslDeletionAllowed(deleteVolumes: boolean) {
  if (!deleteVolumes) {
    throw Object.assign(new Error("WSL cannot remove an instance while keeping its distribution. Stop the instance to keep its data."), {
      statusCode: 409, code: "WSL_STORAGE_RETENTION_UNSUPPORTED",
    });
  }
}
