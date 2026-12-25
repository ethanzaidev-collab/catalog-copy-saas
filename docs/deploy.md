# Running the container image

`Dockerfile` builds one image for the web app, the worker and the migrations. `deploy/compose.yaml` starts them with PostgreSQL 17.

```bash
npm run deploy:env    # writes deploy/.env with random secrets
docker compose -f deploy/compose.yaml --profile demo up -d --build
```

The profile `demo` adds the stand-ins for mail, payments and the shop, and everything is where `npm run dev` puts it, so stop that first. Remove it all, data included, with:

```bash
docker compose -f deploy/compose.yaml --profile demo down -v
```

## What the setup takes care of

- The migrations run first, in a container of their own. It is the only one that gets the database administrator's password.
- PostgreSQL is on a network without a way in or out, and publishes no port.
- The app's containers run as an ordinary user, with a read-only file system and no Linux capabilities.
- Every published port is bound to 127.0.0.1.
- On `docker compose stop` the worker finishes what it is writing. If it is killed instead, its jobs go to the next worker after about a minute.

## Before it faces the internet

This has not been done with this project, so treat it as a list and not as a recipe.

1. Leave the profile `demo` out. The stand-ins have no protection of their own: whoever reaches the mailbox can sign in as anybody.
2. Put a reverse proxy with TLS in front of port 8250 and set `APP_URL` to the public https address. Session cookies are then marked as secure.
3. Set `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM` to a mail server that accepts mail from these containers. The app sends without a password, so it needs a relay that knows them.
4. Set `STRIPE_SECRET_KEY` (test mode; a live key stops the app) and the signing secret of your webhook endpoint in `STRIPE_WEBHOOK_SECRET`.
5. Back up the volume `catalog-copy-saas-deploy-pgdata`. Nothing here does that for you.

## More than one worker

```bash
docker compose -f deploy/compose.yaml --profile demo up -d --scale worker=2
```

PostgreSQL hands out the jobs, so workers do not get in each other's way. Each worker writes eight products at a time, at most six of them for the same team.
