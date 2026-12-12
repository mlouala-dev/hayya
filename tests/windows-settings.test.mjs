import assert from 'node:assert/strict';
import test from 'node:test';
import { connectWindowsSettings } from '../web/windows-settings.js';

test('a rejected Windows design reports the error and still applies the current settings', async t => {
  const channel = new EventTarget();
  const state = { migrated: true, revision: 3, values: { baseSpeed: 47 }, pending: 'candidate', archive: null };
  let applied, rejection;
  channel.postMessage = ({ id, action, body }) => {
    let result;
    if (action === 'read') result = state;
    if (action === 'size') result = 2;
    if (action === 'chunk') result = 'AAA=';
    if (action === 'update') {
      rejection = JSON.parse(JSON.stringify(body));
      result = { ...state, revision: 4, pending: null };
    }
    queueMicrotask(() => channel.dispatchEvent(new MessageEvent('message', { data: { id, result } })));
  };
  const oldChrome = globalThis.chrome;
  globalThis.chrome = { webview: channel };
  t.after(() => { if (oldChrome === undefined) delete globalThis.chrome; else globalThis.chrome = oldChrome; });
  const settings = connectWindowsSettings({ getValues: () => ({}), apply: value => { applied = value; },
    mods: { replaceWindowsMod: () => {} }, report: message => assert.fail(message) });
  await settings.refresh();
  assert.equal(rejection.op, 'candidate');
  assert.equal(rejection.revision, 3);
  assert.equal(rejection.values, null);
  assert.ok(rejection.error);
  assert.deepEqual(applied, { baseSpeed: 47 });
});
