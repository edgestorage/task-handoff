import { useStorage } from "@vueuse/core";
import { z } from "zod";
import { normalizeDesktopBrowserUrl } from "./browserAddressSuggestions.ts";

export const browserSearchEngines = {
  Google: "https://www.google.com/search?q=",
  Bing: "https://www.bing.com/search?q=",
  Baidu: "https://www.baidu.com/s?wd=",
  DuckDuckGo: "https://duckduckgo.com/?q=",
};
export const browserZoomLevels = [75, 90, 100, 110, 125, 150, 175, 200];
const preferences = z.object({
  engine: z.enum(["Google", "Bing", "Baidu", "DuckDuckGo", "custom"]).catch("Google"),
  searchUrl: z.string().catch(""),
  newTab: z.enum(["home", "blank", "custom"]).catch("home"),
  homeUrl: z.string().catch(""),
  zoom: z.number().refine(value => browserZoomLevels.includes(value)).catch(100),
  restore: z.boolean().catch(false),
  record: z.boolean().catch(true),
  recent: z.boolean().catch(true),
  suggest: z.boolean().catch(true),
});
export type BrowserPreferences = z.infer<typeof preferences>;

export function useBrowserPreferences() {
  return useStorage("taskhandoff.browser.preferences", preferences.parse({}), undefined, {
    writeDefaults: false,
    onError: () => undefined,
    serializer: {
      read(raw) {
        try { return preferences.parse(JSON.parse(raw)); }
        catch { return preferences.parse({}); }
      },
      write: JSON.stringify,
    },
  });
}

export function validBrowserPreferenceUrl(value: string, search = false) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      && (!search || (url.pathname + url.search).includes("%s"));
  } catch { return false; }
}

export function browserDestination(input: string, prefs: BrowserPreferences) {
  const value = input.trim();
  if (!value) throw new Error("Empty address");
  if (/^(?:[\w+.-]+:|localhost(?:[/:]|$)|\[|[^\s/]+[./])/i.test(value) && !/\s/.test(value.split("/")[0]!)) {
    if (/^[a-z][\w+.-]*:(?!\/\/|\d)/i.test(value)) throw new Error("Invalid scheme");
    return normalizeDesktopBrowserUrl(value);
  }
  const query = encodeURIComponent(value);
  if (prefs.engine !== "custom") return browserSearchEngines[prefs.engine] + query;
  if (!validBrowserPreferenceUrl(prefs.searchUrl, true)) throw new Error("Invalid search URL");
  return prefs.searchUrl.replace("%s", query);
}

export function restorableBrowserUrls(value: unknown) {
  return Array.isArray(value) ? value.filter((url): url is string => typeof url === "string" && validBrowserPreferenceUrl(url)) : [];
}
