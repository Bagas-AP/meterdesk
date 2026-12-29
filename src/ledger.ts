import { DatabaseSync } from "node:sqlite";

export interface Usage {
    customer: string;
    key: string;
    endpoint: string;
    fingerprint: string;
    units: number;
    at: number;
}

export interface EndpointUsage {
    day: string;
    endpoint: string;
    requests: number;
    units: number;
}
// SQL for the calendar month (UTC) of a row. `at` is the usage table column, not a variable.
const MONTH = "strftime('%Y-%m', at / 1000, 'unixepoch')";
export type Charge =
    | { status: "charged" | "replayed"; used: number }
    | { status: "conflict" }
    | { status: "over_quota"; used: number };

export class Ledger {
    private readonly db: DatabaseSync;

    constructor(path = ":memory:") {
        this.db = new DatabaseSync(path, { timeout: 5000 });
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        customer TEXT NOT NULL,
        key TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        units INTEGER NOT NULL CHECK (units > 0),
        at INTEGER NOT NULL,
        PRIMARY KEY (customer, key)
      );
      CREATE TABLE IF NOT EXISTS alerts (
        customer TEXT NOT NULL,
        key TEXT NOT NULL,
        units INTEGER NOT NULL CHECK (units > 0),
        PRIMARY KEY (customer, key)
      );
    `);
    }

    used(customer: string, at: number): number {
        const row = this.db
            .prepare(
                `SELECT COALESCE(SUM(units), 0) AS used FROM usage
       WHERE customer = ? AND ${MONTH} = strftime('%Y-%m', ? / 1000, 'unixepoch')`,
            )
            .get(customer, at) as { used: number };
        return row.used;
    }

    charge(usage: Usage, quota: number): Charge {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = this.chargeLocked(usage, quota);
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }

    private chargeLocked(
        { customer, key, endpoint, fingerprint, units, at }: Usage,
        quota: number,
    ): Charge {
        const seen = this.db
            .prepare("SELECT fingerprint FROM usage WHERE customer = ? AND key = ?")
            .get(customer, key) as { fingerprint: string } | undefined;
        const used = this.used(customer, at);
        if (seen) {
            return seen.fingerprint === fingerprint
                ? { status: "replayed", used }
                : { status: "conflict" };
        }
        if (used + units > quota) {
            return { status: "over_quota", used };
        }
        this.db
            .prepare(
                "INSERT INTO usage (customer, key, endpoint, fingerprint, units, at) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .run(customer, key, endpoint, fingerprint, units, at);
        return { status: "charged", used: used + units };
    }

    byDay(customer: string, since: number): EndpointUsage[] {
        return this.db
            .prepare(
                `SELECT date(at / 1000, 'unixepoch') AS day, endpoint, COUNT(*) AS requests, SUM(units) AS units
       FROM usage WHERE customer = ? AND at >= ? GROUP BY day, endpoint ORDER BY day, endpoint`,
            )
            .all(customer, since) as unknown as EndpointUsage[];
    }

    setAlert(
        customer: string,
        key: string,
        units: number,
    ): { units: number; created: boolean } {
        const { changes } = this.db
            .prepare(
                "INSERT INTO alerts (customer, key, units) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
            )
            .run(customer, key, units);
        const row = this.db
            .prepare("SELECT units FROM alerts WHERE customer = ? AND key = ?")
            .get(customer, key) as { units: number };
        return { units: row.units, created: Number(changes) === 1 };
    }

    alerts(customer: string): number[] {
        const rows = this.db
            .prepare("SELECT units FROM alerts WHERE customer = ? ORDER BY units")
            .all(customer);
        return rows.map((row) => Number(row.units));
    }

    close(): void {
        this.db.close();
    }
}
