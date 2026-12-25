# API

Two calls, for your own programs. An owner makes a key on the team page. It is shown once; the database keeps only its hash. A key belongs to one team, can read and check, and cannot change anything.

Send it with every request: `Authorization: Bearer fsk_…`. A key may be used 120 times a minute. Bodies can have up to 200,000 bytes.

## Check copy against product data

`POST /api/v1/check` stores nothing and costs no credits. No model is involved.

```bash
curl http://localhost:8250/api/v1/check \
  -H "Authorization: Bearer $FACTSEAM_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "rules": "Own storefront",
    "product": {
      "name": "Fen Mug",
      "category": "Drinkware",
      "attributes": { "Material": "Stoneware", "Capacity": "300 ml" }
    },
    "copy": {
      "title": "Fen Mug",
      "bullets": ["Made of stoneware.", "Holds 400 ml.", "For every day."],
      "description": "It keeps coffee hot for hours."
    }
  }'
```

`rules` is the name of one of the team's rule sets; without it the first one is used. `category`, `notes` and every part of `copy` can be left out, but there has to be some copy.

```json
{
  "clean": false,
  "rules": {
    "name": "Own storefront",
    "version": 1
  },
  "limits": [],
  "findings": [
    {
      "part": "bullets.1",
      "sentence": "Holds 400 ml.",
      "words": "400 ml",
      "rule": "measurement",
      "message": "“400 ml” is not in the product data.",
      "suggestion": "300 ml"
    },
    {
      "part": "description.0",
      "sentence": "It keeps coffee hot for hours.",
      "words": "keeps coffee hot",
      "rule": "risk-claim",
      "message": "No row of the product data backs this claim about keeping things hot or cold."
    },
    {
      "part": "description.0",
      "sentence": "It keeps coffee hot for hours.",
      "words": "hours",
      "rule": "not-in-data",
      "message": "“hours” is not in the product data."
    }
  ]
}
```

`part` is `title`, `bullets.0` or `description.0`, counted from zero; the description is split into sentences. A part of more than 2,000 characters, and what goes beyond 12,000 in one request, is not read word by word: it comes back as one finding with the rule `too-long`. `limits` lists what is too long, too short or not allowed by the rule set. `clean` is true when both lists are empty.

## Read approved copy

`GET /api/v1/copy/{sku}` gives back the newest approved copy of a product, one entry for each rule set it was written for.

```json
{
  "sku": "M-1",
  "approved": [
    {
      "rules": "Own storefront",
      "title": "Fen Mug, stoneware, 300 ml",
      "bullets": [
        "Made of stoneware.",
        "Holds 300 ml.",
        "For every day of the week."
      ],
      "description": "The Fen Mug is made for everyday use.",
      "approvedAt": "2026-12-25T02:25:37.676Z",
      "writtenByAi": {
        "title": true,
        "bullets": true,
        "description": true
      }
    }
  ]
}
```

`writtenByAi` says for the title, the bullets and the description whether a model wrote any of it.

## Errors

| Status | Meaning |
| --- | --- |
| 400 | The request is not valid; `message` says why |
| 401 | The key is missing, wrong or revoked |
| 404 | No approved copy for this SKU in your team |
| 429 | More than 120 requests in a minute |
