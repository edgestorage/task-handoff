import { BadgeCheck, Bell, Box, Cloud, Container, Cpu, GitBranch, Globe, KeyRound, Keyboard, Layers, Link2, MessagesSquare, Monitor, MonitorSmartphone, Palette, RefreshCw, Users, Zap } from "@lucide/vue";
import { NodeIcon } from "../../../components/nodeIcon.ts";
import { isFeatureEnabled } from "../../../lib/featureFlags.ts";

export type PreferenceSection = "basic" | "input" | "public-access" | "maintenance";
export type SettingsSection = PreferenceSection | "chat" | "images" | "environment-templates" | "projects" | "nodes" | "instances" | "models" | "subscriptions" | "git-credentials" | "triggers" | "notifications" | "mobile-sessions" | "users" | "cloud-connectivity" | "remote-desktop" | "embedded-browser";

type SettingsSectionAccess = {
  notifications: boolean;
  manageSecrets: boolean;
  manageSettings: boolean;
  manageUsers: boolean;
};

export type SettingsGroup = {
  label: string;
  items: { id: SettingsSection; label: string; icon: typeof Box; keywords: string }[];
};

export type SettingsNavigationMode = "full" | "rail" | "drawer";

export function settingsNavigationMode(width: number, collapsed: boolean): SettingsNavigationMode {
  if (width < 800) return "drawer";
  return width < 1200 || collapsed ? "rail" : "full";
}

export function buildSettingsSections(t: (key: string) => string, access: SettingsSectionAccess): SettingsGroup[] {
  return [
    {
      label: t("settings.directory.compute"),
      items: [
        { id: "nodes", label: t("settings.nodes"), icon: NodeIcon, keywords: "Node Agent" },
        { id: "instances", label: t("settings.instances"), icon: Box, keywords: "Instance" },
        { id: "images", label: t("settings.images"), icon: Container, keywords: "Docker" },
        { id: "environment-templates", label: t("settings.environmentTemplates"), icon: Layers, keywords: "Docker" },
      ],
    },
    {
      label: t("settings.directory.general"),
      items: [
        { id: "basic", label: t("settings.basic"), icon: Palette, keywords: t("settings.directory.appearanceTerms") },
        { id: "input", label: t("settings.directory.input"), icon: Keyboard, keywords: t("settings.directory.inputTerms") },
        ...(access.notifications ? [{ id: "notifications" as const, label: t("navigation.notifications.settings"), icon: Bell, keywords: t("navigation.notifications.title") }] : []),
        { id: "mobile-sessions", label: t("settings.mobileSessions.navigation"), icon: MonitorSmartphone, keywords: t("settings.mobileSessions.description") + " CLI" },
      ],
    },
    {
      label: t("settings.directory.development"),
      items: [
        { id: "models", label: t("settings.models"), icon: Cpu, keywords: "API Key Codex Claude" },
        { id: "subscriptions", label: t("settings.codexSubscription.navigation"), icon: BadgeCheck, keywords: `Codex ChatGPT ${t("settings.codexSubscription.loginTitle")}` },
        { id: "embedded-browser", label: t("sessions.tabs.embeddedBrowser"), icon: Globe, keywords: t("settings.directory.browserTerms") },
        { id: "projects", label: t("settings.projects"), icon: GitBranch, keywords: t("settings.directory.projectTerms") },
        ...(access.manageSecrets ? [{ id: "git-credentials" as const, label: t("settings.gitCredentials.navigation"), icon: KeyRound, keywords: t("settings.gitCredentials.description") }] : []),
        { id: "triggers", label: t("settings.directory.triggers"), icon: Zap, keywords: t("settings.directory.triggerTerms") },
      ],
    },
    {
      label: t("settings.directory.integrations"),
      items: [
        { id: "chat", label: t("settings.chat"), icon: MessagesSquare, keywords: t("settings.chatBridge.pageDescription") },
        ...(access.manageSettings ? [{ id: "remote-desktop" as const, label: t("settings.desktopTurn.navigation"), icon: Monitor, keywords: "STUN TURN WebRTC" }] : []),
      ],
    },
    ...(access.manageSettings && isFeatureEnabled("officialAccount") ? [{
      label: t("settings.directory.cloud"),
      items: [{ id: "cloud-connectivity" as const, label: t("settings.cloud.navigation"), icon: Cloud, keywords: t("settings.cloud.description") }],
    }] : []),
    {
      label: t("settings.directory.system"),
      items: [
        ...(access.manageUsers ? [{ id: "users" as const, label: t("settings.userAccess.navigation"), icon: Users, keywords: t("settings.directory.userTerms") }] : []),
        { id: "public-access", label: t("settings.publicAccess.title"), icon: Link2, keywords: t("settings.publicAccess.field") + " URL" },
        { id: "maintenance", label: t("settings.directory.maintenance"), icon: RefreshCw, keywords: t("settings.diagnosticLogs.title") + " " + t("settings.appearance.maintenance") },
      ],
    },
  ];
}

export function filterSettingsSections(groups: SettingsGroup[], query: string): SettingsGroup[] {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return groups;
  return groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const text = `${group.label} ${item.label} ${item.keywords}`.toLowerCase();
      return terms.every((term) => text.includes(term));
    }),
  })).filter((group) => group.items.length > 0);
}
