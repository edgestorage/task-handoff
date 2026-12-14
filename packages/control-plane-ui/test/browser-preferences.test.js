import assert from "node:assert/strict";
import test from "node:test";
import { browserDestination, restorableBrowserUrls, validBrowserPreferenceUrl } from "../src/apps/control-plane/instance-detail/browserPreferences.ts";

test("browser address input distinguishes search queries, local services and explicit URLs", () => {
  const preferences = { engine: "Bing" };
  assert.equal(browserDestination("hello world", preferences), "https://www.bing.com/search?q=hello%20world");
  assert.equal(browserDestination("localhost:8000", preferences), "http://localhost:8000/");
  assert.equal(browserDestination("example.com:8443/app", preferences), "https://example.com:8443/app");
  assert.equal(browserDestination("http://internal", preferences), "http://internal/");
  assert.throws(() => browserDestination("file:///tmp/test", preferences));
  assert.equal(browserDestination("a & b", { engine: "custom", searchUrl: "https://search.example/?q=%s" }), "https://search.example/?q=a%20%26%20b");
  assert.equal(validBrowserPreferenceUrl("https://name:pass@example.org/", false), false);
  assert.equal(validBrowserPreferenceUrl("https://search.example/", true), false);
});

test("restored browser tabs only include ordinary web URLs without credentials", () => {
  assert.deepEqual(restorableBrowserUrls(["https://example.org/", "about:blank", "file:///private", "https://user:pass@example.org", null]), ["https://example.org/"]);
  assert.deepEqual(restorableBrowserUrls({ invalid: true }), []);
});
