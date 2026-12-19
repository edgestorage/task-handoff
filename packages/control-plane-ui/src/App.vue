<template>
  <AppAccessView v-if="isAppAccessRoute" />
  <AuthGate v-else-if="isCliAuthorizeRoute">
    <CliAuthorizeView />
  </AuthGate>
  <AuthGate v-else>
    <ControlPlaneWorkbench
      :mode="isStandaloneWindow ? 'standalone' : 'workbench'"
      :initial-instance-id="simpleWindowRoute?.instanceId"
      :initial-view="simpleWindowRoute?.view"
      :initial-window-key="simpleWindowRoute?.key"
    />
  </AuthGate>
  <Toaster position="top-right" />
</template>

<script setup lang="ts">
import { computed } from "vue";
import AuthGate from "./apps/control-plane/AuthGate.vue";
import AppAccessView from "./apps/control-plane/app-access/AppAccessView.vue";
import CliAuthorizeView from "./apps/control-plane/cli-authorize/CliAuthorizeView.vue";
import ControlPlaneWorkbench from "./apps/control-plane/ControlPlaneWorkbench.vue";
import { isSimpleWindowLocation, parseSimpleWindowRoute } from "./apps/control-plane/simple-window/simpleWindowIdentity";
import { Toaster } from "./components/ui/sonner";

const isAppAccessRoute = computed(() => window.location.pathname.startsWith("/apps/access/"));
const isCliAuthorizeRoute = computed(() => window.location.pathname === "/cli/authorize");
const simpleWindowRoute = computed(() => parseSimpleWindowRoute(window.location));
const isStandaloneWindow = computed(() => isSimpleWindowLocation(window.location));
</script>
