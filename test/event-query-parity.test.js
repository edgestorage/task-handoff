const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { observeNodeEventQueries } = require('./fixtures/event-query-parity.js');

const fixture = JSON.parse(fs.readFileSync(path.join(
  __dirname,
  '../controlled-instance-rs/crates/instance/tests/fixtures/event-query-parity.json',
), 'utf8'));

test('U02.2 event connection query flags match Node Fastify semantics', async () => {
  const observed = await observeNodeEventQueries(fixture.scenarios);
  for (const [index, scenario] of fixture.scenarios.entries()) {
    assert.deepEqual(observed[index], scenario.expected, scenario.name);
  }
});
