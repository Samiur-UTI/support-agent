# Team plan: two junior engineers, two weeks

**Goal:** take the first version from a demo to something one shop can use with real customers. It must stay as safe as it is now.

## Before we split the work
On day 1 I present the architecture and how it handles the real business cases: a damaged saree, a cancel that arrives late, a refund above BDT 2,000. Then we brainstorm, and their ideas can change the plan. Work is only handed out when both can explain the whole path of a message, and why no order may be refunded twice.

## Who does what
| Who | Module | Result |
| --- | --- | --- |
| **Engineer A: conversations** | `src/webhook`, `src/reader`, `src/replies` | One real chat channel, in and out. Photos reach the staff. More real messages in the evaluation |
| **Engineer B: orders and staff** | `src/orders`, `src/policy`, `src/decide`, `src/staff` | Fresh orders from the shop's system, with delivery dates. Staff page improved after the client demo |
| **Me: refunds** | `src/refunds`, `src/payments` | The real payment provider, with the same protection against paying twice |

The modules meet at the form that the reader fills in and the decision code uses. We agree on it on day 2, and it changes only when all three of us agree.

**Why I keep refunds:** a mistake there costs real money and is hard to see in a review. If I have to hand it over, I first hold a knowledge transfer session with the incident and the crash test, and then check the work at fixed points.

## Schedule
| Days | Work |
| --- | --- |
| 1 to 2 | Presentation, brainstorm, split, the form, and the test cases each module must pass |
| 3 to 7 | Build in small pull requests. A short check every day, and a longer feedback talk on day 5 |
| **8 to 10** | **Spare time for joining the modules.** No new features. We test the joined system against the business cases, fix it, and show it |

## How I check their work
1. **Tests first.** Do they cover the business case, and also copies, wrong order and failures? I break a rule on purpose, and a test must fail.
2. **Then the core files of the module,** line by line. The author explains them to me.
3. **Then the joined system.** The evaluation, crash test and load test must pass before a release.

## What we will not build in these two weeks
- Refunds for part of an order, or one message that cancels several orders: people do these.
- A model that judges damage photos or writes its own replies, and voice messages.
- Separate services or a new queue for 200 brands. Three shops don't need them.
