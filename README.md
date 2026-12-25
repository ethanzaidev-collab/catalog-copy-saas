# Factseam

A multi-tenant SaaS that writes product copy for online shops and checks every statement against the product data. What the data does not say is stopped before anybody reads it.

*This is a personal demo project on synthetic data. The shops, people and products in it are invented.*

> Work in progress. What runs today is listed below; billing, invitations, the admin area and the measured results come next.

## What it does today

- **Sign in by e-mail link,** create a team, and import a product file: any CSV, any columns, with every rejected row reported by line.
- **Write copy for a whole catalog** in the background, for one of three fictional sales channels with hard limits on length and wording.
- **Check every word in code, not with a model.** Numbers, units, materials, colors and high-risk claims (waterproof, organic, certified, "best seller") must be backed by a row of the product data. A word that is neither in the data nor on a reviewed list of words that state nothing is marked, and marked copy cannot pass without a person.
- **Review with the source in view.** Each statement carries the number of the row it comes from. Approve, edit or reject from the keyboard.
- **Export** approved copy as CSV that a spreadsheet cannot run as formulas.
- **Offline mode:** without an API key a scripted stand-in writes the copy. It is not a model. It adds an unsupported claim to about one product in nine on purpose, so there is something to catch.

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
