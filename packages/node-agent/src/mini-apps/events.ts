type MiniAppEventPublisher = {
  publish(type: string, payload: unknown, scope?: Record<string, unknown>): void;
};

/** Normalizes the two mini-app event shapes into the shared node-agent event
 * envelope. Change events are nested under `event`; snapshot signals are not. */
export function createMiniAppEventPublisher(events: MiniAppEventPublisher) {
  return (value: unknown) => {
    const message = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const type = typeof message.type === "string" ? message.type : "mini-app.changed";
    const payload = message.event && typeof message.event === "object" ? message.event : message;
    const instanceId = payload && typeof payload === "object"
      ? (payload as Record<string, unknown>).instanceId
      : undefined;
    events.publish(type, payload, typeof instanceId === "string" ? { instanceId } : {});
  };
}
