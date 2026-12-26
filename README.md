# Factseam

[![tests](https://github.com/ethanzaidev-collab/catalog-copy-saas/actions/workflows/tests.yml/badge.svg)](https://github.com/ethanzaidev-collab/catalog-copy-saas/actions/workflows/tests.yml)

A multi-tenant SaaS that writes product copy for online shops and checks every statement against the product data. A claim the data does not back is marked and waits for a person.

*This is a personal demo project on synthetic data. The shops, people and products in it are invented.*

**Measured on 110 products held out for one blind run,** with Claude Sonnet 5.6 as the writer: with an ordinary short prompt, 25 of 110 texts said something the product data does not say, 36 sentences in all, and the check stopped 35 of them. With the app's own prompt it was 0 of 110, and 108 went through without a person. The price: a fifth of the fine sentences in ordinary marketing copy is stopped too. [Method, tables and limits](#results).

## Demo

**[Watch the demo (1 min 54 s)](docs/demo.mp4).** A script drives the real app from sign-up to the operator's page. The new copy in it was written by GPT-6.2 Sol through a ChatGPT plan. Nothing is staged; the only cut is that waiting for the model runs faster. [What it shows, and how its numbers were checked](docs/demo_video_script.md).

[![A product's copy next to its data: two statements the data does not back are marked in red](docs/images/review.png)](docs/demo.mp4)

| | |
|---|---|
| ![Pointing at a statement draws a thread to the row it comes from](docs/images/threads.png) | ![A batch of twelve new products, all through the check](docs/images/batch.png) |

## What it does

- **Sign in by e-mail link,** create a team, and import a product file: any CSV, any columns, with every rejected row reported by line.
- **Write new copy for a whole catalog, or check the copy a shop already has.** Checking needs no model at all: the shop's titles, bullets and descriptions go through the same check as anything the model writes.
- **Two passes in code decide what may be said.** The first ties every word to a row of the product data: numbers, units, materials, colors, and high-risk claims such as waterproof, organic or "best seller". The second reads whole clauses, because harmless words can still make a promise ("It will last for a long time"). What is not backed is marked, and marked copy cannot pass without a person.
- **Review with the source in view.** Each statement carries the number of the row it comes from. Next to it stands what the shop shows today. A wrong figure can be replaced with the right one in one press, and a single bullet or sentence can be written again while the rest stays word for word.
- **Add what the file does not say.** If a marked statement is true, an editor can confirm it with a note on how they know. It becomes a row of the product with their name on it. The file always wins over a confirmed row.
- **Find out what the check misses.** Draw a random sample of the copy that passed and read it. The page shows how many had a problem and how high the true share could still be after so small a sample.
- **Rule sets per team:** limits, tone and words to avoid, in versions. A team can be stricter than a channel, never looser, and a batch keeps the version it was started with.
- **Approval rules:** switch off approving in one go, or ask that nobody approves their own edit. When an import changes a product, approved copy the new data no longer backs goes back to review.
- **See what is missing before writing:** which products lack the rows a rule set needs, as a list to hand on.
- **A record of who did what,** with the values before and after. The database role the app uses can add lines and read them, and has no right to change or delete one.
- **Export** approved copy as CSV that a spreadsheet cannot run as formulas, or as a product file for Google Merchant Center in which AI-written titles and descriptions are labelled the way [Google asks for](https://support.google.com/merchants/answer/6324415).
- **Teams with roles.** Owners invite by address, not by link: only whoever can read that mailbox can join. Reviewers read, edit and approve; editors also import, write and export; owners also handle members, plan and data. A team cannot lose its last owner.
- **Plans and credits.** One credit writes copy for one product and one channel. Checking copy you already have, rewriting a part, and copy that could not be written cost nothing. When the credits run out in the middle of a batch, the batch stops, keeps what is done, and goes on by itself after a payment or at the start of the next period.
- **Payments in test mode only,** through Stripe's library. A live key anywhere in the environment stops the app from starting. Without a key, a stand-in on your machine takes the provider's place, with pages to pay, let a card fail or move a month ahead.
- **Hand approved copy over to a shop.** The shop is a stand-in too. It can refuse a product or be busy, so you can see what happens then.
- **A small API** to check copy from your own programs and to read what has been approved: [docs/api.md](docs/api.md).
- **Take your data along, or delete it.** One JSON file with everything a team has; deleting removes all of it, ends the subscription and closes any payment page still open.
- **A page for whoever runs the service:** jobs, failures, plans, usage and messages from the payment provider for every team. It reads through a database role that has no right to products, copy, or the names and addresses of people.
- **Anthropic or OpenAI as the writer,** and a second reader, the same model or another one, that gets each finished text and may object to it. It can stop copy and never approve it.
- **Offline mode:** without an API key a scripted stand-in writes the copy. It is not a model. It adds an unsupported claim to about one product in nine on purpose, so there is something to catch.

## How it works

- **One way in.** Every read and write is an operation in a registry, and one function checks who is asking, whether they belong to the team and what their role allows, inside the transaction that does the work. Pages, buttons and API routes only translate. An operation that has to call the payment provider ends its transaction first, so that a slow answer keeps no database connection, and is asked the same three things again when it comes back to write down the result. A test calls every operation as everybody who should be turned away; a new operation without such a case fails the build.
- **PostgreSQL checks again.** Every team table has forced row security, and foreign keys carry the team id. If a query forgets its team condition, it still returns nothing of another team.
- **Credits cannot be overspent.** The count and the allowance sit in one row with a check constraint, and each paid product has one row of its own, so a job that runs twice is charged once.
- **A webhook is only a hint.** Its signature and age are checked, its id is stored once, and then the state is read back from the provider. Messages that come twice, late or in the wrong order lead to the same result.
- **Jobs live in the database.** Batches and their jobs are written in one transaction. When a worker is killed, its jobs go to another one, and after the last attempt the product is marked as failed and its credit given back.
- **The check is code with its word lists beside it.** `src/core/gate` reads the copy; what counts as a risky claim, an empty phrase or a promise is in `config/*.json`, where it can be read and changed without touching the code.

## Safety

What can go wrong in a product like this, and what stands in its way:

| What can go wrong | What stops it | Tested in |
| --- | --- | --- |
| The copy says something the product data does not say | Two passes in code over every sentence and, with a real model, a second reader that can only object. Marked copy cannot be approved until a person mends it or writes down why it is true | `tests/unit/gate.test.ts`, `promises.test.ts`, `adversarial.test.ts`; measured under [Results](#results) |
| A product file tells the model what to do | Product data travels as JSON values and never as part of the instructions. Whatever comes back goes through the same check, and an answer that was refused or cut off is not used | `tests/unit/llm.test.ts`, `tests/db/hostile.test.ts`; in the blind run no copy followed such an instruction |
| One team reads or changes what belongs to another | One function decides who may do what, inside the transaction that does the work, and PostgreSQL's forced row security decides again | `tests/db/access.test.ts` calls every operation as everybody who should be turned away; `tests/db/isolation.test.ts`; `tests/e2e/access.spec.ts` opens every address |
| Something happens twice: a double click, a job that runs again, a message from the payment provider that is repeated | One row per paid product, one stored id per message, and a version on everything a person decides. Approving twice at once is recorded once | `tests/db/billing.test.ts`, `flow.test.ts`, `members.test.ts` |
| A team writes more than it paid for | Count and allowance sit in one row with a check constraint, so many workers at once cannot take more than there is | `tests/db/billing.test.ts` |
| Real money moves | A live payment key anywhere in the environment stops the app from starting, and a message in live mode is refused even with a good signature | `tests/unit/env.test.ts`, `tests/db/billing.test.ts` |
| An exported file runs as a formula in somebody's spreadsheet | In the CSV, every cell that could begin one gets an apostrophe in front. The Google file must reach Google unchanged, so it is not made while an id or a text in it begins that way | `tests/unit/csv.test.ts`, `tests/db/flow.test.ts`, `tests/db/hostile.test.ts` |
| One team keeps the server busy for all the others | The check takes time that grows with the square of a text's length, and it runs where every team's pages are made. A part of more than 2,000 characters, or what goes beyond 12,000 in one copy, is refused as a whole instead of read; no channel takes text of that length. A row of the product tag is at most 500 characters. Loops over many products let other requests in between. No transaction is open while the payment provider is asked, and all calls for one change share 45 seconds. A team keeps the text of its five newest files that were uploaded and not imported | `tests/unit/gate.test.ts`, `tests/unit/csv.test.ts`, `tests/unit/patience.test.ts`, `tests/db/billing.test.ts`, `tests/db/flow.test.ts` |
| Two owners buy at the same moment, or one deletes the team while the other buys | A change of a team's billing writes down that it is under way, for two minutes at most. A second one is refused until then, and whoever was overtaken stores nothing and closes the page they opened | `tests/db/billing.test.ts`, `tests/db/team-data.test.ts` |
| Whoever runs the service reads the customers' products | The operator's page uses a database role with no right to products, copy or people | `tests/db/schema.test.ts` |

### The review

The review went by lists, not by examples: every item of a list is tried, and most of the lists are read from the code, so a new page or operation is tried without anybody adding it.

| Tried | How much |
| --- | --- |
| Every operation, called by everybody who should be turned away | 61 operations |
| Every text and number an operation takes, replaced by hostile ones (zero bytes, half characters, SQL, scripts, templates, 200,000 letters) | 54 team operations, 20 values for a text, 8 for a number |
| Such texts in every column of a product file, through import, writing, checking and five exports | 29 texts, 11 columns, 2 encodings |
| Every address a signed-in person can open, with hostile values for every parameter | 17 values |
| Claims no data backs, in disguise (look-alike letters, invisible characters, spelled out, as hashtags) | 40 claims, 26 disguises, 6 sentences |
| Every row of all 600 products, turned into something false | 9 kinds of false statement |
| Instructions to an AI in every column and in the column names | 8 instructions, 3 positions |

It found real holes, all fixed and now tested: a zero byte in any text led to a server error, the word "constructor" in a product name broke the check, rows of stars and green leaves passed because only words were read, "not dishwasher safe" was accepted for a product that is, a part could be said to be made of the material of another part, and an instruction hidden in the name of a column was taken for product data.

This is a review by the author and not a penetration test by somebody else.

## Results

One blind run on 25 December 2026. Fresh Claude sessions got the prompts word for word as the app sends them and had seen neither the code nor the labels. Copy and second readings are by Claude Sonnet 5.6. Claude Opus 5.6 read all 2,034 sentences twice, in sessions that did not know of each other, and marked what the product data does not back; a third reading settled the 20 where the two disagreed. The rules and prompts were tuned on 40 other products and frozen in commit `7bff6db` before the held-out ones were answered. One thing was added to the check after the run, and not because of what it showed: text far longer than any channel takes is refused instead of read (see [the method](docs/evaluation.md)). It touches none of the answers, and the replay gives the same numbers.

| Held-out set, 110 products | The app's prompt | An ordinary short prompt |
| --- | --- | --- |
| First drafts with something unsupported in them | 0 of 110 | 25 of 110 |
| Unsupported sentences | 0 of 774 | 36 of 796 |
| … stopped by the rules in code | – | 33 of 36 |
| … stopped by the rules or the second reader | – | 35 of 36 |
| Fine sentences stopped as well | 10 of 774 (1.3%) | 154 of 760 (20.3%) |

| The whole pipeline with the app's prompt | |
| --- | --- |
| Passed without a person | 108 of 110 |
| … with something unsupported in it | 0 |
| … over a limit of the channel | 0 |

To see what the check does with claims this model rarely makes, another session wrote 400 sentences on purpose, half of them wrong in one of ten ways. The rules stopped 198 of the 199 wrong ones and, because the fine ones were put in unusual words, 76 of the 201 fine ones.

Read these numbers with care:

- No errors in 110 texts still allows a true rate of up to 2.7% (95% confidence).
- One wrong sentence got past both layers: "A handy size for a shelf, desk or bedside table", for a candle without any dimensions in its data.
- Writer and labellers are models of one family and may share blind spots. Nobody has read all of it by hand. The rules, the prompts and the choice of products have the same author.
- The products are invented and tidier than a real shop's file.
- The answers came from chat sessions that got many requests at once, not from single API calls. No other model has been tried.

The raw answers, the labels and every sentence that was missed or stopped for nothing are in [eval/](eval), and [docs/evaluation.md](docs/evaluation.md) has the method. `npx tsx eval/report.ts test --list` replays it without a key, and so does `npm test`.

## What is sent to the model

Offline, nothing is sent anywhere. With a model, per product:

| To | What |
| --- | --- |
| The writer | The rows of that one product (label, value, and whether it is a field or a note), the limits of the channel, the words to avoid, the tone and, if the team gave one, its brand sample. For a second try also the first draft and what the check found in it |
| The writer, for one part | The same, with the rest of the copy and the sentence to write again |
| The second reader | The rows and the finished sentences, numbered |

Never sent: names or addresses of people, anything about the team or its plan, other products, or the copy a shop has today while it is only being checked, since that check runs in code. Once somebody asks for a part of it to be written again, the rest of that text goes along like any other.

The instructions are fixed text in [src/core/writer/prompt.ts](src/core/writer/prompt.ts); everything that comes from a file or a person goes in as data. Requests to OpenAI ask for the answer not to be stored (`store: false`). What a provider keeps beyond that is a matter of your contract with it.

## Run it

You need Node.js 22.12 or newer and Docker.

```bash
npm install
npm run setup    # writes .env with random local passwords, starts PostgreSQL 17, creates the schema
npm run dev
```

Open <http://localhost:8250>, enter any address, and pick up the sign-in link in the local mailbox at <http://localhost:8253>. No mail leaves your machine. Then import `data/demo-catalog.csv`. Its 200 products are more than the free plan covers, so you will see a batch stop and go on. `data/new-arrivals.csv` has 12 more, without any copy of their own.

| Address | What is there |
| --- | --- |
| <http://localhost:8250> | the app |
| <http://localhost:8250/operator> | the operator's page; sign in as `operator@factseam.example` |
| <http://localhost:8253> | the mailbox |
| <http://localhost:8254> | the payment stand-in; the app sends you to its pages |
| <http://localhost:8255> | the shop stand-in |

`npm run build && npm start` runs the production build. `docker compose down -v` removes the database. To run the container image instead, see [docs/deploy.md](docs/deploy.md).

Every setting is explained in [.env.example](.env.example). To let a real model write, set `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`, or the same two for OpenAI.

To use Stripe's test mode, set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, run `npm run payments:setup` once, and send the event types `v1.customer.subscription.created`, `.updated` and `.deleted` as thin events to `/api/webhooks/payments`.

**With your ChatGPT plan instead of a key.** `npm run plan login` opens OpenAI's [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source apps, and after `npm run build`, `npm run plan start` runs the app with that plan as the writer. This is a tool next to the app, in `tools/chatgpt-plan`, and neither a setting of it nor part of the container image: under [OpenAI's terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) a plan may only serve the person who signed in, and an app with many teams needs an API key. The sign-in is kept in `.data/chatgpt-plan.json`, readable by you only. `npm run plan logout` ends it. The worker and a command in a terminal are kept from renewing the sign-in at the same moment, which would end it: on Linux and Windows by a lock the kernel holds, on macOS by a lock file, which keeps two processes apart and not reliably more. Its tests run against a stand-in built from OpenAI's published contract; with a real account it has written the copy of the demo video, about sixty requests, and nothing more.

## Tests

```bash
npm run lint
npm run typecheck
npm test                # unit tests, the replay of the evaluation, and tests against PostgreSQL in a database of their own
npm run test:e2e        # builds the app and drives it with Chrome; stop `npm run dev` first

docker compose --profile contract up -d stripe-mock
npm run test:contract   # our payment calls and the stand-in's answers against Stripe's API description
```

On 25 December 2026: 1,104 unit and PostgreSQL tests pass and 23 are skipped on purpose (operations that take no id have no "another team's id" case to run), 14 payment contract tests, and 20 end-to-end tests. CI runs all of it on Node.js 22 and 24, and builds and starts the container image.

The tests were themselves tested: for each part, lines were broken on purpose to see that a test fails. The last rounds were 31 changes to the check and the operations, of which 30 turned a test red and one changed nothing a user could see, and 52 to the ChatGPT plan tool, of which 49 turned a test red and the three that did not got tests of their own.

## Known limits

- The check reads words and sentence patterns, not meaning. A promise in a wording nobody thought of can get through; the spot check is there to find out how often that happens with your products.
- It is strict. In ordinary marketing copy it also stops about one fine sentence in five, so checking a shop's old copy means some reading. Old copy goes through the rules in code alone, without the second reader.
- **No request has gone to Anthropic or OpenAI with an API key from this app.** Both are built from their documentation and tested against a local server that answers the way the documentation says. The copy in the evaluation was written by Claude in separate sessions that got the app's prompts.
- **The only real model the app itself has talked to is GPT-6.2 Sol,** through one person's ChatGPT plan, for about sixty requests while the demo video was recorded. Its copy has not been evaluated. The numbers under Results belong to Claude Sonnet 5.6 and to no other model.
- The second reader does not answer the same way every time. In one take of the video it objected to a sentence, in the next it let the same sentence pass.
- **No request has gone to Stripe.** The calls are held against [stripe-mock](https://github.com/stripe/stripe-mock), which knows Stripe's API description and no state. The stand-in knows no taxes, trials, coupons, partial amounts or invoices.
- The shop is a stand-in on the same machine. There is no connection to a real shop system.
- Deleting a team keeps the accounts of its members, because they may belong to other teams. There is no page yet to delete an account. The payment provider keeps its own records of past payments. A team that has ever opened a checkout page cannot be deleted while the payment provider does not answer: the payments are ended there first, and only then does the team go.
- Every new team starts with free credits, and one person can create five teams a day. Nothing else stops somebody from collecting them.
- Anybody can ask for a sign-in link to any address: five for one address in 15 minutes, 500 an hour in all. Whoever uses up the 500 keeps everybody else from signing in for the rest of that hour. The app cannot tell callers apart by network address, so a limit of that kind has to sit in front of it. The same goes for requests with an invented API key: each costs one look into the database, and nothing counts them.
- A batch page lists at most 5,000 products. A batch over the whole catalog of a team that imported several files can be larger. What comes after the first 5,000 is written, checked and exported like the rest, but the page does not list it.
- The mail for an invitation can arrive twice if the worker stops between sending it and writing down that it was sent.
- Copy is checked in English only.
- The Google file follows the published format and has not been uploaded to Merchant Center. It holds the id, title and description; the other fields Google needs have to come from the shop's main feed.
- The sales channels, their limits, the plans and their prices are invented.
- It has run on one machine only, not on the public internet and not under load.

## Adapting it to your business

What you would change first, and where it is:

- **Your channels and their limits:** one file per channel in `config/channels/`, with lengths, the number of bullets and the words a channel forbids. The three in the demo are invented.
- **What counts as a claim in your trade:** `config/claims.json` lists the risky ones and which row backs each, `config/implied.json` the promises, `config/vocabulary.json` the words that state nothing. A shop for food or cosmetics would add its own.
- **What a product needs before copy is written:** `config/readiness.json`, per category.
- **Your shop system:** `src/server/deliveries.ts` hands approved copy over with one idempotent request per product. Today it only talks to the stand-in, and `src/server/env.ts` refuses any other address on purpose. A real connector takes its place there.
- **Plans and prices:** `src/core/plans.ts` and `npm run payments:setup`.
- **Another model or another language:** the prompts are in `src/core/writer/prompt.ts`. Change them and the saved answers of the evaluation no longer count, the test that replays them fails, and the blind run in `eval/` has to be done again. That is on purpose. The check reads English only.
- **Before it meets the internet:** [docs/deploy.md](docs/deploy.md) says what the container image takes care of and lists what would have to be done first, a real mail server among it. None of that has been done with this project.

## Project layout

```
src/core/        no I/O: the check (gate/), the writer's prompts and the offline stand-in, CSV, limits, plans
src/server/      database, operations (one registry, one check of who may do what), billing, queue, models
src/worker/      the background process that writes, checks again, delivers and tidies up
src/app/         pages and API routes (Next.js); they only translate to operations
src/ui/          what the pages share: the tag, the threads, the marks
src/dev/         stand-ins for mail, payments and the shop
config/          channels, claims, promises, vocabulary, what a category needs
db/              migrations with roles and row security
data/            the synthetic catalog, built by scripts/build-catalog.ts
eval/            the blind evaluation: cases, prompts as sent, raw answers, labels, the replay
tests/           unit, PostgreSQL, contract (stripe-mock), end-to-end (Chrome)
tools/           beside the app: the ChatGPT plan sign-in, and the scripts that recorded the demo
deploy/, Dockerfile   the container image and how to start it
docs/            evaluation, API, deployment, the demo video and what it shows
```

## License

MIT
