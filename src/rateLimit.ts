export class RateLimit {
    private readonly buckets = new Map<string, { tokens: number; at: number }>();
    private readonly burst: number;
    private readonly perSecond: number;

    constructor(burst: number, perSecond: number) {
        this.burst = burst;
        this.perSecond = perSecond;
    }

    take(customer: string, now: number): number {
        const bucket = this.buckets.get(customer) ?? { tokens: this.burst, at: now };
        const tokens = Math.min(this.burst, bucket.tokens + (Math.max(0, now - bucket.at) / 1000) * this.perSecond);
        const allowed = tokens >= 1;
        this.buckets.set(customer, { tokens: allowed ? tokens - 1 : tokens, at: now });
        return allowed ? 0 : Math.ceil((1 - tokens) / this.perSecond);
    }
}