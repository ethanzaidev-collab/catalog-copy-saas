import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { e2eDatabase } from "../support/test-env";

export const address = (name: string) => `${name}-${randomUUID().slice(0, 8)}@shop.example`;

export async function mailTo(email: string): Promise<{ text: string }[]> {
  const response = await fetch(`http://localhost:8258/messages.json?to=${encodeURIComponent(email)}`);
  return (await response.json()) as { text: string }[];
}

export async function askForLink(page: Page, email: string): Promise<string> {
  await page.goto("/sign-in");
  await page.getByLabel("E-mail address").fill(email);
  await page.getByRole("button", { name: "Send me a link" }).click();
  await expect(page.getByText("A sign-in link is on its way")).toBeVisible();
  const [mail] = await mailTo(email);
  return /http\S+token=\S+/.exec(mail!.text)![0];
}

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto(await askForLink(page, email));
  await page.getByRole("button", { name: "Sign in to Factseam" }).click();
  await page.waitForURL("**/teams");
}

export async function createTeam(page: Page, person: string, team: string): Promise<string> {
  await page.getByLabel("Your name").fill(person);
  await page.getByLabel("Team name").fill(team);
  await page.getByRole("button", { name: "Create the team" }).click();
  await page.waitForURL("**/products/import");
  return /\/t\/([^/]+)\//.exec(page.url())![1]!;
}

export async function importFile(page: Page, team: string, file: string | { name: string; mimeType: string; buffer: Buffer }): Promise<string> {
  await page.goto(`/t/${team}/products/import`);
  await page.locator("#file").setInputFiles(file);
  await page.getByRole("button", { name: "Upload and check" }).click();
  await page.waitForURL(/\/import\/[0-9a-f-]{36}$/);
  return page.url().split("/").at(-1)!;
}

/** Looks into the running app's database as its administrator. */
export async function database<Row extends object>(text: string, values: unknown[] = []): Promise<Row[]> {
  const client = new Client({ connectionString: e2eDatabase() });
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** Every address of a team, read from the source tree: a new page or route is tested without anybody adding it here. */
export const teamPaths = readdirSync("src/app/t", { recursive: true, encoding: "utf8" })
  .filter((file) => /(?:page\.tsx|route\.ts)$/.test(file))
  .map((file) => `/t/${path.dirname(file).split(path.sep).join("/")}`);

interface Mine {
  context: BrowserContext;
  ids: Record<string, string>;
}

export async function setUp(browser: Browser): Promise<Mine> {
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

export const fill = (template: string, ids: Record<string, string>) =>
  template.replace(/\[(\w+)\]/g, (_, name: string) => {
    if (!ids[name]) throw new Error(`no value for [${name}] in ${template}`);
    return ids[name];
  });
