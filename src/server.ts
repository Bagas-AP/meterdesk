import { createApp } from './app.ts';
import { isDemo, runDemo } from './demo.ts';
import { Ledger } from './ledger.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const PORT = Number(process.env.PORT ?? 4700);
const QUOTA = 50_000;
const CUSTOMER = 'acme';

function seed(ledger: Ledger, now: number): void {
    for (let back = 13; back >= 0; back -= 1) {
        const day = now - back * DAY_MS;
        const summaries = back === 3 ? 60 : 6 + (back % 4);
        for (let i = 0; i < summaries; i += 1) {
            const key = `seed-s-${back}-${i}`;
            ledger.charge({
                customer: CUSTOMER, key, endpoint: '/v1/summaries', fingerprint: key, units: 200, at: day - i * 1000,
            }, QUOTA);
        }
        const key = `seed-w-${back}`;
        ledger.charge({ customer: CUSTOMER, key, endpoint: '/v1/words', fingerprint: key, units: 500, at: day }, QUOTA);
    }
}

const ledger = new Ledger(process.env.DB_PATH ?? ':memory:');
seed(ledger, Date.now());
const keys = new Map([[process.env.DEMO_API_KEY ?? 'demo-key', CUSTOMER]]);
createApp({
    ledger, keys, pageCustomer: CUSTOMER, quota: QUOTA, demo: (name) => (isDemo(name) ? runDemo(name) : null),
})
    .listen(PORT, () => console.log(`meterdesk on http://localhost:${PORT}`));