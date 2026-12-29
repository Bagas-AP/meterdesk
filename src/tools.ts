import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Ledger } from './ledger.ts';

export const IDEMPOTENCY_KEY_META = 'app.tensorpass/idempotencyKey';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 31;

const toolsFor = (quota: number) => [
    {
        name: 'get_usage',
        description: 'Units used this month, the monthly quota, the alerts, and the units of each day and endpoint.',
        inputSchema: {
            type: 'object' as const,
            properties: { days: { type: 'integer', minimum: 1, maximum: MAX_DAYS, description: 'Days back. Default 14.' } },
        },
        annotations: { readOnlyHint: true },
    },
    {
        name: 'set_usage_alert',
        description: 'Save an alert at a number of units used in the month. get_usage lists it. No message is sent when usage '
            + 'reaches it, so do not say the customer will be notified. '
            + `The most is the monthly quota, ${quota}. For a higher number, say so and do not call this tool.`,
        inputSchema: {
            type: 'object' as const,
            properties: { units: { type: 'integer', minimum: 1, maximum: quota, description: 'Units at which to alert.' } },
            required: ['units'],
        },
    },
];

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const failed = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] });

export interface ToolContext {
    ledger: Ledger;
    customer: string;
    quota: number;
    now: () => number;
}

export function toolServer({ ledger, customer, quota, now }: ToolContext): Server {
    const server = new Server({ name: 'meterdesk', version: '0.1.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(quota) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const args = params.arguments ?? {};
        if (params.name === 'get_usage') {
            const days = args.days ?? 14;
            if (!Number.isInteger(days) || Number(days) < 1 || Number(days) > MAX_DAYS) {
                return failed(`days must be a whole number from 1 to ${MAX_DAYS}`);
            }
            return text({
                used: ledger.used(customer, now()), quota, alerts: ledger.alerts(customer),
                byDay: ledger.byDay(customer, now() - Number(days) * DAY_MS),
            });
        }
        if (params.name === 'set_usage_alert') {
            const units = Number(args.units);
            if (!Number.isSafeInteger(units) || units < 1 || units > quota) {
                return failed(`units must be a whole number from 1 to the quota, ${quota}`);
            }
            const key = String(params._meta?.[IDEMPOTENCY_KEY_META] ?? randomUUID());
            return text(ledger.setAlert(customer, key, units));
        }
        return failed(`Unknown tool ${params.name}`);
    });
    return server;
}