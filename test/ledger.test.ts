import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger } from '../src/ledger.ts';

const request = { customer: 'a', key: 'k1', endpoint: '/v1/words', fingerprint: 'x', units: 3, at: Date.now() };

test('a retry is charged once', () => {
    const ledger = new Ledger();
    ledger.charge(request, 5);
    ledger.charge(request, 5);
    assert.equal(ledger.used('a', request.at), 3);
});

test('the same key for a different request is a conflict', () => {
    const ledger = new Ledger();
    ledger.charge(request, 5);
    assert.equal(ledger.charge({ ...request, fingerprint: 'y' }, 5).status, 'conflict');
});

test('the quota holds, and a retry still gets its answer', () => {
    const ledger = new Ledger();
    ledger.charge(request, 5);
    assert.equal(ledger.charge({ ...request, key: 'k2' }, 5).status, 'over_quota');
    assert.equal(ledger.charge(request, 5).status, 'replayed');
});