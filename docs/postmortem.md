# Postmortem: double refunds on 18 December 2026

**12 of 60 orders were refunded twice, and BDT 16,510 was paid out by mistake. Yes, it can happen again, until the change below is live.**

This covers the log from 02:00 to 02:27. Finance found the problem the same day. The log shows no alert.

## What happened

**Seven orders, BDT 8,860: no answer was treated as "not paid".** The worker stopped waiting after 5 seconds and sent the refund again 1 second later. But the provider answers slow requests after about 8 seconds, and completes them. So it paid both.

ORD-3004 (820), ORD-3013 (1,600), ORD-3022 (1,450), ORD-3031 (1,900), ORD-3040 (820), ORD-3049 (820), ORD-3058 (1,450)

**Five orders, BDT 7,650: two workers handled the same message.** The AI model took 41 seconds instead of the usual 1 to 2.5. After 30 seconds without a result, the queue gives a message to another worker. The second worker paid. Seven seconds later the first one had its answer and paid too.

ORD-3007 (1,900), ORD-3020 (1,600), ORD-3033 (1,900), ORD-3046 (1,600), ORD-3059 (650)

## Root causes

1. **Nothing recorded that a refund had started, and the provider got no idempotency key.** Neither the second worker nor the provider could know it was the same refund. All 12 orders share this cause.
2. **The worker waits 5 seconds, but the provider can need 8,** and a timeout was read as a failure.
3. **The queue waits 30 seconds, but the model took 41,** and the model call had no time limit.
4. **Nobody checked right before paying** whether the worker still owned the message and the order was still unpaid.
5. **There was no alert and no daily comparison** with the provider's list, so people found it and not the system.

## Immediate fix

1. Pause automatic refunds. Turning off only the retry would still leave the five two-worker cases possible.
2. Get the provider's full list for that night and compare it with our orders.
3. Give finance the confirmed cases. They decide what to recover. The customers did nothing wrong, so the first message to them should say that.

## The change that stops it

**One refund record per brand and order, saved before the first call, with one key that never changes.** A second worker finds the record and cannot start another refund. A repeated call carries the same key, so the provider returns the first refund and does not pay again.

Asking the provider "did you pay?" before a retry is not enough by itself. Here the retry came after 6 seconds and the slow payment finished after about 8, so the list could still have been empty.

Around it: a wait longer than the provider's slowest answer, a time limit on the model, and a daily comparison that raises an alert. The new support agent has the record, the key and both time limits. In our tests we stopped it by force 100 times, before, during and after payments, and no order was paid twice. The daily comparison is not built yet.

## What we do not know yet

- **The seven timeout cases are inferred** from the log and the provider's own statement. The five others are visible in the log. Check all 12 against the provider's records.
- **The rest of the night.** The log ends at 02:27.
- **Which brand each order belongs to.** The log does not say, order IDs repeat across brands, and these IDs are not in the order export.

Every number can be repeated with `docs/evidence/count_double_refunds.py`.
