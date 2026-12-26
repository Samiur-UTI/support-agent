# Kill test report

Written by `npm run test:kill` after a full run. Do not edit it by hand.

- **Result:** passed, no violations
- **Date:** 2026-12-26 11:47 UTC, 3 min 46 s
- **Commit:** 61bce5e, with uncommitted changes
- **Computer:** Node v24.13.1 on win32, PostgreSQL 16

## What was killed

The app process was killed 100 times in the middle of its work, and started again each time.
The client's payment mock ran unchanged, with its random 429, 500 and 12-second stalls, and was never restarted.
The leases and waiting times were the real ones.

| Point | When the app died |
| --- | --- |
| A | Before the refund row is saved: the decision is written, the transaction is not committed |
| B | After "sending" is saved, before the provider is called |
| C | During the 12 s stall: the provider has paid, the answer is not back |
| D | After the provider said yes, before "confirmed" is saved |
| E | Inside the confirm transaction: the state is changed, nothing is committed, the customer is not told |

## Results

| Point | Kills | Proven | Orders | Confirmed | Found by lookup | With a person | Refunded twice | Violations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 20 | 20 | 20 | 20 | 5 | 0 | 0 | 0 |
| B | 20 | 20 | 20 | 20 | 0 | 0 | 0 | 0 |
| C | 20 | 20 | 155 | 155 | 39 | 0 | 0 | 0 |
| D | 20 | 20 | 32 | 32 | 31 | 0 | 0 | 0 |
| E | 20 | 20 | 29 | 29 | 25 | 0 | 0 | 0 |
| **All** | 100 | 100 | 256 | 256 | 100 | 0 | 0 | 0 |

- **Proven:** the process ended with SIGKILL, and right after that the database and the provider both showed the state that belongs to this point.
- **Found by lookup:** the answer was lost, and the app found the refund in the provider's list after the restart. It did not pay again.
- The app sends up to four refunds at once, so one kill can interrupt others too, at any step. They are checked in the same way.

## What was checked at the end

The test asks the database and the provider directly, not the app.

- No order has more than one refund at the provider. This includes the BDT 1 markers.
- Every refund is `confirmed`, with exactly one refund of the right amount at the provider, or `needs_review` with a note for a person.
- Every message is done and has a reply.
- Every confirmed refund has exactly one "refund confirmed" message for the customer.
- Every message and every finished refund has its audit row.
- Nothing is left in `ready`, `sending` or `unknown`.

## Limits

- The messages are simple ("cancel this order") and a small test function decides. The real message rules are not part of this test.
- To hit an exact point, the test freezes the app there and then kills it. The code in `src/` has no test hooks: the test wraps its methods from outside.
- One copy of the app runs at a time. Two copies are not tested here.
- Only the app is killed. PostgreSQL and the provider keep running. A provider that restarts and forgets is tested in `test/refund.worker.test.ts`.
- The app runs as a plain Node process, not in its container. `npm run demo-kill` kills the real container.
- Many kills without a mistake make a mistake unlikely. They do not prove that it is impossible.
