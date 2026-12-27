# Support agent for three shops

Answers order messages for Aurora, ByteKart and GreenLeaf in Bangla, Banglish and English. It looks up orders, cancels, changes
addresses, opens refund requests and hands over to a person. Refunds above BDT 2,000 always wait for a person.

**The main idea:** the model only reads a message and fills in a small form. It never sees order data or phone numbers and cannot act.
Our own code checks the form, applies the shop's policy and decides. So a tricked or wrong model can only fill in a wrong form.

Live: https://app-production-197f7c8e.up.railway.app (`/health`, `/staff`). The keys and staff logins are in the submission email.

## Run it (under 10 minutes)
You need Git, Docker with Compose, and port 3000 free. No key and no Node.js. In a Bash shell (on Windows: Git Bash):

```bash
git clone https://github.com/Samiur-UTI/support-agent.git
cd support-agent
docker compose up -d --build --wait app
curl http://localhost:3000/health
```

Send a message:

```bash
curl -X POST http://localhost:3000/webhook \
  -H 'Content-Type: application/json' -H 'X-Brand-Key: local-aurora-key' \
  -d '{"event_id":"try-1","tenant":"aurora","from":"+8801711000001","seq":0,"sent_at":"2026-12-21T09:59:00+06:00","text":"ORD-2001 er status ki?"}'
```

Send it again: the stored answer comes back, and nothing happens twice. The other sample lines are in `test/fixtures/events.jsonl`.
The other keys are `local-bytekart-key` and `local-greenleaf-key`.

**Staff page:** http://localhost:3000/staff, user `nadia`, password `local-only-aurora-1`. All local logins are in `compose.yaml`.
"New test customer" makes a customer with fresh orders, to try a cancel or a return.

**With the real model:** copy `.env.example` to `.env`, fill in `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, and run the
`docker compose up` line again. Without them the app runs in **rules mode**: it answers order status and common policy questions,
and gives everything else to a person.

Stop with `docker compose down`. Add `-v` to delete the data too.

## Answers of the webhook
| Status | Meaning |
| --- | --- |
| 200 | Final answer: `reply`, `actions`, `policy_version`, `policy_start_date` |
| 202 | Saved, the reply is a holding text. Send the same event again later for the final answer |
| 401, 403 | The brand key is missing or wrong, or belongs to another brand |
| 409 | This `event_id` was used for another message |
| 422 | A field is missing or wrong |
| 429 | More than 20 different messages from one phone at one shop in a minute. We expect a real customer to send 10 at most, so this only stops a broken or hostile sender. The message was not saved: send it again later |
| 503 | Not saved. Send the same event again |

## See it survive a crash
```bash
node scripts/demo-kill.mjs
```
It needs Node.js 24. It kills the app after the provider has paid but before the app knows it. After the restart the app asks the
provider, finds the payment and does not pay again.

## Tests
These need Node.js 24 and port 5455 free. They use a database server of their own:

```bash
docker compose up -d --wait test-db
npm ci
npm test
```

Run them one after another, not at the same time.

| Command | What |
| --- | --- |
| `npm test` | Unit and database tests |
| `npm run redteam` | A model writes about 45 new attacks, and the whole app has to stop them. Needs the Cloudflare keys, so CI does not run it |
| `npm run eval` | 32 cases against the whole app, with recorded answers of the real model. CI runs it before every release |
| `npm run test:kill -- --quick` | Kills the app at five points of a refund. Needs Python 3 |
| `npm run test:load` | 50 customers at once, copies, two approvers. Needs Python 3 |
| `npm run test:storm -- --count 1000 --break pay-silent` | Many customers at once while a service fails |

## Where things are
| Path | What |
| --- | --- |
| `src/webhook` | Receives, saves and queues messages |
| `src/reader` | The model, the check of its form, and the word rules |
| `src/decide`, `src/policy` | The decision, and the policies with their start dates |
| `src/refunds`, `src/payments` | Refund states, the worker, and the provider |
| `src/staff` | Staff pages, logins and history |
| `migrations` | Tables and row-level security |
| `mock` | The client's payment provider, unchanged |
| `.railway`, `.github` | Infrastructure as code, and the release pipeline |

## Documents
- [Orders: fixed, rejected, undecided](docs/orders-report.md)
- [Evaluation](docs/evaluation-report.md), [red-team run](docs/red-team-report.md), [load test](docs/load-test-report.md), [storm test](docs/storm-test-report.md), [kill test](docs/kill-test-report.md)
- [Architecture](docs/architecture.md), [team plan](docs/team-plan.md), [client message](docs/client-message.md)
- [Postmortem](docs/postmortem.md), [code review](docs/code-review.md)
- [Releasing and rolling back](docs/release.md), [AI tools and their mistakes](docs/ai-usage.md)

## Left out because time was limited
With more time I would have built these. Until then the app stays on the safe side.

| What | Today | With more time |
| --- | --- | --- |
| Several orders in one message: cancel, take items off, or refund | Nothing changes, and the customer is asked for one message per order | One decision per order, saved all together or not at all. I built a first version for damaged orders and left it out: it skipped a third order that the customer named only in words, and there was no time to repair and test it again |
| Only some items of an order | A person does it | The price of one piece (the file has only the total), then a smaller refund that a person approves |
| Damage photos | The app asks for a photo, but can't receive one. Staff look at it and confirm that | Upload, and a short note from the model for staff. It must not approve: in [our test](docs/evaluation-report.md) it saw only 4 of 8 small damages |
| A yes-or-no question when in doubt | A person, or "which order?" | One open question per customer, with every check repeated after the "yes" |
| A second copy of the app on Railway | One copy. Two were tested on my computer | Two copies, so that a crash is not noticed |

## Good to know
- Late answers and refund confirmations wait in an outbox. Nothing sends them, because there is no chat platform to send to. Staff see them on their page.
- Removing a login from `STAFF_ACCOUNTS` does not disable that account. Five wrong passwords lock an account for 15 minutes.
- Whoever holds a shop's key can write as any phone number. The chat platform must verify the sender.
- The payment mock keeps its records in memory. If it restarts, unclear refunds go to a person.
