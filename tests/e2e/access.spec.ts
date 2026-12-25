import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { address, askForLink, createTeam, database, importFile, mailTo, signIn } from "./helpers";

/** Every address of a team, read from the source tree: a new page or route is tested without anybody adding it here. */
const teamPaths = readdirSync("src/app/t", { recursive: true, encoding: "utf8" })
  .filter((file) => /(?:page\.tsx|route\.ts)$/.test(file))
  .map((file) => `/t/${path.dirname(file).split(path.sep).join("/")}`);

interface Mine {
  context: BrowserContext;
  ids: Record<string, string>;
}

async function setUp(browser: Browser): Promise<Mine> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, address("owner"));
  const team = await createTeam(page, "Owner", "Secret Garden Tools");
  const buffer = Buffer.from("SKU,Name,Category,Material\nS-1,Hidden Trowel,Garden,Steel\n");
  const importId = await importFile(page, team, { name: "secret.csv", mimeType: "text/csv", buffer });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByRole("button", { name: "Write copy for 1 product" }).click();
  await page.waitForURL(/\/batches\/[0-9a-f-]{36}$/);
  const batchId = page.url().split("/").at(-1)!;
  await page.getByRole("button", { name: "Approve the 1 that passed" }).click({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Export 1 approved as CSV" })).toBeVisible();
  const itemId = (await page.getByRole("link", { name: "Hidden Trowel" }).getAttribute("href"))!.split("/").at(-1)!;
  await page.goto(`/t/${team}/rules`);
  const rulesetId = (await page.getByRole("link", { name: "Own storefront" }).getAttribute("href"))!.split("/").at(-1)!;
  return { context, ids: { team, importId, batchId, itemId, rulesetId } };
}

const fill = (template: string, ids: Record<string, string>) =>
  template.replace(/\[(\w+)\]/g, (_, name: string) => {
    if (!ids[name]) throw new Error(`no value for [${name}] in ${template}`);
    return ids[name];
  });

test("another team's addresses give nothing away", async ({ browser }) => {
  const mine = await setUp(browser);
  expect(teamPaths.length).toBeGreaterThan(15);

  const outsider = await browser.newContext();
  const page = await outsider.newPage();
  await signIn(page, address("outsider"));
  const ownTeam = await createTeam(page, "Outsider", "Curious Neighbours");
  const stranger = await browser.newContext();

  for (const template of teamPaths) {
    const url = fill(template, mine.ids);
    const own = await mine.context.request.get(url, { maxRedirects: 0 });
    expect(own.status(), `the owner opens ${template}`).toBe(200);

    const other = await outsider.request.get(url, { maxRedirects: 0 });
    expect(other.status(), `another team opens ${template}`).toBe(404);
    expect(await other.text()).not.toMatch(/Secret Garden|Hidden Trowel|S-1/);

    if (/\[(?!team)/.test(template)) {
      const crossed = await outsider.request.get(fill(template, { ...mine.ids, team: ownTeam }), { maxRedirects: 0 });
      expect(crossed.status(), `their ids through one's own team, ${template}`).toBe(404);
      expect(await crossed.text()).not.toMatch(/Secret Garden|Hidden Trowel/);
    }

    const signedOut = await stranger.request.get(url, { maxRedirects: 0 });
    expect([307, 401], `signed out, ${template}`).toContain(signedOut.status());
    expect(await signedOut.text()).not.toMatch(/Secret Garden|Hidden Trowel/);
  }
});

test("no address breaks the server, whatever is put into it", async ({ browser }) => {
  const mine = await setUp(browser);
  const { request } = mine.context;
  // Every parameter the source reads, so that a new one is tried as well.
  const source = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((file) => /(?:page\.tsx|route\.ts)$/.test(file)).map((file) => readFileSync(path.join("src/app", file), "utf8")).join("\n");
  const names = new Set([...source.matchAll(/\{([^{}]*)\} = await searchParams/g)].flatMap((match) => match[1]!.split(",").map((part) => part.split(":")[0]!.trim())));
  for (const [, name] of source.matchAll(/(?:query\.get\("|searchParams\.get\("|query\.)(\w+)/g)) if (name !== "get") names.add(name!);
  expect([...names].sort()).toEqual(["before", "format", "import", "link", "page", "paid", "rules", "search", "show", "token"]);

  const values = ["", "%00", "a%00b", "%ED%A0%80", "%", "'", "%25_%5C", "constructor", "__proto__", "-1", "1e9", "NaN", "99999999999999999999", "<script>alert(1)</script>", "a".repeat(4000), "x&NAME=y", "../../x"];
  const own = fill("/t/[team]", mine.ids);
  for (const template of [...teamPaths, "/sign-in", "/sign-in/confirm", "/teams", "/operator"]) {
    const url = fill(template, mine.ids);
    for (const value of values) {
      const query = [...names].map((name) => `${name}=${value.replace("NAME", name)}`).join("&");
      const answer = await request.get(`${url}?${query}`, { maxRedirects: 0 });
      expect(answer.status(), `${template} with ${value.slice(0, 40)}`).toBeLessThan(500);
      expect(await answer.text()).not.toContain("<script>alert(1)");
    }
  }
  for (const template of teamPaths.filter((item) => /\[(?!team)/.test(item))) {
    for (const value of ["%00", "constructor", "'", "%25", "a".repeat(2000), "..%2F..%2Fx", "00000000-0000-0000-0000-000000000000"]) {
      const answer = await request.get(template.replace("/t/[team]", own).replace(/\[\w+\]/g, value), { maxRedirects: 0 });
      expect([400, 404], `${template} for ${value.slice(0, 40)}`).toContain(answer.status());
    }
  }
});

test("a sign-in link works once, and only when the button is pressed", async ({ page, browser }) => {
  const email = address("once");
  const link = await askForLink(page, email);
  // A mail scanner opens it first, twice.
  const scanner = await browser.newContext();
  for (let i = 0; i < 2; i++) expect((await scanner.request.get(link)).status()).toBe(200);

  await page.goto(link);
  await page.getByRole("button", { name: "Sign in to Factseam" }).click();
  await page.waitForURL("**/teams");

  const second = await (await browser.newContext()).newPage();
  await second.goto(link);
  await second.getByRole("button", { name: "Sign in to Factseam" }).click();
  await expect(second.getByText("This link was already used or has expired.")).toBeVisible();
  await second.goto("/teams");
  await expect(second).toHaveURL(/\/sign-in$/);
});

test("an old link signs nobody in, and a copy of the token table is worth nothing", async ({ page }) => {
  const email = address("late");
  const link = await askForLink(page, email);
  const token = new URL(link).searchParams.get("token")!;
  const rows = await database<{ identifier: string; value: string }>("select identifier, value from auth.verification where value like $1", [`%${email}%`]);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(token);

  const [expiry] = await database<{ minutes: number }>(
    `select extract(epoch from "expiresAt" - now()) / 60 as minutes from auth.verification where value like $1`,
    [`%${email}%`],
  );
  expect(Number(expiry!.minutes)).toBeLessThanOrEqual(10);
  await database(`update auth.verification set "expiresAt" = now() - interval '1 second' where value like $1`, [`%${email}%`]);
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in to Factseam" }).click();
  await expect(page.getByText("This link was already used or has expired.")).toBeVisible();
});

test("an invented token signs nobody in", async ({ page }) => {
  for (const token of ["", "x", "A".repeat(32), "../../teams", "A".repeat(5000)]) {
    await page.goto(`/sign-in/confirm?token=${encodeURIComponent(token)}`);
    await page.getByRole("button", { name: "Sign in to Factseam" }).click();
    await expect(page.getByText("This link was already used or has expired.")).toBeVisible();
  }
});

test("the form answers the same for a known and an unknown address, and stops a flood", async ({ page }) => {
  const known = address("known");
  await signIn(page, known);
  await page.context().clearCookies();
  const answers: string[] = [];
  for (const email of [known, address("unknown")]) {
    await askForLink(page, email);
    answers.push((await page.getByRole("status").innerText()).replace(email, "ADDRESS"));
  }
  expect(answers[0]).toBe(answers[1]);

  const flooded = address("flood");
  for (let i = 0; i < 5; i++) await askForLink(page, flooded);
  await page.goto("/sign-in");
  await page.getByLabel("E-mail address").fill(flooded);
  await page.getByRole("button", { name: "Send me a link" }).click();
  await expect(page.getByText("Too many links were requested for this address.")).toBeVisible();
  expect(await mailTo(flooded)).toHaveLength(5);
});

test("signing out ends the session on the server, not only in the browser", async ({ page, browser }) => {
  await signIn(page, address("leaver"));
  const stolen = await page.context().cookies();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/8257\/$/);
  const thief = await browser.newContext();
  await thief.addCookies(stolen);
  expect((await thief.request.get("/teams", { maxRedirects: 0 })).status()).toBe(307);
});

test("the session cookie is out of reach for scripts and other sites", async ({ page }) => {
  await signIn(page, address("cookie"));
  const cookies = await page.context().cookies();
  const session = cookies.find((cookie) => cookie.name.includes("session_token"));
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax" });
});

test("the sign-in library's own endpoints are not reachable", async ({ request }) => {
  for (const [method, url] of [
    ["GET", "/api/auth/ok"],
    ["GET", "/api/auth/get-session"],
    ["POST", "/api/auth/sign-up/email"],
    ["POST", "/api/auth/sign-in/email"],
    ["POST", "/api/auth/sign-in/magic-link"],
    ["GET", "/api/auth/magic-link/verify?token=x"],
  ] as const) {
    expect((await request.fetch(url, { method, data: method === "POST" ? {} : undefined })).status(), url).toBe(404);
  }
});

test("another site cannot press our buttons", async ({ page }) => {
  await signIn(page, address("csrf"));
  // The id of the real "Sign out" action, as an attacker could read it from their own copy of the page.
  const action = /\$ACTION_ID_([0-9a-f]{20,})/.exec(await (await page.request.get("/teams")).text())?.[1];
  expect(action).toBeTruthy();
  const press = (origin: string) =>
    page.request.post("/teams", {
      headers: { Origin: origin, "Next-Action": action!, "Content-Type": "text/plain;charset=UTF-8" },
      data: "[]",
      maxRedirects: 0,
    });
  const signedIn = async () => (await page.request.get("/teams", { maxRedirects: 0 })).status() === 200;

  expect((await press("http://evil.example")).status()).toBeGreaterThanOrEqual(400);
  expect(await signedIn()).toBe(true);
  // The same request from our own page does sign out, so the refusal above was about the origin.
  await press("http://localhost:8257");
  expect(await signedIn()).toBe(false);
});

test("pages carry the security headers", async ({ request }) => {
  const headers = (await request.get("/")).headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'(?:;|$)/);
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["content-security-policy"]).not.toContain("unsafe");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("same-origin");
  expect(headers["x-powered-by"]).toBeUndefined();
});

test("nothing secret is in what the browser downloads", () => {
  const files = readdirSync(".next/static", { recursive: true, encoding: "utf8" }).filter((file) => /\.(?:js|css|json|map|html)$/.test(file));
  expect(files.length).toBeGreaterThan(3);
  for (const file of files) {
    const text = readFileSync(path.join(".next/static", file), "utf8");
    expect(text, file).not.toMatch(/postgres(?:ql)?:\/\/|factseam_app|BETTER_AUTH_SECRET|DATABASE_URL|API_KEY|sk_test_|set_config/);
  }
});
