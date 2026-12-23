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
