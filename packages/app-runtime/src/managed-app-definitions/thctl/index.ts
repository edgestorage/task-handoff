import type { ManagedAppProvider } from "../types";
import { thctlDefinition } from "./definition.ts";

export { THCTL_MANAGED_VERSION } from "./definition.ts";

export const thctlProvider: ManagedAppProvider = {
  id: "thctl",
  definition: ({ env }) => thctlDefinition(env),
};
