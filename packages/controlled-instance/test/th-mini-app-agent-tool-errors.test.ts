import assert from "node:assert/strict";
import test from "node:test";
import { thMiniAppAgentToolErrorCode } from "../src/th-mini-apps/bridge.ts";

test("agent tool execution errors map to stable MCP result codes", () => {
  assert.equal(thMiniAppAgentToolErrorCode("timeout"), "AGENT_TOOL_TIMEOUT");
  assert.equal(thMiniAppAgentToolErrorCode("cancelled"), "AGENT_TOOL_CANCELLED");
  assert.equal(thMiniAppAgentToolErrorCode("input_invalid"), "AGENT_TOOL_INPUT_INVALID");
  assert.equal(thMiniAppAgentToolErrorCode("output_invalid"), "AGENT_TOOL_OUTPUT_INVALID");
  assert.equal(thMiniAppAgentToolErrorCode("limit_exceeded"), "AGENT_TOOL_OUTPUT_INVALID");
  assert.equal(thMiniAppAgentToolErrorCode("capability_denied"), "AGENT_TOOL_APPROVAL_DENIED");
  assert.equal(thMiniAppAgentToolErrorCode("capability_unavailable"), "AGENT_TOOL_UNAVAILABLE");
  assert.equal(thMiniAppAgentToolErrorCode("method_not_found"), "AGENT_TOOL_NOT_FOUND");
  assert.equal(thMiniAppAgentToolErrorCode("provider_failed"), "AGENT_TOOL_EXECUTION_FAILED");
});
