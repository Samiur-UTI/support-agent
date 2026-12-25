# Review of `pr/refund.py`

**Decision: changes requested.** Everything below marked "tested" can be repeated with `docs/evidence/run_refund_pr.py`, which runs the code against the client's payment mock.

## Summary comment

Thanks for picking this up. Refunds are the riskiest thing we do, so I ran the code before reading it line by line.

**I can't approve it yet.** In my test it refunded nobody, but it marked the order as refunded and returned "ok". A local run looks like a success, because the code never checks the result. So this was easy to miss.

**Please don't fix only the field names (comment 2).** Right now that mistake stops every payment. When I corrected only that, a single call paid the customer three times. The client had double refunds on 18 December for the same reason.

You put the 2,000 limit in one named place and you thought about retries, and both are worth keeping. Most fixes come from one change: save a refund record first, then pay, then trust only a clear answer. Do you have 45 minutes today to pair on it?

## Blockers

**1. Lines 12 to 24: we never check that it worked.**
After three failed attempts we still set `refunded` and return "ok". Tested: the provider answered 400 three times, and the customer would have been told they were paid. Please change the state only after a confirmed refund, and return a clear "pending" or "failed" otherwise.

**2. Line 15: the provider doesn't know these field names.**
It needs `tenant`, `order_id` and `amount_bdt`. We send `order` and `amount`, so every call gets a 400. Fix this together with comment 3, not before it.

**3. Lines 12 to 16: a retry can pay again.**
If the provider pays and the answer gets lost, the loop pays again. Tested with comment 2 fixed: two lost answers, three payments. Please send the same `Idempotency-Key` on every attempt, for example `refund:{tenant}:{order_id}`. After an unclear answer, ask `GET /refunds` too.

**4. Lines 14 to 22: nothing is saved before we pay.**
If the service stops after the call, we have no trace of the refund, and a rerun pays again. Please save a "sending" record first.

**5. Lines 8 to 11: we read the order but never use it.**
Tested with comment 2 fixed: an order that doesn't exist was paid, and the same order was paid twice in a row. Please stop if there is no such order, check its state, and take the amount from the order.

**6. Lines 8 and 21: the brand is missing from both queries.**
Order IDs repeat across brands. Tested: refunding Aurora's ORD-1001 marked all three brands' ORD-1001 as refunded. Both queries need `tenant` as well.

**7. Lines 8 and 21: the SQL is built from text.**
Tested: the order ID `x' OR '1'='1` marked all 185 orders as refunded. Please pass values as parameters: `execute("... WHERE order_id = ?", (order_id,))`.

**8. Lines 3 and 23: the key is in the code, and we print it on every refund.**
This one looks like a placeholder. Please move it to an environment variable and take it out of the log line. If a real key was ever here, tell me today and we'll replace it. Deleting the line is not enough, because it stays in the Git history.

## High

**9. Lines 7 and 10: the caller decides the amount and the approval.**
Anyone who can call this can pass `approved=True`. Splitting 6,000 into three calls of 2,000 also works (tested). Approval should be a saved decision with a person's name, not a parameter.

**10. Line 10: `approved == False` lets other values through.**
Tested: `approved="no"` and `approved=None` both skipped the check for 50,000. `if not approved` would still accept "no", so comment 9 is the real fix.

**11. Line 9: amounts can be negative or "nan".**
Tested: both pass our limit, and the provider accepted -500 once the field names were right. Amounts here are whole taka. Please use an integer above zero that is not more than the order's total.

**12. Line 14: no timeout.**
If the provider hangs, this worker waits forever. Please set one that is longer than the provider's slow answers (12 seconds in the mock), and read a timeout as "unknown", not as "failed".

**13. Line 5: all threads share one connection, and nothing stops two calls at once.**
Tested: two calls for one order at the same moment, two payments. A unique refund record per brand and order lets the database refuse the second one.

## Medium and low

**14. Lines 19 and 20: `except: pass` hides every error,** including our own bugs. Please catch only the errors we expect, and log them. After a 429, wait before the next attempt.

**15. Line 21: we overwrite the order's status,** so we lose the fact that it was delivered. The refund's state belongs in its own table.

**16. Line 23: please replace `print` with an audit record:** who or what decided, the order, the amount and the time. Today it says "refunded" even when nothing was.

**17. Tests.** Four would have caught most of this: the provider refuses, the answer gets lost, the same refund comes twice, and two brands have the same order ID. I'm happy to write the first one with you.

## Suggested order of work

Comments 1 to 5 are one change, so start there and release them together. Then 6 to 8, which are small, and then 9 to 13. Nothing goes live before 1 to 13 are done. Send me the first part early, even if it's rough.
