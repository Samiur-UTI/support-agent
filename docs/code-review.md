# Review of `pr/refund.py`

**Decision: changes requested.** Everything below marked "tested" can be repeated with `docs/evidence/run_refund_pr.py`, which runs the code against the client's payment mock.

## Summary comment

Thanks for picking this up. Refunds are the riskiest thing we do, so I ran the code before reading it line by line.

**I can't approve it yet.** In my test it refunded nobody, but it marked the order as refunded and returned "ok". A local run looks like a success, because the code never checks the result. So this was easy to miss.

**Please don't fix only the field names (comment 2).** Right now that mistake stops every payment. When I corrected only that and two answers got lost, a single call paid the customer three times. Seven of the client's twelve double refunds on 18 December happened this way.

You put the 2,000 limit in one named place and you thought about retries, and both are worth keeping. Most fixes come from one change: save a refund record first, then pay, then trust only a clear answer. Do you have 45 minutes today to pair on it?

## Blockers

**1. Lines 12 to 24: we never check that it worked.**
After three failed attempts we still set `refunded` and return "ok". Tested: the provider answered 400 three times, and the customer would have been told they were paid. Please change the state only after a confirmed refund, and return a clear "pending" or "failed" otherwise.

**2. Line 15: the provider doesn't know these field names.**
It needs `tenant`, `order_id` and `amount_bdt`. We send `order` and `amount`, so every call gets a 400. Fix this together with comment 3, not before it.

**3. Lines 12 to 16: a retry can pay again.**
The loop does stop after a 200, which is right. But it treats every other result as "not paid". If the provider pays and the answer gets lost, the loop pays again. Tested with comment 2 fixed: two lost answers, three payments. Please send the same `Idempotency-Key` on every attempt, for example `refund:{tenant}:{order_id}`. After an unclear answer, ask `GET /refunds` too. A 400 will never succeed, so don't retry it.

**4. Lines 14 to 22: nothing is saved before we pay.**
If the service stops after the call, or the database fails on line 21, we have no trace of the refund, and a rerun pays again. Please save a "sending" record first, and keep the provider's `refund_id` with it afterwards.

**5. Lines 8 to 11: we read the order but never use it.**
Tested with comment 2 fixed: an order that doesn't exist was paid, and the same order was paid twice in a row. Please stop if there is no such order, take the amount from the order, and check its state and payment method: an unpaid cash-on-delivery order has nothing to refund.

**6. Lines 8 and 21: the brand is missing from both queries.**
Order IDs repeat across brands. Tested: refunding Aurora's ORD-1001 marked all three brands' ORD-1001 as refunded. Both queries need `tenant` as well. `fetchone()` also hides this: three rows match ORD-1001 (8,700, 4,800 and 820), and we get one of them without a warning. The export even has Aurora's ORD-1010 twice, so the table needs a unique rule on `tenant` and `order_id`.

**7. Lines 8 and 21: the SQL is built from text.**
Tested: the order ID `x' OR '1'='1` marked all 185 orders as refunded. Please pass values as parameters: `execute("... WHERE order_id = ?", (order_id,))`.

**8. Lines 3 and 23: the key is in the code, and we print it on every refund.**
This one looks like a placeholder. Please read it from an environment variable that is set when the service starts (a local `.env` that Git ignores, the host's secret settings in production), and take it out of the log line. If a real key was ever here, tell me today and we'll replace it. Deleting the line is not enough, because it stays in the Git history.

**9. Lines 7 and 10: the caller decides the amount and the approval.**
Anyone who can call this can pass `approved=True`. Splitting 6,000 into three calls of 2,000 also works (tested). Approval should be a saved decision with a person's name, not a parameter. Today "needs_approval" also saves nothing, so nobody can find the request and approve it.

**10. Line 5: all threads share one connection, and nothing stops two calls at once.**
Tested: two calls for one order at the same moment, two payments. `check_same_thread=False` doesn't make sharing safe, it only turns off SQLite's warning. This is already one shared connection, so a singleton would change nothing. The threads also share one transaction. Tested: one thread's `commit()` saved another's half-finished change. Please use one connection per request or a pool, and a unique refund record per brand and order, so the database refuses the second refund.

## High

**11. Line 10: `approved == False` lets other values through.**
Tested: `approved="no"` and `approved=None` both skipped the check for 50,000. `if not approved` would still accept "no", so comment 9 is the real fix.

**12. Line 9: amounts can be negative or "nan".**
Tested: both pass our limit, and the provider accepted -500 once the field names were right. Amounts here are whole taka. Once the amount comes from the order (comment 5), please still check that it is a whole number above zero, because the export has an order with a negative total.

**13. Line 14: no timeout.**
If the provider hangs, this worker waits forever. Please set one that is longer than the provider's slow answers (12 seconds in the mock), and read a timeout as "unknown", not as "failed".

## Medium and low

**14. Lines 19 and 20: `except: pass` hides every error,** including our own bugs. Please catch only the errors we expect, and log them. After a 429, wait before the next attempt.

**15. Line 21: we overwrite the order's status,** so we lose the fact that it was delivered. The refund's state belongs in its own table.

**16. Line 23: please replace `print` with an audit record:** who or what decided, the order, the amount and the time. Today it says "refunded" even when nothing was.

**17. Line 7: no type annotations.** Please write `tenant: str, order_id: str, amount: int` and the return type. They help readers and tools like mypy, but Python doesn't check them while running, so `approved="no"` would still get through. Input from outside needs a real check too.

**18. Tests.** Four would have caught most of this: the provider refuses, the answer gets lost, the same refund comes twice, and two brands have the same order ID. I'm happy to write the first one with you.

## Suggested order of work

Comments 1 to 6 are one change, so start there. Comment 6 belongs in it, because without the brand, "take the amount from the order" can read another brand's order. Then 7 to 10, and then 11 to 13. Nothing goes live before 1 to 13 are done. Send me the first part early, even if it's rough.
