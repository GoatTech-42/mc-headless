import test from 'node:test';
import assert from 'node:assert/strict';
import { describeLauncherExit, redactLauncherCapture } from '../launcher-exit.mjs';

test('native error output yields a fixed diagnostic, never the token, account, or path', () => {
  const detail = describeLauncherExit(1, null, 'not logged in account=DemoUser accessToken=fake-sensitive-Credentials path=/private/home');
  assert.match(detail, /exit 1.*account\/session failure/);
  assert.doesNotMatch(detail, /DemoUser|Credentials|\/private|accessToken/);
});
test('distinguishes operational reason classes with bounded diagnostic text', () => {
  assert.match(describeLauncherExit(1, null, 'OS: no space left on device'), /no space left/);
  assert.match(describeLauncherExit(2, null, 'error: unexpected argument foo'), /rejected an argument/);
  assert.match(describeLauncherExit(3, null, 'failed to download version metadata'), /download or network/);
  assert.match(describeLauncherExit(4, null, 'permission denied'), /permission error/);
  assert.match(describeLauncherExit(5, null, 'failed to parse JSON'), /incomplete local metadata/);
});
test('reports only approved signal names and code alone when no reason was recognized', () => {
  assert.match(describeLauncherExit(70, null, 'never echo this'), /exit 70.*no recognized message/);
  assert.match(describeLauncherExit(null, 'SIGSEGV', ''), /signal SIGSEGV/);
  assert.doesNotMatch(describeLauncherExit(null, 'private-signal-name', 'never echo this'), /private|echo/);
  assert.match(describeLauncherExit(1, null, 'invalid session' + '.'.repeat(8192)), /no recognized message/);
});


test('persists fixed classification only, never any form of path or identity', () => {
  const input = [
    'AccessToken=abc-private-value',
    '[ERROR] DemoUser permission denied /home/DemoUser/absolute',
    '[ERROR] failed to parse JSON file:///path/to/document',
    '[INFO] relative/thing.txt and C:\\fixture\\windows\\name',
    '[WARN] password: plain-demo',
  ].join('\n');
  const summary = redactLauncherCapture(input, 'DemoUser');
  assert.match(summary, /permission error: 1/);
  assert.match(summary, /incomplete local metadata: 1/);
  assert.doesNotMatch(summary, /[\/\\]|private-value|DemoUser|plain-demo|document|thing\.txt/);
  assert.equal(redactLauncherCapture('\n'), '[none]');
  assert.ok(redactLauncherCapture(input.repeat(1000)).length <= 1000);
});
