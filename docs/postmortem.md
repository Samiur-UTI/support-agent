# Postmortem: double refunds on 18 December 2026

**12 of 60 orders were refunded twice, and BDT 16,510 was paid out by mistake. Yes, it can happen again, until the change below is live.**

This covers the log from 02:00 to 02:27 (counted by `docs/evidence/`). Finance found the problem; the log shows no alert. The **worker** is the program that handles customer messages and requests refunds; two copies were running. The **queue** hands each message to a worker. The **provider** is the payment company that sends the money.

## What happened

**Seven orders, BDT 8,860: no answer was treated as "not paid".** The worker stopped waiting after 5 seconds and sent the refund again 1 second later. But the provider answers slow requests after about 8 seconds, and completes them. So it paid both: ORD-3004 (820), ORD-3013 (1,600), ORD-3022 (1,450), ORD-3031 (1,900), ORD-3040 (820), ORD-3049 (820), ORD-3058 (1,450)

**Five orders, BDT 7,650: two workers handled the same message.** The AI model took 41 seconds instead of the usual 1 to 2.5. After 30 seconds without a result, the queue gives a message to another worker. The second worker paid. Seven seconds later the first one had its answer and paid too: ORD-3007 (1,900), ORD-3020 (1,600), ORD-3033 (1,900), ORD-3046 (1,600), ORD-3059 (650)

## Root causes

1. **Nothing recorded that a refund had started, and the log shows no idempotency key.** This is behind all 12 orders.
2. **The worker waits 5 seconds, but the provider can need 8,** and a timeout was read as a failure.
3. **The queue waits 30 seconds, but the model took 41,** and the model call had no time limit.
4. **Nobody checked right before paying** that the message was still the worker's and the order unpaid.
5. **There was no alert and no daily comparison** with the provider's list.

## Immediate fix

1. Pause automatic refunds, not only the retry.
2. Get the provider's full list for that night and compare it with our orders.
3. Give finance the confirmed cases. They decide what to recover.

## The change that stops it

**1. When a worker picks up a message: one refund record per brand and order.** The database allows only one, and it is saved before any payment call. Each pickup also gets a new claim number, so a worker that was too slow can save nothing. This stops the five two-worker cases.

**2. When the worker calls the provider: one idempotency key per refund.** It is made from the brand and order ID, so a retry sends the same key, and the provider returns the first refund instead of paying again. This stops the seven timeout cases.

On the provider's test version we sent two calls at once for 40 orders: with a key none was paid twice, without a key all 40 were. The provider must confirm this for the real service: for how long, and also while the first request is still running, as here.

- **Wait 20 seconds for a payment answer, not 5.** Ten would cover this incident, but the test version can take 12.
- **Stop the model after 12 seconds,** well inside the queue's 30.
- **Compare with the provider every day.** A report lists refunds that were paid twice, are missing or have a wrong amount.

The new support agent does all of this. Stopped by force 100 times in tests, it paid no order twice.

## What we do not know yet

- **The seven timeout cases are inferred** from the provider's statement. The log shows both payments of the other five.
- **How many customers and which brands:** the log names only orders. **The night after 02:27.**
- **Why the worker that paid first never marked the message as done,** in all five.
