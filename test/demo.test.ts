// The page's two demos, and the route that runs them.

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/app.ts';
import { isDemo, runDemo } from '../src/demo.ts';
import { Ledger } from '../src/ledger.ts';

test('50 copies of one request are charged once', async () => {
    const { sent, charged, replayed, refused, used } = await runDemo('retry');
    assert.deepEqual({ sent, charged, replayed, refused, used }, { sent: 50, charged: 1, replayed: 49, refused: 0, used: 3 });
});

test('20 requests with 10 units left stay under the quota', async () => {
    const { sent, charged, replayed, refused, used } = await runDemo('quota');
    assert.deepEqual({ sent, charged, replayed, refused, used }, { sent: 20, charged: 3, replayed: 0, refused: 17, used: 99 });
});

test('a demo run leaves the page customer\'s bill alone, and only this site may start one', async (t) => {
    const ledger = new Ledger();
    const app = createApp({
        ledger, keys: new Map(), pageCustomer: 'a', quota: 10, demo: (name) => (isDemo(name) ? runDemo(name) : null),
    });
    await new Promise<void>((done) => { app.listen(0, '127.0.0.1', done); });
    t.after(() => { app.closeAllConnections(); app.close(); ledger.close(); });
    const post = (name: string, headers: Record<string, string> = {}) => fetch(
        `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/demo/${name}`, { method: 'POST', headers },
    );
    assert.equal((await post('retry')).status, 200);
    assert.equal(ledger.used('a', Date.now()), 0);
    assert.equal((await post('toString')).status, 404);
    assert.equal((await post('retry', { origin: 'https://other.example' })).status, 403);
});
