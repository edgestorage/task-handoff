import type { AiSessionProviderCapability } from "@task-handoff/protocol/control-plane";
import type { AiSessionHistoryItem, AiSessionModelSelection } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionControlProvider, AiSessionController } from "./ai-session-control";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import type { AiSessionDiscoveryCoordinator, AiSessionDiscoveryProvider } from "./ai-session-discovery";

export type AiSessionProviderDescriptor = {
  agent: string;
  controlProvider: AiSessionControlProvider;
  discoveryProvider?: AiSessionDiscoveryProvider;
  ensureReady?: () => void | Promise<void>;
  resume?: (item: AiSessionHistoryItem, storyAgentTools: AiSessionAgentToolName[]) => AiSessionModelSelection | void | Promise<AiSessionModelSelection | void>;
  capability: AiSessionProviderCapability | (() => AiSessionProviderCapability);
};

export class AiSessionProviderRegistry {
  private readonly descriptors = new Map<string, AiSessionProviderDescriptor>();

  constructor(
    private readonly controller: AiSessionController,
    private readonly discovery: AiSessionDiscoveryCoordinator,
  ) {}

  register(descriptor: AiSessionProviderDescriptor) {
    if (descriptor.agent !== descriptor.controlProvider.agent) {
      throw new Error(`AI Session provider descriptor ${descriptor.agent} controls ${descriptor.controlProvider.agent}.`);
    }
    if (this.descriptors.has(descriptor.agent)) {
      throw new Error(`Duplicate AI Session provider descriptor: ${descriptor.agent}`);
    }
    this.descriptors.set(descriptor.agent, descriptor);
    this.controller.register(descriptor.controlProvider, {
      steerSupported: () => {
        const capability = typeof descriptor.capability === "function" ? descriptor.capability() : descriptor.capability;
        return capability.actions.steer === true;
      },
    });
    if (descriptor.discoveryProvider) this.discovery.register(descriptor.discoveryProvider);
    return descriptor;
  }

  get(agent: string) {
    return this.descriptors.get(agent);
  }

  capability(agent: string) {
    const capability = this.get(agent)?.capability;
    return typeof capability === "function" ? capability() : capability;
  }

  require(agent: string) {
    const descriptor = this.get(agent);
    if (!descriptor) {
      throw Object.assign(new Error(`${agent} sessions do not have a registered provider runtime.`), {
        code: "AI_SESSION_PROVIDER_UNAVAILABLE",
        statusCode: 400,
      });
    }
    return descriptor;
  }

  async ensureReady(agent: string) {
    await this.require(agent).ensureReady?.();
  }

  async resume(item: AiSessionHistoryItem, storyAgentTools: AiSessionAgentToolName[] = []) {
    const descriptor = this.require(item.agent);
    await descriptor.ensureReady?.();
    if (descriptor.resume) {
      return descriptor.resume(item, storyAgentTools);
    }
    return descriptor.controlProvider.resumeSession?.(item.providerSessionId, item.modelSelection, item.reasoningEffort, storyAgentTools);
  }

  capabilities() {
    return [...this.descriptors.keys()].map((agent) => this.capability(agent)!);
  }
}
