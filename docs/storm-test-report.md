# Storm test: many customers at once, and services that fail

Run on 26 December 2026 on a developer's computer, not on Railway. The model and the payment provider are stand-ins in a
process of their own, so the test can switch them off. Repeat it with `npm run test:storm -- --count 10000`.

## 10,000 customers at the same moment
Per 10,000: 1,000 want only some items of an order back, 500 of those as a cancel. 1,000 have three orders and want one or two refunded.
1,000 want a full refund. 500 first ask for a part, then their older "cancel everything" arrives. The rest cancel, ask questions,
repeat a request, send a message twice or name someone else's order.

| | Before | After |
| --- | --- | --- |
| Failed requests (503 or no answer) | 13,243 | 0 |
| Everyone has a reply or a holding text | 48.5 s | 11.5 s |
| Everyone has the final answer | 65.9 s | 156.8 s |
| Wrong results | 570 | 0 |
| Read without the model, so more work for people | 4,357 | 0 |
| Paid twice | 0 | 0 |
| Most memory (the Railway trial has 1 GB) | 978 MB | 430 MB |

"After" is slower on purpose: it never sends the model more than its limit. The 500 late cancels were added after the first run, so the
mix is not exactly the same. The test compares every order, refund, payment and staff task with what the customer asked, checks the
reply of three kinds, and checks that everyone with a holding text has exactly one answer waiting in the outbox.

**The real limit is the model, not the app.** The run used 6,000 calls a minute. Cloudflare allows 300, so 10,000 messages would take
about 45 minutes. The free plan covers about 800 messages a day, so such a day also needs a paid plan. A run of
450 customers at 300 a minute was right for everyone and took 124 s.

## Services that fail
Each case ran with 1,000 customers at once, and all but the two-copy one also with 40 (normal traffic). Paid twice: 0. Lost messages: 0. Wrong results: 0.

| What fails | What happens | 1,000 at once: all finished after |
| --- | --- | --- |
| Model, errors for 15 s | Messages in the queue wait for it, up to 10 minutes. The others are read by our word rules, and every change goes to a person | 48 s |
| Model, silent for 15 s | The same. The customer gets a holding text after 8 s | 62 s |
| Payments, errors for 30 s | Refunds wait and try again, up to a minute apart. Nobody is told "refunded" | 67 s |
| Payments, silent for 30 s | The same. The app asks the provider before it pays again | 58 s |
| Payments, errors for 200 s (40 customers) | All 9 automatic refunds were paid once, after the provider came back | 203 s |
| Database killed for 8 s (run again on 26 December, late evening) | 503, "not saved, please send again". Nothing is half saved, and the app keeps running | 38 s |
| App killed, one copy | No answer for some seconds. The platform must send again. Saved messages continue | 47 s |
| App killed, one of two copies | The other copy goes on | 37 s |

**The database row was luck at first.** The first run passed, but a connection that broke between two queries could stop the whole app.
Now that one request fails and the app goes on. `test/db.connection.test.ts` breaks a connection exactly there: it fails without the fix.

**The price of a short model outage:** with 40 customers, every change during the outage became a task for staff. Safe, but manual work.

**On Railway, 26 December:** the live app was restarted with about 16 refunds open. It was away for about 8.5 s, and all 20 refunds of the
test were confirmed exactly once. This was one copy and 20 customers, not a load test.

## How strong each protection is
| Protection | Strength | Its limit |
| --- | --- | --- |
| No double refund: one row per order, a fixed key, a lookup before every payment | Strong. Also killed at five points in `kill-test-report.md`, against the client's own mock | If the provider forgets its records, unclear refunds go to a person |
| No lost message: saved before anything else | Strong for a crash | The platform must send again after a 503 or no answer. Losing the database disk loses everything |
| Order of messages: the newest wish wins | Strong for saved messages | A cancel that is finished before "only 1 of 3" arrives is not undone. Staff get a task |
| Only a part of an order goes to a person | Good, not perfect. 10 of 10 partial messages in the labelled set are right, but the prompt was improved on the same set | It depends on reading. An unusual wording can be missed, and then the whole order is cancelled |
| Model away: rules mode | Strong for safety | Weak for service: 8 of 32 cases are fully right without a model |

## Rate limiter: needed, and built
- **Per customer:** 20 different messages a minute for each phone, then 429. Repeats of a saved message are always answered.
- **Per brand:** one shop gets at most half of the direct places, and the queue takes turns between shops.
- **For the model:** 240 messages a minute, 200 at once, and 60 second tries.
- While a queue waits, new messages get a third of the room, so they can't push it back forever.

The counters are in memory. A restart forgets them, and two copies each count a phone for themselves.

## Load balancer: not needed for speed
One copy handled everything. Two copies help with one thing: the app keeps answering when one stops. Railway spreads requests over
copies itself, so no extra service is needed. Set `APP_COPIES` to the same number, because the copies share the model's limit.

## Single points of failure
| Part | Now | Next step |
| --- | --- | --- |
| App | One copy on Railway. A crash means some seconds without answers | Two copies. Tested here, not on Railway |
| Database | One. **Still a single point of failure** | A paid plan with backups and a standby |
| Model | One, with our word rules behind it | A second provider |
| Payments | One, chosen by the client | Refunds wait. Nothing to add |

## Not tested or not solved
- Load on Railway itself, and outages longer than 200 s.
- Late answers wait in the outbox. Nothing sends them, because the assignment has no chat platform to send to. Sending the same event again returns the answer.
- The payment stand-in is late by 1 s. The client's mock is late by 12 s, so real refunds are slower than here.
- The model stand-in only understands the sentences of this test. How well the real model reads is in `evaluation-report.md`.
- Going back to the release before this one while messages wait: that version does not know "only a part". Let the queue finish first.
