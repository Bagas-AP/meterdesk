# meterdesk

A small metered API, and a usage page you can ask questions about. The chat on the page runs on the visitor's own AI account through [AI Connect](https://github.com/tensorpass/aiconnect), so the site holds no model key.

![The usage page: both demo buttons after a run, an answer and an approval card](docs/screenshot.png)

A script played the model in this screenshot, so the run can be repeated. The chat was also tried with live models, through OpenRouter and with Claude Sonnet 5.6 in AI Wallet. The usage data is a fictional customer's.

## Run it

You need Node.js 26 or later.

```bash
npm install --ignore-scripts
npm test
npm run typecheck
npm start
```

Open http://localhost:4700, connect AI Wallet or sign in with OpenRouter, and ask "How many units have I used this month?". On OpenRouter, a model is picked for each question and your account is billed, so a question such as "Which day used the most units, and why?" may need credit on it.

```bash
curl -i localhost:4700/v1/words -H "Authorization: Bearer demo-key" -H "Idempotency-Key: 1" -d '{"text":"hello there"}'
```

Send it twice: the second answer carries `idempotent-replayed: true` and `used` stays the same.

The page also has two buttons that try to break the bill. One sends the same request 50 times, and one sends 20 requests together with 10 units left. Each run starts a fresh copy of the API and sends it real HTTP requests, then the page shows what was charged.

## What it does

- **Charges once.** The idempotency key is part of the ledger's primary key. The replay check, the quota check and the insert share one SQLite transaction. The same key with a different body gets a 409.
- **Answers a retry at a full quota.** The key is checked before the quota, so a request that was already paid never gets a 402.
- **Holds the quota across processes.** Two processes on one database file wait for each other's lock, for up to 5 seconds. `node src/scripts/race-two.ts` runs that race.
- **Limits.** 401 for an unknown key, 429 with `Retry-After` from a token bucket, 402 past the monthly quota. None of them charges.
- **Keeps customers apart.** The chat's MCP tools take the customer from the server, never from the model's arguments.
- **Asks before it writes.** Saving an alert shows an approval card. The model is told the highest alert it may set, and the server checks the number again. AI Connect sends one idempotency key with every copy of a call, and the ledger saves one alert for it.

## What it leaves out

- The page has no login, so it always shows the sample customer.
- Alerts are saved and listed, and nothing sends them yet. The first live model promised a notification anyway, so the tool's description now says that none is sent.
- The rate limit lives in memory, so it holds for one process.
- `/v1/words` only counts words. A real model call would need to reserve units first and settle after the answer.

## Files

- `src/ledger.ts`: the SQLite ledger and the alerts
- `src/rateLimit.ts`: the token bucket
- `src/app.ts`: the HTTP routes
- `src/tools.ts`: the MCP tools
- `src/demo.ts`: the two demo runs
- `src/server.ts`: sample data and startup

---

Built with Claude.