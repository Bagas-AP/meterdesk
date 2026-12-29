// The page's two demos. Each run starts its own copy of the API on an empty ledger, sends real HTTP requests to it
// and counts the answers, so the sample customer's bill stays as it is.

import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { Ledger } from './ledger.ts';

const QUOTA = 100;
const CUSTOMER = 'demo';
const TEXT = 'one two three'; // 3 units

const DEMOS = {
    // One request sent 50 times, as an app that retries does: every copy has the same key.
    retry: { sent: 50, usedBefore: 0, keyOf: () => 'same-key' },
    // 20 different requests at once, with 10 units left of the quota.
    quota: { sent: 20, usedBefore: 90, keyOf: (i: number) => `key-${i}` },
};

export type DemoName = keyof typeof DEMOS;

export interface DemoResult {
    sent: number;
    charged: number;
    replayed: number;
    refused: number;
    unitsEach: number;
    used: number;
    quota: number;
}

export function isDemo(name: string): name is DemoName {
    return Object.hasOwn(DEMOS, name);
}

export async function runDemo(name: DemoName): Promise<DemoResult> {
    const { sent, usedBefore, keyOf } = DEMOS[name];
    const ledger = new Ledger();
    const at = Date.now();
    if (usedBefore > 0) {
        ledger.charge({
            customer: CUSTOMER, key: 'before', endpoint: '/v1/words', fingerprint: 'before', units: usedBefore, at,
        }, QUOTA);
    }
    const app = createApp({
        ledger, keys: new Map([['key', CUSTOMER]]), pageCustomer: CUSTOMER, quota: QUOTA, burst: sent, now: () => at,
    });
    try {
        await new Promise<void>((resolve, reject) => {
            app.once('error', reject);
            app.listen(0, '127.0.0.1', resolve);
        });
        const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/v1/words`;
        const answers = await Promise.all(Array.from({ length: sent }, async (_, i) => {
            const response = await fetch(url, {
                method: 'POST',
                headers: { authorization: 'Bearer key', 'idempotency-key': keyOf(i) },
                body: JSON.stringify({ text: TEXT }),
            });
            await response.arrayBuffer();
            return { status: response.status, replayed: response.headers.get('idempotent-replayed') === 'true' };
        }));
        return {
            sent,
            charged: answers.filter(({ status, replayed }) => status === 200 && !replayed).length,
            replayed: answers.filter(({ status, replayed }) => status === 200 && replayed).length,
            refused: answers.filter(({ status }) => status === 402).length,
            unitsEach: TEXT.split(' ').length,
            used: ledger.used(CUSTOMER, at),
            quota: QUOTA,
        };
    } finally {
        app.closeAllConnections();
        app.close();
        ledger.close();
    }
}
