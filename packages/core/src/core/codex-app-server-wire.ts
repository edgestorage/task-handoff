/**
 * Maximum inbound message size for the shared Codex app-server WebSocket.
 *
 * The Rust transport uses tokio-tungstenite, whose default message limit is
 * 64 MiB. Keep the Node client and the TUI proxy on the same explicit bound so
 * one implementation cannot silently accept more than the other, and so the
 * `ws` library default (100 MiB) is not the de facto protocol limit.
 */
export const CODEX_APP_SERVER_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

/**
 * Inbound messages above this size are unusual for the projected timeline
 * (activities are capped well below this) but can still be valid tool output.
 * Report metadata at this threshold so an oversized app-server notification can
 * be identified before it reaches the hard transport limit.
 */
export const CODEX_APP_SERVER_LARGE_MESSAGE_BYTES = 8 * 1024 * 1024;
