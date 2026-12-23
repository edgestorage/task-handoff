import assert from "node:assert/strict";
import test from "node:test";
import { CommandOutputDecoder, consoleDecoder } from "../src/core/command-output.ts";

test("Windows CMD and UTF-8 child records survive every byte split", () => {
  const bytes = Buffer.concat([
    Buffer.from("d6d0cec4b2e2cad40d0a", "hex"),
    Buffer.from("安装中文成功🧪\r"),
    Buffer.from("b0e6b1be", "hex"),
  ]);
  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new CommandOutputDecoder(true, () => consoleDecoder(936));
    assert.equal(decoder.write(bytes.subarray(0, split)) + decoder.write(bytes.subarray(split)) + decoder.end(),
      "中文测试\r\n安装中文成功🧪\r版本");
  }
});

test("UTF-8 never needs a code page probe, including at the record buffer limit", () => {
  const bytes = Buffer.from("a".repeat(65535) + "🧪中文");
  for (const windows of [false, true]) {
    const decoder = new CommandOutputDecoder(windows, () => assert.fail("unexpected legacy decoding"));
    assert.equal(decoder.write(bytes.subarray(0, 65536)) + decoder.write(bytes.subarray(65536)) + decoder.end(), bytes.toString());
  }
});

test("long CP936 records preserve a trailing lead byte and reset at the next line", () => {
  const decoder = new CommandOutputDecoder(true, () => consoleDecoder(936));
  const bytes = Buffer.concat([Buffer.alloc(65533, 97), Buffer.from("d6d0cec4", "hex"), Buffer.from("\n下一行")]);
  assert.equal(decoder.write(bytes.subarray(0, 65536)) + decoder.write(bytes.subarray(65536)) + decoder.end(),
    "a".repeat(65533) + "中文\n下一行");
});
