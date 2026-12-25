# Load test

Made by `npm run test:load -- --real` on 2026-12-25 10:03 UTC, on a developer's computer, in 86 s. Do not edit it by hand.

**Result: passed**

The compiled app runs in its own process with a real Postgres and the client's own payment mock, which fails, limits and stalls. The model is the real one. Every message comes from a different customer: cancels, address changes and questions.

## 50 at once, and copies

| Sent at the same moment | Requests | Answered | Holding text | Errors | Median | 95% within | Slowest | Database connections |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 50 customers at once | 50 | 50 | 0 | 0 | 3.1 s | 4.9 s | 6.8 s | 15 |
| 50 customers, every message three times | 150 | 150 | 0 | 0 | 2.8 s | 3.9 s | 4.4 s | 15 |
| All 100 messages once more, later | 100 | 100 | 0 | 0 | 0.0 s | 0.0 s | 0.0 s | 15 |

- Copies always got the same answer, and no reply named another customer's order.
- A holding text means that the answer took more than 8 s. The test checks that the real answer followed, once.

## Two approvers

Two staff members clicked Approve on the same 20 refunds at the same moment. 20 refunds have exactly one approval.

## Money

40 refunds: 40 confirmed, 0 with a person, **0 paid twice**. The test compares every refund with the provider's own list.

## Where is the limit?

These messages are questions, and the model is always a stand-in, so this shows the limit of the app and not of the model.

| Sent at the same moment | Requests | Answered | Holding text | Errors | Median | 95% within | Slowest | Database connections |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 200 customers at once | 200 | 200 | 0 | 0 | 2.1 s | 3.1 s | 7.1 s | 15 |
| 800 customers at once | 800 | 798 | 2 | 0 | 2.5 s | 3.5 s | 8.4 s | 15 |
| 2000 customers at once | 2000 | 1997 | 3 | 0 | 4.0 s | 5.1 s | 9.1 s | 15 |

## The database is stuck

For 6 s nobody could save a message, while 50 customers wrote. The app has 10 database connections for customers, and a request waits at most 5 s for a free one. Then it answers 503: "The message was not saved. Please send the same event again". So the sender knows it must repeat the message, and nothing gets lost in silence.

| Sent at the same moment | Requests | Answered | Holding text | Errors | Median | 95% within | Slowest | Database connections |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The database is stuck for 6 s | 50 | 10 | 0 | 40 | 5.0 s | 8.3 s | 8.5 s | 15 |
| The same 50 messages, sent again | 50 | 50 | 0 | 0 | 1.6 s | 2.9 s | 2.9 s | 15 |

After sending again, every message had its answer, and nothing was done or paid twice.
