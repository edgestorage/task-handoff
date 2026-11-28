import type {
  MiniAppEngineCapability,
  MiniAppProviderProbe,
} from "@task-handoff/mini-app-protocol";
import type {
  BackendExecutionProvider,
  MiniAppProviderInvokeRequest,
  MiniAppProviderResult,
} from "./provider.ts";

export type TestingProviderOptions = {
  id?: string;
  available?: boolean;
  engines?: MiniAppEngineCapability[];
  handler: (request: MiniAppProviderInvokeRequest) => Promise<MiniAppProviderResult> | MiniAppProviderResult;
};

/** Provider abstraction test double. It never executes local package code. */
export class TestingExecutionProvider implements BackendExecutionProvider {
  readonly id: string;
  readonly requests: MiniAppProviderInvokeRequest[] = [];
  readonly cancelled: string[] = [];
  private readonly available: boolean;
  private readonly engines: MiniAppEngineCapability[];
  private readonly handler: TestingProviderOptions["handler"];

  constructor(options: TestingProviderOptions) {
    this.id = options.id || "remote-test";
    this.available = options.available !== false;
    this.engines = options.engines || [{
      engine: "node",
      available: true,
      abiVersions: [1],
      isolation: { available: true, kind: "test" },
    }];
    this.handler = options.handler;
  }

  async probe(): Promise<MiniAppProviderProbe> {
    return {
      providerId: this.id,
      available: this.available,
      engines: this.engines,
      ...(this.available ? {} : { reason: "The testing Provider is marked unavailable." }),
    };
  }

  async invoke(request: MiniAppProviderInvokeRequest) {
    this.requests.push(request);
    return this.handler(request);
  }

  async cancel(requestId: string) {
    this.cancelled.push(requestId);
  }
}
