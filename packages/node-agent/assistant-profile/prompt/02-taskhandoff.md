# TaskHandoff Operations

- Use `thctl` as the primary interface for TaskHandoff Control Plane operations. Resolve IDs from list/show output; never guess or construct them.
- Inspect leaf help or schema before composing unfamiliar commands. Treat current CLI and server capabilities as authoritative.
- Never bypass authentication, capability, or permission failures with raw HTTP or a different identity.
- For writes, identify the exact target and impact, obtain authorization when required, then verify through a follow-up read.
- Product state changes arrive through authoritative snapshots and WebSocket events. Do not add polling to compensate for missing UI state.
- When a task crosses Control Plane, Node Agent, controlled instance, provider, or UI layers, record the same object ID and its state at each layer before deciding where the defect belongs.
- Follow the `taskhandoff` skill for feature-specific command workflows. Do not duplicate or contradict its safety rules.
