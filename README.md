# Factseam

A multi-tenant SaaS that writes product copy for online shops and checks every statement against the product data. What the data does not say is stopped before anybody reads it.

*This is a personal demo project on synthetic data. The shops, people and products in it are invented.*

> Work in progress. Everything below runs today. What is missing is the measurement: how much the check misses, and what real models write, has not been measured yet, so there are no quality figures here.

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

## Known limits

- The check reads words and sentence patterns, not meaning. A promise in a wording nobody thought of can get through. That is what the spot check is for; how often it happens has not been measured yet.
- **No real model has written anything here yet.** Both providers are built from their documentation and tested against a local server that answers the way the documentation says.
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

Every setting is explained in [.env.example](.env.example). To let a real model write, set `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`, or the same two for OpenAI. To use Stripe's test mode, set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, run `npm run payments:setup` once, and send the event types `v1.customer.subscription.created`, `.updated` and `.deleted` as thin events to `/api/webhooks/payments`.

## Tests

```bash
npm run lint
npm run typecheck
npm test                # unit tests, and tests against PostgreSQL in a database of their own
npm run test:e2e        # builds the app and drives it with Chrome; stop `npm run dev` first

docker compose --profile contract up -d stripe-mock
npm run test:contract   # our payment calls and the stand-in's answers against Stripe's API description
```

## License

MIT
