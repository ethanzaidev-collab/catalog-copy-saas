# Upwork portfolio entry

The numbers below are the ones in the README, from the blind run of 25 December 2026 with Claude Sonnet 5.6. Change both together if the evaluation is run again.

## Title

Multi-Tenant AI SaaS: Fact-Checked Product Copy for Online Shops

## Your role

Full-Stack AI Developer (personal demo project, built end to end)

## Description for the form

Upwork's form takes 600 characters at most ([its help page](https://support.upwork.com/hc/en-us/articles/360016144974), read on 25 December 2026). This one has 581:

Shops want AI to write product copy but cannot publish it unread: a model that sounds right still says "waterproof" about a product whose data does not. Factseam is a multi-tenant SaaS I built end to end. It ties every statement to the row of product data behind it; what no row backs is marked red and cannot pass without a person. In a blind run on 110 held-out products (Claude Sonnet 5.6), an ordinary prompt wrote 36 unsupported sentences and the check stopped 35; the app's own prompt wrote none. Teams, roles, credits, test-mode payments, API. Personal demo, synthetic data.

## Description in full

For a proposal, a profile text or any place without that limit.

**Problem.** Shops with hundreds of products want AI to write their titles, bullets and descriptions, and cannot publish what comes back unread: a model that sounds right will still say "waterproof" or "holds 500 ml" about a product whose data says neither. Reading every text by hand takes back the time the model saved.

**Solution.** I built Factseam, a complete SaaS around one idea: every statement in the copy is tied to the row of product data it comes from, and what no row backs is marked in red and cannot pass without a person. A team imports any CSV, sets its own rules per sales channel (lengths, tone, words to avoid) and starts a batch. The model writes; rules in code check every word and every sentence; a second model reads the result and may only object. Reviewers see the copy next to the product data with a thread from each statement to its row, replace a wrong figure with the right one in one press, or have one sentence written again while the rest stays word for word. The same check runs over the copy a shop already has, without any model. Around that is what a product needs to be sold: sign-in by e-mail link, teams with three roles and invitations, credits per plan that cannot be overspent, subscription payments through Stripe's library in test mode, exports as CSV and as a Google Merchant Center file that labels AI-written text, a small API, a record of who did what, data export and deletion, and a page for whoever runs the service that cannot read the customers' products. Teams are kept apart twice: by one access check in code and by PostgreSQL row security.

**Result.** In a blind run on 110 held-out products, with Claude Sonnet 5.6 as the writer, an ordinary short prompt produced 25 texts that said something the product data does not say, 36 sentences in all. The check stopped 35 of the 36. With the app's own prompt none of the 110 drafts had such a sentence, and 108 went through without a person. The price is stated too: in ordinary marketing copy the check also stops about one fine sentence in five. Of 199 wrong sentences written on purpose, the rules in code stopped 198. The raw answers, the labels and a replay script are in the repository, and the replay runs in CI with 1,104 unit and database tests, 14 payment contract tests and 20 end-to-end tests. A security review by enumeration, covering every operation, every input and every column of a product file, found six real defects, all fixed and tested.

**Stack.** TypeScript, Next.js 16, React 19, PostgreSQL 17 with row-level security, Drizzle, Better Auth, pg-boss, Stripe (test mode), Anthropic and OpenAI APIs, Tailwind CSS, Vitest, Playwright, Docker, GitHub Actions.

This is a personal demo project on synthetic data. No client data is used. Payments, mail and the shop connection run against stand-ins on the same machine; nothing in it has been deployed to the public internet.

## Skills to tag

The form takes five. In this order, the first five that its list offers:

SaaS Development, AI App Development, Next.js, PostgreSQL, TypeScript, Large Language Model, API Integration

## Attachments

1. Cover image: `docs/images/review.png` (a product's copy next to its data, with two statements marked in red).
2. Demo video: `docs/demo.mp4` (1 min 54 s, 9 MB, captions on screen, no sound). Upload the file (the form takes up to 100 MB), or put it on YouTube and paste the link. The copy in the video was written by GPT-6.2 Sol, which is not the model the numbers above were measured with.
3. More images if the form allows: `threads.png` and `batch.png` in `docs/images/`.
4. Link to the GitHub repository: `https://github.com/ethanzaidev-collab/catalog-copy-saas`
