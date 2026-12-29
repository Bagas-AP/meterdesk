import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Ledger } from './ledger.ts';
import { RateLimit } from './rateLimit.ts';
import { readFile } from 'node:fs/promises';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { toolServer } from './tools.ts';
import type { DemoResult } from './demo.ts';

export interface AppOptions {
    ledger: Ledger;
    keys: Map<string, string>;
    pageCustomer: string;
    quota: number;
    burst?: number;
    perSecond?: number;
    now?: () => number;
    demo?: (name: string) => Promise<DemoResult> | null;
}

const MAX_BODY_BYTES = 16 * 1024;
const MAX_KEY_LENGTH = 200;

class HttpError extends Error {
    readonly status: number;
    readonly code: string;
    readonly headers: Record<string, string>;

    constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.headers = headers;
    }
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
}

async function readText(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            throw new HttpError(413, 'body_too_large', `The body is over ${MAX_BODY_BYTES} bytes`);
        }
        chunks.push(chunk);
    }
    let input: unknown;
    try {
        input = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text?: unknown } | null)?.text;
    } catch {
        throw new HttpError(400, 'invalid_json', 'The body is not JSON');
    }
    if (typeof input !== 'string' || !input.trim()) {
        throw new HttpError(400, 'invalid_text', 'Send { "text": "..." }');
    }
    return input;
}

export function createApp(options: AppOptions): Server {
    const { ledger, keys, pageCustomer, quota, now = Date.now } = options;
    const limit = new RateLimit(options.burst ?? 10, options.perSecond ?? 5);
    const demoLimit = new RateLimit(5, 1);

    async function words(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const customer = keys.get(/^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '');
        if (!customer) {
            throw new HttpError(401, 'invalid_key', 'Unknown API key');
        }
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || !key || key.length > MAX_KEY_LENGTH) {
            throw new HttpError(400, 'idempotency_key_required', 'Send an Idempotency-Key header');
        }
        const wait = limit.take(customer, now());
        if (wait > 0) {
            throw new HttpError(429, 'rate_limited', 'Too many requests', { 'retry-after': String(wait) });
        }
        const input = await readText(request);
        const count = input.trim().split(/\s+/).length;
        const fingerprint = createHash('sha256').update(`/v1/words\n${input}`).digest('hex');
        const charge = ledger.charge({ customer, key, endpoint: '/v1/words', fingerprint, units: count, at: now() }, quota);
        if (charge.status === 'conflict') {
            throw new HttpError(409, 'idempotency_conflict', 'This key was used for a different request');
        }
        if (charge.status === 'over_quota') {
            throw new HttpError(402, 'quota_exceeded', `This request needs ${count} units, ${quota - charge.used} are left`);
        }
        json(response, 200, { words: count, units: count, used: charge.used, quota }, {
            'idempotent-replayed': String(charge.status === 'replayed'),
        });
    }

    // For the routes that only this site's own page calls.
    function requirePagePost(request: IncomingMessage): void {
        const { origin, host } = request.headers;
        if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) {
            throw new HttpError(403, 'origin_refused', 'This origin may not call the page\'s routes');
        }
        if (request.method !== 'POST') {
            throw new HttpError(405, 'method_not_allowed', 'Use POST', { allow: 'POST' });
        }
    }

    async function demo(name: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
        requirePagePost(request);
        const wait = demoLimit.take('page', now());
        if (wait > 0) {
            throw new HttpError(429, 'rate_limited', 'Too many runs, try again in a second', { 'retry-after': String(wait) });
        }
        const run = options.demo?.(name);
        if (!run) {
            throw new HttpError(404, 'not_found', 'Nothing here');
        }
        json(response, 200, await run);
    }

    async function mcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
        requirePagePost(request);
        const server = toolServer({ ledger, customer: pageCustomer, quota, now });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        response.on('close', () => {
            void transport.close();
            void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(request, response);
    }

    async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const { pathname } = new URL(request.url ?? '/', 'http://localhost');
        if (pathname === '/v1/words' && request.method === 'POST') {
            return words(request, response);
        }
        if (pathname === '/api/mcp') {
            return mcp(request, response);
        }
        if (pathname.startsWith('/api/demo/')) {
            return demo(pathname.slice('/api/demo/'.length), request, response);
        }
        if (pathname === '/api/usage') {
            const byDay = ledger.byDay(pageCustomer, now() - 14 * 24 * 60 * 60 * 1000);
            return json(response, 200, { used: ledger.used(pageCustomer, now()), quota, byDay });
        }
        if (pathname === '/') {
            const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
            return;
        }
        throw new HttpError(404, 'not_found', 'Nothing here');
    }

    return createServer((request, response) => {
        route(request, response).catch((error: unknown) => {
            if (response.headersSent) {
                response.destroy();
            } else if (error instanceof HttpError) {
                json(response, error.status, { error: { code: error.code, message: error.message } }, error.headers);
            } else {
                console.error(error);
                json(response, 500, { error: { code: 'internal', message: 'Something went wrong' } });
            }
        });
    });
}