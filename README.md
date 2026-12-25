# Factseam

A multi-tenant SaaS that writes product copy for online shops and checks every statement against the product data. A claim the data does not back is marked and waits for a person.

*This is a personal demo project on synthetic data. The shops, people and products in it are invented.*

## Demo

**[Watch the demo (1 min 54 s)](docs/demo.mp4).** A script drives the real app from sign-up to the operator's page. The new copy in it was written by GPT-6.2 Sol through a ChatGPT plan. Nothing is staged; the only cut is that waiting for the model runs faster. [What it shows, and how its numbers were checked](docs/demo_video_script.md).

[![A product's copy next to its data: two statements the data does not back are marked in red](docs/images/review.png)](docs/demo.mp4)

| | |
|---|---|
| ![Pointing at a statement draws a thread to the row it comes from](docs/images/threads.png) | ![A batch of twelve new products, all through the check](docs/images/batch.png) |

**Measured on 110 products held out for one blind run,** with Claude Sonnet 5.6 as the writer: with an ordinary short prompt, 25 of 110 texts said something the product data does not say, 36 sentences in all, and the check stopped 35 of them. With the app's own prompt it was 0 of 110, and 108 went through without a person. The price: a fifth of the fine sentences in ordinary marketing copy is stopped too. [Method, tables and limits](#results).

## What it does today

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

## How it holds together

- **One way in.** Every read and write is an operation in a registry, and one function checks who is asking, whether they belong to the team and what their role allows, inside the transaction that does the work. Pages, buttons and API routes only translate. A test calls every operation as everybody who should be turned away; a new operation without such a case fails the build.
- **PostgreSQL checks again.** Every team table has forced row security, and foreign keys carry the team id. If a query forgets its team condition, it still returns nothing of another team.
- **Credits cannot be overspent.** The count and the allowance sit in one row with a check constraint, and each paid product has one row of its own, so a job that runs twice is charged once.
- **A webhook is only a hint.** Its signature and age are checked, its id is stored once, and then the state is read back from the provider. Messages that come twice, late or in the wrong order lead to the same result.
- **Jobs live in the database.** Batches and their jobs are written in one transaction. When a worker is killed, its jobs go to another one, and after the last attempt the product is marked as failed and its credit given back.
- **What a model says is untrusted.** Product data travels as data, never as instructions. Whatever comes back goes through the check in code, and an answer that was refused or cut off is not used.
- **What is sent to a model:** the rows of one product, the limits of the channel, the words to avoid and the brand sample of the rule set. For a second try, also the first draft and what was wrong with it. The second reader gets the rows and the finished sentences. No names or addresses of people, and nothing about other products.

## Results

One blind run on 25 December 2026. Fresh Claude sessions got the prompts word for word as the app sends them and had seen neither the code nor the labels. Copy and second readings are by Claude Sonnet 5.6. Claude Opus 5.6 read all 2,034 sentences twice, in sessions that did not know of each other, and marked what the product data does not back; a third reading settled the 20 where the two disagreed. The rules and prompts were tuned on 40 other products and frozen in commit `7bff6db` before the held-out ones were answered.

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

## Security review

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

It found real holes, all fixed and now tested: a zero byte in any text led to a server error, the word "constructor" in a product name broke the check, rows of stars and green leaves passed because only words were read, "not dishwasher safe" was accepted for a product that is, and a part could be said to be made of the material of another part.

This is a review by the author and not a penetration test by somebody else.

## Known limits

- The check reads words and sentence patterns, not meaning. A promise in a wording nobody thought of can get through; the spot check is there to find out how often that happens with your products.
- It is strict. In ordinary marketing copy it also stops about one fine sentence in five, so checking a shop's old copy means some reading. Old copy goes through the rules in code alone, without the second reader.
- **No request has gone to Anthropic or OpenAI from this app.** The copy in the evaluation was written by Claude in separate sessions. Both providers are built from their documentation and tested against a local server that answers the way the documentation says.
- **No request has gone to Stripe.** The calls are held against [stripe-mock](https://github.com/stripe/stripe-mock), which knows Stripe's API description and no state. The stand-in knows no taxes, trials, coupons, partial amounts or invoices.
- The shop is a stand-in on the same machine. There is no connection to a real shop system.
- Deleting a team keeps the accounts of its members, because they may belong to other teams. There is no page yet to delete an account. The payment provider keeps its own records of past payments.
- Every new team starts with free credits, and one person can create five teams a day. Nothing else stops somebody from collecting them.
- Copy is checked in English only.
- The Google file follows the published format and has not been uploaded to Merchant Center. It holds the id, title and description; the other fields Google needs have to come from the shop's main feed.
- The sales channels, their limits, the plans and their prices are invented.
- It has run on one machine only, not on the public internet and not under load.

## Run it

You need Node.js 22.12 or newer and Docker.

```bash
npm install
npm run setup    # writes .env with random local passwords, starts PostgreSQL 17, creates the schema
npm run dev
```

Open <http://localhost:8250>, enter any address, and pick up the sign-in link in the local mailbox at <http://localhost:8253>. No mail leaves your machine. Then import `data/demo-catalog.csv`. Its 200 products are more than the free plan covers, so you will see a batch stop and go on.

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

**With your ChatGPT plan instead of a key.** `npm run plan login` opens OpenAI's [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source apps, and after `npm run build`, `npm run plan start` runs the app with that plan as the writer. This is a tool next to the app, in `tools/chatgpt-plan`, and neither a setting of it nor part of the container image: under [OpenAI's terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) a plan may only serve the person who signed in, and an app with many teams needs an API key. The sign-in is kept in `.data/chatgpt-plan.json`, readable by you only. `npm run plan logout` ends it. Its tests run against a stand-in built from OpenAI's published contract; with a real account it has written the copy of the demo video, about sixty requests, and nothing more.

## Tests

```bash
npm run lint
npm run typecheck
npm test                # unit tests, the replay of the evaluation, and tests against PostgreSQL in a database of their own
npm run test:e2e        # builds the app and drives it with Chrome; stop `npm run dev` first

docker compose --profile contract up -d stripe-mock
npm run test:contract   # our payment calls and the stand-in's answers against Stripe's API description
```

## License

MIT
