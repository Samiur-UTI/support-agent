# Growing to 200 brands and 1 million messages a day

**The load.** A million a day is 12 messages a second on average. We plan for ten times that at peak, about 120 a second. The peak factor
is an assumption, to be measured with the client.

```mermaid
flowchart LR
  C[Chat platforms] --> LB[Load balancer] --> W[Webhook copies<br/>check key, save, limit]
  W --> Q[(Postgres<br/>messages = queue<br/>partitioned by brand + phone)]
  Q --> M[Message workers<br/>one customer at a time]
  M -->|text only, phones masked| L[Model A] 
  M -.->|A is down| L2[Model B, then word rules]
  M --> D[Policy code<br/>decides and saves together]
  D --> Q
  Q --> R[Refund workers<br/>look up, then pay with a fixed key] --> P[Payment provider]
  Q --> O[Outbox sender] --> C
  Q --> S[Staff pages] 
  Q --> A[(Archive)]
```

**What stays the same.** The model fills in a form, our code decides, and each step is a row in Postgres that any worker can continue.
So growing means more workers, not another design. **What changes:** today one process does all of this. Webhook, message
workers and refund workers become separate services, because they grow at different speeds.

## Data isolation
- Every table has row-level security by brand and phone, and the app never connects as the owner. This stays.
- 200 brands share a few database clusters. A very large or strict brand gets its own. A small table says which brand lives where.
- The brand comes from the key or the staff account, never from the message. Keys move to a secret store and can be replaced without a release.
- The model gets no order data and no phone number, so a tricked model has nothing to leak.

## Queues and ordering
- A message is saved before anything else. The queue is split by a hash of brand and phone, so one customer is always handled in order while others run in parallel.
- Each brand has a limit, so one brand's sale does not slow the others. Today one brand can take half of the room. With 200 brands the share must be much smaller.
- Copies are harmless: event ID per brand, one refund row per order, a fixed payment key.
- Measured: about 3 KB of database per message, so about 3 GB a day. Tables are split by month, and old months move to cheap storage.

## Model choice and monthly cost
We use Gemma 4 26B on Cloudflare: 78 of 78 evaluation runs were right, the median answer takes 2.3 s, and an open model can move to another host.
Its limit is 300 calls a minute. The peak needs about 7,200, so we need **a higher limit by contract, or our own GPUs**. This is the first thing to settle.
A second provider comes behind it, and must pass the same evaluation.

| Per month, 30 million messages | USD | Basis |
| --- | --- | --- |
| Model | about 3,600 | Measured: 0.000121 per message, at list price |
| Second model calls | up to 900 | Assumption: a quarter of the messages need one |
| App, workers, databases with standby and backups, storage, monitoring | 2,000 to 4,000 | Rough estimate, no offers yet |
| **Total** | **6,500 to 8,500** | About 0.0003 per message. The limit is 0.005 |

People cost more than machines. If 5% of the messages need a person, that is 50,000 a day. So the share that goes to staff is the number to watch.

## Monitoring
| Watch, per brand | Wake someone when |
| --- | --- |
| Age of the oldest waiting message | over 2 minutes |
| Refunds that are unclear or do not match the provider's list | any after 15 minutes |
| Share read without the model | over 5% for 5 minutes |
| Share that goes to staff, and the age of their oldest task | twice the usual |
| Requests for another brand's or customer's data | a sudden rise |
| Cost per message | over USD 0.001 |

A daily report already compares our refunds with the provider's. The evaluation runs before every release. It should also run each night against the real model, because a provider can change a model silently.

## Release and rollback
- Images are released by digest, and going back took 25 s in our test. With 200 brands, a release goes to our own test brand first, then 5%, then everyone.
- A database change must also work with the version before it. So code can go back without touching data.
- A policy is data with a start date. A wrong one is replaced by a new version, without a release. A prompt is code and passes the evaluation.
- Before going back past a change in the form, the queue has to be empty.

## The two choices we are least sure about
1. **Postgres as the queue.** It saves the message, the decision and the refund together, which is why nothing gets lost or paid twice. But a million messages a day means many small updates on busy tables. We would test it at 120 a second first. If it fails, a log such as Kafka carries the messages, and Postgres keeps the money.
2. **Reply texts approved by hand.** A person approved 55 texts in three languages for three brands. That is safe, but it may not work for 200 brands. Probably shared texts with a few words per brand are enough. The other way is to let the model write replies and check them, which is riskier.
