import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../web/sw.js', import.meta.url), 'utf8');
function worker(cacheControl = '') {
  const events = new Map(), writes = [], fetched = [];
  const context = {
    URL, self: { location: { origin: 'http://127.0.0.1:5173' }, addEventListener: (name, handler) => events.set(name, handler) },
    caches: { open: async () => ({ put: async request => { writes.push(request.url); } }), match: async () => undefined },
    fetch: async request => { fetched.push(request.url); return new Response('local content', { headers: { 'Cache-Control': cacheControl } }); },
  };
  vm.runInNewContext(source, context);
  return { writes, fetched, async get(path) {
    let response; const pending = [];
    events.get('fetch')({ request: { url: 'http://127.0.0.1:5173' + path, method: 'GET' },
      respondWith(value) { response = value; }, waitUntil(value) { pending.push(value); } });
    if (response) await response; await Promise.all(pending);
    return !!response;
  } };
}
test('standalone editor resources and filesystem APIs bypass the app offline cache', async () => {
  const value = worker();
  assert.equal(await value.get('/api/resource?folder=private&path=art.png'), false);
  assert.equal(await value.get('/api/session'), false);
  assert.equal(await value.get('/editor/app.js'), false);
  assert.equal(await value.get('/theme.hymod'), false);
  assert.deepEqual(value.fetched, []); assert.deepEqual(value.writes, []);
});
test('a local no-store response is returned without persisting it as an offline app page', async () => {
  const value = worker('no-store');
  assert.equal(await value.get('/'), true); assert.equal(value.fetched.length, 1); assert.deepEqual(value.writes, []);
});
test('ordinary app resources still populate the offline cache', async () => {
  const value = worker('no-cache');
  assert.equal(await value.get('/app.js'), true); assert.deepEqual(value.writes, ['http://127.0.0.1:5173/app.js']);
});
