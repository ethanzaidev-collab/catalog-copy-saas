# Factseam

A multi-tenant SaaS that writes product copy for online shops and checks every statement against the product data. What the data does not say is stopped before anybody reads it.

*This is a personal demo project on synthetic data. The shops, people and products in it are invented.*

> Work in progress. What runs today is listed below; billing, invitations, real model providers, the admin area and the measured results come next.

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
- **Offline mode:** without an API key a scripted stand-in writes the copy. It is not a model. It adds an unsupported claim to about one product in nine on purpose, so there is something to catch.

## Known limits

- The check reads words and sentence patterns, not meaning. A promise in a wording nobody thought of can get through. That is what the spot check is for; how often it happens has not been measured yet.
- A second reader (another model that may only object, never approve) is built into the pipeline and tested with a fake one. No provider is connected yet.
- Copy is checked in English only.
- The Google file follows the published format and has not been uploaded to Merchant Center. It holds the id, title and description; the other fields Google needs have to come from the shop's main feed.
- The three sales channels and their limits are invented.

## Run it

You need Node.js 22.12 or newer and Docker.

```bash
npm install
npm run setup    # writes .env with random local passwords, starts PostgreSQL 17, creates the schema
npm run dev
```

Open <http://localhost:8250>, enter any address, and pick up the sign-in link in the local mailbox at <http://localhost:8253>. No mail leaves your machine. Then import `data/demo-catalog.csv`.

`npm run build && npm start` runs the production build. `docker compose down -v` removes the database.

## Tests

```bash
npm run lint
npm run typecheck
npm test            # unit tests, and tests against PostgreSQL in a database of their own
npm run test:e2e    # builds the app and drives it with Chrome
```

## License

MIT
