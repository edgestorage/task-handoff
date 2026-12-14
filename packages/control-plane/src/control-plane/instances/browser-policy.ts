import { BrowserAutomationPolicySchema, defaultBrowserAutomationPolicy, type BrowserAutomationPolicy } from "@task-handoff/protocol/embedded-browser-control";
import type { ControlPlaneDatabase } from "../persistence/database/index.ts";

export class BrowserPolicyStore {
  private readonly repository: ControlPlaneDatabase["browserPolicy"];
  private current = defaultBrowserAutomationPolicy;
  private writing = false;

  constructor(repository: ControlPlaneDatabase["browserPolicy"]) {
    this.repository = repository;
  }

  async init() {
    const stored = await this.repository.get();
    if (stored !== undefined) this.current = BrowserAutomationPolicySchema.parse(stored);
  }

  get() { return this.current; }

  async update(input: BrowserAutomationPolicy) {
    const parsed = BrowserAutomationPolicySchema.parse(input);
    if (this.writing || parsed.revision !== this.current.revision) {
      throw Object.assign(new Error("Browser policy has changed. Reload settings."), { statusCode: 409, code: "BROWSER_POLICY_CONFLICT" });
    }
    if (parsed.automationEnabled === this.current.automationEnabled && parsed.authorizationMode === this.current.authorizationMode
      && parsed.allowPageCreation === this.current.allowPageCreation) return false;
    this.writing = true;
    try {
      const next = { ...parsed, revision: parsed.revision + 1 };
      await this.repository.put(next);
      this.current = next;
      return true;
    } finally {
      this.writing = false;
    }
  }
}
