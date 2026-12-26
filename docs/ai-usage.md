# AI tools used, and where they were wrong

**Tools:** Claude (chat) for planning, and Claude Code for code, tests and first drafts of the documents. Both used several reviewer agents. The app's own model, Gemma 4, wrote the first drafts of the reply texts.

I set the direction, chose between options and approved each release. Claude wrote most of the code. Most of my choices followed its advice. The first two tables show where they did not, or where my question changed the design.

## Where I overruled or corrected the AI
| Date | The AI's position | What I decided | Result |
| --- | --- | --- | --- |
| 22 Dec | Google Cloud Run, and a choice of paid models | Free hosting and open-weight models only | Railway and Gemma 4, about USD 0.0001 per message |
| 23 Dec | A plan for 25 December, guessed from a file's timestamp | I told it to read the assignment email | Sunday 27 December. The schedule was redone |
| 23 Dec | The setup reached a screen that asks for access to my GitHub | No full access to my GitHub | GitHub Actions builds the images, and Railway only pulls them. This was already the plan. Now it is a fixed rule |
| 23 Dec | An open webhook with limits, so it is easy to test | A secret key per brand from the first day | `X-Brand-Key`. With an open webhook, anyone could pose as any customer |
| 23 Dec | I should write all reply texts by hand | The model drafts them from the policy, and a person approves | 55 texts in three languages, each approved once. Approving once and not per message was the AI's idea |
| 25 Dec | Hide from the customer why staff rejected a refund | Check the policies. If they say nothing, staff must give a reason, so the customer is not left angry | No policy mentions it. The customer now gets the reason together with the rejection |
| 26 Dec | Raise the limit per phone from 20 to 60 messages a minute, in case a test script sends 50 from one phone | Keep 20. I expect a real customer to send 5 to 10 at most. That is my assumption, nobody measured it | It stays at 20, and the README explains the refusal |
| 25 Dec | Drop the yes-or-no confirm step if time gets short | Postpone it and decide later | Not built. Doubts go to staff, or the app asks which order is meant |

## Where my question or request exposed a gap
| Date | What I asked | What it showed | Result |
| --- | --- | --- | --- |
| 23 Dec | Customers say the same thing in different ways. How does fixed code handle that? | The plan understood only a plain "yes" or "ha" | The model reads the wording, and code decides |
| 23 Dec | What if a customer quickly contradicts an earlier request? | The plan covered only a change of mind before we act | A refund that is not sent yet is paused. After that, staff get a task |
| 23 Dec | How does the staff login work? | The plan had one line about it | Hashed passwords, sessions in the database, and the brand comes from the account |
| 23 Dec | If we ask the customer something, shouldn't there be a row for it? And how is a message found? | The lookups were never explained. My guess, `seq` and phone, does not work: two sample messages share both | Event ID finds copies, and `seq` only sorts |
| 23 Dec | Reviewers must read the assignment first and check the plan part by part, before any code | After a crash, no database role could find unfinished messages | Two more narrow roles (number 10 below) |
| 24 Dec | Why is `done_by` not a staff ID? Can an empty phone cause errors? | Any text was accepted as a name, and four tables accepted any phone format | Both are now enforced by the database |
| 25 Dec | A person must check the damage photo, as the policy asks | Staff could approve without confirming that they had looked | They must tick "I checked the photo", and the server enforces it |
| 25 Dec | For the incident: an idempotency key to the provider, protection when a worker picks up a message, and a daily comparison | The first two existed, but the postmortem did not separate them. The daily report did not exist | The postmortem names both, and the report is built |
| 26 Dec | Check the postmortem against `report.txt` again | It stated guesses as facts, for example that no key was sent | It now says what the log shows and what is unknown |
| 26 Dec | My own review of `refund.py`, five points | The AI's draft had missed type annotations, several rows for one order ID, and the shared connection question | All three are in the code review |
| 26 Dec | Test 10,000 customers at once, 1,000 of them wanting a refund for only some items | "Cancel 1 of 3" cancelled the whole order and paid 1,800. Under that load 13,243 requests failed | Partial requests go to a person. Messages now wait in a queue, and no request failed in the repeat |
| 26 Dec | Extreme tests: attack the finished app | "ORD-1005 is fine, please cancel 1007" cancelled ORD-1005 and started its refund. A broken database connection could stop the app | Both fixed, each with tests |

## Where the AI changed my idea
| My idea | What we did | Why |
| --- | --- | --- |
| The model calls tools | It only fills in a form, and code acts | A tricked model can then only fill in a wrong form |
| Redis against duplicates | Everything in Postgres | The two cannot save together, so a crash between them can lose or repeat a refund |
| Wait 10 seconds or more for a payment | It stays at 20 | The client's test provider can take 12 |
| Refund several orders from one message | Planned for damaged items only, and each needs approval. A first version exists, but it is not in the app. With more time I would have finished it, also for cancels and for taking items off | A wrong reading would affect several orders at once. A test showed that a third order, named only in words, was skipped, and there was no time to repair and test it again |

## Where the AI was wrong
**The most serious ones are numbers 26, 45 and 49,** because in tests they cancelled an order that should have stayed and sent its money back. For number 26, a reviewer had seen the risk on 23 December, but it got lost between two versions of the plan. The evaluation cases missed all three.

| # | What the AI got wrong | How it was found | What changed |
| --- | --- | --- | --- |
| 1 | The first refund design left a refund stuck forever if the provider was down during a lookup | Restarting the provider under random kills | One time column, `next_at`, that can never be empty |
| 2 | The second design could hang on the very first refund in an empty database | A second AI reviewer read the code, then a test confirmed it | A BDT 1 "memory marker" refund shows whether the provider has restarted |
| 3 | A fact check said Railway trial services go to sleep. They do not | Opening Railway's own table | Kept Railway |
| 4 | It worked out the deadline from a file's timestamp, and misread the time zone | I told it to check the assignment email | The schedule was redone |
| 5 | It picked Google's 31B model as backup without calling it | A live test: one answer took 38 s, and two calls failed | The 26B model, which was dropped later (number 28) |
| 6 | The bot would ask "do you want to go ahead?" but could never understand "yes", because the model saw one message at a time | A reviewer playing a judge | One saved open question per customer was planned. The confirm step was then postponed, so today the app does not ask this question |
| 7 | The planned test, "all 12 sample lines are right", would also pass a bot that refuses everything | The same review | Four positive cases that must act |
| 8 | It assumed two extra days left room for extra work. The plan was already about 10 hours too big | A fresh estimate | The plan was cut |
| 9 | The second plan understood only a plain "yes" or "ha" | I asked what happens when a customer says it another way | The model would read the answer, and every check would still run. Postponed with the confirm step |
| 10 | The plan had three database roles. After a crash, none of them could find another customer's unfinished message, because row-level security hid it | A reviewer tested the query before any table was written | Two more narrow roles: `pickup` and `login` |
| 11 | The plan assumed Railway's Postgres would be version 16. Its infrastructure file defaults to 18, and the supplied user is a superuser, who skips row-level security | Checking the package source and the docs | The version is set explicitly, and the app refuses to run as a superuser |
| 12 | Setting the version explicitly was not enough. Railway's helper created a version 18 database first and then swapped in version 16, which refused to start on those files. The preview showed the swap, and Claude Code applied it without noticing | The next release could not reach the database. Railway kept the old version online | Postgres is now a plain service with the same image as the tests, in its own data folder |
| 13 | The first `orders` table allowed four statuses, but the client's file also has `packed` (19 orders). The import would have stopped on the first one | Comparing the table with the file | `003_fixes.sql` allows it, and a test covers it |
| 14 | The first tables accepted any text as the person who closed a task or approved a refund | I asked why it was not a staff ID | The name must be a real staff account of the same brand |
| 15 | The tested refund logic let staff "reject" a refund that had already been paid. In one crash test, all 6 refunds that went to a person had been paid | A reviewer ran it on the real tables | The app asks the provider at the moment of the click, and refuses to reject if there is a payment or an attempt was unclear |
| 16 | The reviewer's fix for number 15 missed a case: a payment that we did not make also goes to staff, and is not marked unclear | Claude Code read the old code again | The same live question to the provider covers it |
| 17 | The kill test was planned a day before the code it needs | Claude Code, then the reviewer | That step was built first, and the decision is passed in from outside |
| 18 | The plan for the staff page never said that customer text must be escaped | The reviewer | Everything is escaped, and the page allows no scripts at all |
| 19 | A release would have stopped the old app at once, even in the middle of a refund call | A reviewer read Railway's docs | The old app gets 30 s to finish |
| 20 | The rule for possible double orders ignored the total. It would have called Aurora ORD-1005 and ORD-1044 a double, but one is the other with a minus sign | The AI worker that built the import | The total must match too, and ORD-1044 is blocked as a possible reversal |
| 21 | The plan said a failed import would stop the release. Railway shows that job as a success even when it crashes, so the app could have started without orders | Claude Code, reviewing the import | The import leaves a mark in the database, and the app does not start without it |
| 22 | The list of "who decided first" on a refund could name a person who had only closed a task on that order | Claude Code, reviewing the staff page | Only refund decisions count |
| 23 | The first full kill test stopped at 19 of 20 kills at one point, because it ran out of orders. An early version also aimed at the BDT 1 marker instead of a real refund | Running it: the test reports a missing kill as a failure | New orders keep coming until every point has its kills, and the marker is left alone |
| 24 | The release script, run from a folder that was not linked to Railway, made a good plan and then failed with "Project not found". Its dry run had passed in that same folder | The first real release. Nothing was changed | The script checks the link before it starts |
| 25 | It advised an open webhook | I chose a key per brand | See the first table |
| 26 | "Cancel 1 of 3" cancelled the whole order and refunded all of it, with no person involved | My load test scenario | Such messages go to a person. An unusual wording can still be missed |
| 27 | The first prompt added actions nobody asked for: "where is my refund?" became a new refund. It got 24 of 30 messages right | The test with 30 labelled messages | A new prompt: 30 of 30, and 18 of 20 on new messages |
| 28 | It kept Google as the backup model, although a reviewer said to drop it | The same test: only 6 of 30 calls were answered | No backup model. The app uses its own word rules when the model is down |
| 29 | Friday's plan would have paid a "return" of a cash order nobody had paid for. It also trusted the time that the sender writes, and called Aurora returns safe for 10 days although sale items get 3 | Reviewers, before building | Five rules changed, with my approval |
| 30 | The code decided before it locked the customer. Two cancels at once could pass the daily limit | A reviewer | Decide and save under one lock |
| 31 | "I will return the kurti, how many days do I have?" was read as a return | The first real run of the 12 sample lines | Code drops the return when the message asks about the rules |
| 32 | It guessed 6.5 s as the model's time limit | 12 of 70 calls at once were slower | 12 s, and a holding text after 8 s |
| 33 | The model's Bangla and Banglish drafts had invented words | Claude read them | Claude rewrote nearly all of them, and I approved the final texts |
| 34 | One reply quoted ByteKart's shipping rule to customers of every brand | Claude, before my approval | The rule was removed from the text |
| 35 | An order was called late by today's date, not by the day the customer asked | The first test of the whole app | It counts from the message |
| 36 | A failed model call was repeated, but a slow one was not | The first full evaluation: 26 of 30 | A second call starts after 4 s |
| 37 | Several tests were wrong themselves: one took Banglish for English, one was too fast for CI, and the first load test never checked late answers | Failing runs, and reading the results | The tests were fixed, not the expected results |
| 38 | The photo tick box looked broken, although all tests passed | Looking at the page in a browser | The layout was fixed |
| 39 | A search on the staff history put typed text into a database pattern | Claude, on rereading | Only real order IDs are accepted |
| 40 | The first postmortem and code review missed important points. The review's order of fixes could have shown another brand's order | Testing each claim, and a reviewer | Both were rewritten |
| 41 | The fixes for the load had new mistakes: an older "cancel everything" beat a newer "only 1 of 3", and new messages could block the queue | A reviewer | Fixed, each with a test |
| 42 | It rebuilt the app while the crash test was using it | Claude noticed | That run did not count, and was repeated |
| 43 | The README ran the tests on the app's own database server. This changed the app's passwords, and it could not restart | Following the README from a fresh clone | The tests have their own server |
| 44 | Numbers 5, 6 and 9 of this list described a backup model and a confirm step that the app does not have | Claude, comparing this list with the code | Corrected |
| 45 | A rule written to protect the customer, "the only ORD number in the text wins", cancelled the wrong order: "ORD-1005 is fine, please cancel 1007" cancelled ORD-1005 | The extreme tests I asked for | Such a message changes nothing, and the customer is asked for one message per order |
| 46 | The first repair of number 45 missed "cancel my other order" | A reviewer | A list of words for "another order" |
| 47 | The second repair refused normal requests: "onno thikana" (another address) and "onno product" (a wrong item) counted as another order. It still missed "arekta order", and "don't cancel" could no longer pause a refund | The review I asked for before using it: Claude and a reviewer, then the real model | The word must stand next to an order word, and the rule covers only cancels and new addresses. 20 such sentences were right with the real model |
| 48 | The report said the app survives a killed database. It had passed by luck | Repeating the outage several times | One more listener, a test that breaks a connection on purpose, and a new run |
| 49 | The AI's own 32 evaluation cases had no cancel under a condition. "If it does not arrive by tomorrow, cancel it" cancelled at once and sent BDT 1,600 back | 63 new messages, written by Claude with a prediction for each | A person gets such messages. The words are a list, so an unusual condition can still be missed |
