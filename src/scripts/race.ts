import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ledger } from '../ledger.ts';

const [, , name, startAt] = process.argv;
const ledger = new Ledger(join(tmpdir(), 'meterdesk-race.db'));
const results: Record<string, number> = {};
while (Date.now() < Number(startAt)) { /* wait, so both processes start together */ }
for (let i = 0; i < 300; i += 1) {
    let result: string;
    try {
        result = ledger.charge({
            customer: 'a', key: `${name}-${i}`, endpoint: 'e', fingerprint: 'f', units: 1, at: Date.now(),
        }, 400).status;
    } catch (error) {
        result = (error as Error).message;
    }
    results[result] = (results[result] ?? 0) + 1;
}
console.log(name, results);