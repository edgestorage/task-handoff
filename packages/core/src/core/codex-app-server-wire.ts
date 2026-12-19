/**
 * Maximum inbound message size for the shared Codex app-server WebSocket.
 *
 * Both transports configure the same explicit 256 MiB bound instead of relying
 * on library defaults (`ws` 100 MiB, tokio-tungstenite 64 MiB), so one
 * implementation cannot silently reject a message the other accepts.
 */
export const CODEX_APP_SERVER_MAX_MESSAGE_BYTES = 256 * 1024 * 1024;

/**
 * Inbound messages above this size are unusual for the projected timeline
 * (activities are capped well below this) but can still be valid tool output.
 * Report metadata at this threshold so an oversized app-server notification can
 * be identified before it reaches the hard transport limit.
 */
export const CODEX_APP_SERVER_LARGE_MESSAGE_BYTES = 8 * 1024 * 1024;
