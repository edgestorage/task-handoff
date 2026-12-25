import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const app = process.argv[2];
const team = process.env.APPLE_TEAM_ID;
assert.ok(app && team, 'Expected an exported .app and APPLE_TEAM_ID');
const service = path.join(app, 'PlugIns/AgentNotificationService.appex');
const bundle = 'com.taskhandoff.mobile';
const sharedGroup = `${team}.${bundle}.notifications`;

function plist(input) {
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input }));
}

execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
for (const target of [app, service]) {
  const info = plist(readFileSync(path.join(target, 'Info.plist')));
  const signed = plist(execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', target]));
  const identifier = target === app ? bundle : `${bundle}.notifications`;
  assert.equal(info.CFBundleIdentifier, identifier);
  assert.equal(signed['application-identifier'], `${team}.${identifier}`);
  assert.equal(info.NotificationKeychainGroup, sharedGroup);
  assert.ok(signed['keychain-access-groups']?.includes(sharedGroup), `${identifier} cannot access the shared notification Keychain`);
  if (target === app) {
    assert.equal(signed['aps-environment'], 'production');
  } else {
    assert.equal(info.NSExtension?.NSExtensionPointIdentifier, 'com.apple.usernotifications.service');
  }
}
