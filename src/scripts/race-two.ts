import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ledger } from '../ledger.ts';

const db = join(tmpdir(), 'meterdesk-race.db');
for (const file of [db, `${db}-shm`, `${db}-wal`]) {
    rmSync(file, { force: true });
}
new Ledger(db).close();
const startAt = String(Date.now() + 2000);
const runs = ['A', 'B'].map((name) => spawn(process.execPath, [fileURLToPath(new URL('./race.ts', import.meta.url)), name, startAt], { stdio: 'inherit' }));
await Promise.all(runs.map((run) => once(run, 'exit')));
console.log('used', new Ledger(db).used('a', Date.now()));