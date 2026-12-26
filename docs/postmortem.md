# Postmortem: double refunds on 18 December 2026

**12 of 60 orders were refunded twice, and BDT 16,510 was paid out by mistake. Yes, it can happen again, until the change below is live.**

This covers the log from 02:00 to 02:27 (counted by `docs/evidence/`). Finance found the problem; the log shows no alert. A **worker** handles customer messages and requests refunds; two were running. The **queue** gives each message to a worker. The **provider** is the payment company.

## What happened

**Seven orders, BDT 8,860: no answer was treated as "not paid".** The worker stopped waiting after 5 seconds and sent the refund again. But the provider answers slow requests after about 8 seconds, and completes them. So it paid both: ORD-3004, 3013, 3022, 3031, 3040, 3049, 3058.

**Five orders, BDT 7,650: two workers handled the same message.** The AI model took 41 seconds instead of the usual 1 to 2.5. After 30 seconds, the queue gave the message to a second worker, which paid. Then the first one got its answer and paid too: ORD-3007, 3020, 3033, 3046, 3059.

## Root causes

1. **Nothing recorded that a refund had started, and the log shows no idempotency key.** This is behind all 12 orders.
2. **Time limits that do not fit:** 5 seconds for a provider that can need 8, and 30 in the queue for a model call that had no limit.
3. **Nobody checked right before paying** that the message was still the worker's and the order unpaid.
4. **There was no alert and no daily comparison** with the provider's list.

## Immediate fix

1. Pause automatic refunds, not only the retry.
2. Compare the provider's full list for that night with our orders.
3. Give finance the confirmed cases. They decide what to recover.

## The change that stops it

**1. When a worker picks up a message: one refund record per brand and order,** saved before any payment call. The database allows no second one. Each pickup also gets a new claim number, so a worker that was too slow can save nothing. This stops the five two-worker cases.

**2. When the worker calls the provider: one idempotency key per refund,** made from the brand and order ID. A retry sends the same key, and the provider returns the first refund instead of paying again. This stops the seven timeout cases.

On the provider's test version we sent two calls at once for 40 orders: with a key none was paid twice, without one all 40 were. The provider must confirm this for the real service, and for how long a key counts.

**Also:** wait 20 seconds for a payment answer (the test version can take 12), stop the model after 12, and compare with the provider every day.

The new support agent does all of this. Stopped by force 100 times in tests, it paid no order twice.

## What we do not know yet

- **The seven timeout cases are inferred** from the provider's statement. The log shows both payments of the other five.
- **How many customers and which brands:** the log names only orders. **The night after 02:27.**
- **Why the worker that paid first never marked the message as done,** in all five.
