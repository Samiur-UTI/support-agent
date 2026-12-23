# AI tools used, and where they were wrong

**Tools:** Claude (chat) for planning and review, Claude Code for writing code and tests, both with several reviewer agents.

| # | What the AI got wrong | How it was found | What changed |
| --- | --- | --- | --- |
| 1 | The first refund design left a refund stuck forever if the provider was down during a lookup | Restarting the provider under random kills | One time column, `next_at`, that can never be empty |
| 2 | The second design could hang on the very first refund in an empty database | A second AI reviewer read the code, then a test confirmed it | A BDT 1 "memory marker" refund shows whether the provider has restarted |
| 3 | A fact check said Railway trial services go to sleep. They do not | Opening Railway's own table | Kept Railway |
| 4 | It worked out the deadline from a file's timestamp, and misread the time zone | Reading the assignment email | The schedule was redone |
| 5 | It picked Google's 31B model as backup without calling it | A live test: one answer took 38 s, and two calls failed | The 26B model |
| 6 | The bot would ask "do you want to go ahead?" but could never understand "yes", because the model saw one message at a time | A reviewer playing a judge | One saved open question per customer |
| 7 | The planned test, "all 12 sample lines are right", would also pass a bot that refuses everything | The same review | Four positive cases that must act |
| 8 | It assumed two extra days left room for extra work. The plan was already about 10 hours too big | A fresh estimate | The plan was cut |
| 9 | The second plan understood only a plain "yes" or "ha" | Samiur asked what happens when a customer says it another way | The model reads other wordings, and every check still runs |
| 10 | The plan had three database roles. After a crash, none of them could find another customer's unfinished message, because row-level security hid it | A reviewer tested the query before any table was written | Two more narrow roles: `pickup` and `login` |
| 11 | The plan assumed Railway's Postgres would be version 16. Its infrastructure file defaults to 18, and the supplied user is a superuser, who skips row-level security | Checking the package source and the docs | The version is set explicitly, and the app refuses to run as a superuser |
| 12 | Setting the version explicitly was not enough. Railway's helper created a version 18 database first and then swapped in version 16, which refused to start on those files. The preview showed the swap, and Claude Code applied it without noticing | The next release could not reach the database. Railway kept the old version online | Postgres is now a plain service with the same image as the tests, in its own data folder |
| 13 | The first `orders` table allowed four statuses, but the client's file also has `packed` (19 orders). The import would have stopped on the first one | Comparing the table with the file | `003_fixes.sql` allows it, and a test covers it |
| 14 | The first tables accepted any text as the person who closed a task or approved a refund | Samiur asked why it was not a staff ID | The name must be a real staff account of the same brand |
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
