// The metered endpoint and the MCP tools over real HTTP, with a clock the tests move by hand.

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import type { AppOptions } from '../src/app.ts';
import { Ledger } from '../src/ledger.ts';

const START = Date.UTC(2026, 11, 26, 12);

async function start(t: TestContext, options: Partial<AppOptions> = {}) {
  const clock = { now: START };
  const ledger = new Ledger();
  const app = createApp({
    ledger, keys: new Map([['key-a', 'a'], ['key-b', 'b']]), pageCustomer: 'a', quota: 10, burst: 100,
    now: () => clock.now, ...options,
  });
  await new Promise<void>((done) => { app.listen(0, '127.0.0.1', done); });
  t.after(() => { app.closeAllConnections(); app.close(); ledger.close(); });
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const words = (text: string, key: string, apiKey = 'key-a') => fetch(`${base}/v1/words`, {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': key }, body: JSON.stringify({ text }),
  });
  const tool = async (name: string, args: object, idempotencyKey?: string) => {
    const response = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: args, _meta: { 'app.tensorpass/idempotencyKey': idempotencyKey } },
      }),
    });
    const data = /^data: (.*)$/m.exec(await response.text())?.[1] ?? '';
    return JSON.parse(data).result as { isError?: boolean; content: { text: string }[] };
  };
  return { base, clock, ledger, words, tool };
}

const codeOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

test('ten copies of one request that arrive together are charged once', async (t) => {
  const { ledger, words } = await start(t);
  const answers = await Promise.all(Array.from({ length: 10 }, () => words('one two three', 'same')));
  assert.deepEqual(new Set(answers.map(({ status }) => status)), new Set([200]));
  assert.equal(answers.filter(({ headers }) => headers.get('idempotent-replayed') === 'false').length, 1);
  assert.equal(ledger.used('a', START), 3);
});

test('requests that arrive together never pass the quota', async (t) => {
  const { ledger, words } = await start(t);
  const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => words('one two three', `k${i}`)));
  assert.equal(answers.filter(({ status }) => status === 200).length, 3);
  assert.equal(answers.filter(({ status }) => status === 402).length, 5);
  assert.equal(ledger.used('a', START), 9);
});

test('a key used again for another request is a conflict, and another customer may use the same key', async (t) => {
  const { words } = await start(t);
  assert.equal((await words('one two', 'k')).status, 200);
  const conflict = await words('two one', 'k');
  assert.equal(conflict.status, 409);
  assert.equal(await codeOf(conflict), 'idempotency_conflict');
  assert.equal((await words('one two three', 'k', 'key-b')).status, 200);
});

test('a replay at a full quota still gets its answer', async (t) => {
  const { words } = await start(t, { quota: 2 });
  await words('one two', 'k');
  assert.equal((await words('three', 'other')).status, 402);
  assert.equal((await words('one two', 'k')).status, 200);
});

test('the quota starts again with the month', async (t) => {
  const { clock, words } = await start(t, { quota: 2 });
  await words('one two', 'december');
  assert.equal((await words('one', 'more')).status, 402);
  clock.now = Date.UTC(2027, 0, 1);
  assert.equal((await words('one', 'january')).status, 200);
});

test('a burst past the limit waits as long as Retry-After says', async (t) => {
  const { clock, words } = await start(t, { burst: 2, perSecond: 0.5 });
  await words('a', '1');
  await words('a', '2');
  const refused = await words('a', '3');
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '2');
  clock.now += 2000;
  assert.equal((await words('a', '3')).status, 200);
});

test('a request with no valid key, no idempotency key or no text is charged nothing', async (t) => {
  const { base, ledger, words } = await start(t);
  assert.equal((await words('one', 'k', 'wrong')).status, 401);
  assert.equal((await words('  ', 'k')).status, 400);
  const keyless = await fetch(`${base}/v1/words`, {
    method: 'POST', headers: { authorization: 'Bearer key-a' }, body: '{"text":"one"}',
  });
  assert.equal(await codeOf(keyless), 'idempotency_key_required');
  assert.equal(ledger.used('a', START), 0);
});

test('the chat reads the page customer\'s usage and no other, whatever the model asks', async (t) => {
  const { tool, words } = await start(t);
  await words('one two', 'k');
  await words('one two three four', 'k', 'key-b');
  const usage = JSON.parse((await tool('get_usage', { customer: 'b' })).content[0].text);
  assert.equal(usage.used, 2);
  assert.deepEqual(usage.byDay, [{ day: '2026-12-26', endpoint: '/v1/words', requests: 1, units: 2 }]);
});

test('copies of one approved alert save one alert', async (t) => {
  const { ledger, tool } = await start(t);
  await Promise.all([1, 2, 3].map(() => tool('set_usage_alert', { units: 8 }, 'call-1')));
  assert.deepEqual(ledger.alerts('a'), [8]);
  assert.equal((await tool('set_usage_alert', { units: 11 }, 'call-2')).isError, true);
});

test('a page of another site may not call the tools', async (t) => {
  const { base } = await start(t);
  const response = await fetch(`${base}/api/mcp`, { method: 'POST', headers: { origin: 'https://other.example' } });
  assert.equal(response.status, 403);
});
