import { expect, test } from "@playwright/test";
import { parse } from "csv-parse/sync";
import { readFileSync } from "node:fs";
import { address, createTeam, importFile, signIn } from "./helpers";

test("from sign-up to the exported file", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));

  await signIn(page, address("mara"));
  const team = await createTeam(page, "Mara Lind", "Quillmere Supply");

  await importFile(page, team, "data/demo-catalog.csv");
  await expect(page.getByText("Can be imported: 200 of 204 rows.")).toBeVisible();
  await expect(page.getByText("DRI-1020 has no name.")).toBeVisible();
  await page.getByRole("button", { name: "Import these products" }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  // The team's own rules first: a warmer tone, and a word it does not want to see.
  await page.getByRole("link", { name: "Rules" }).click();
  await page.getByRole("link", { name: "Marketplace listing" }).click();
  await page.getByText("Warm", { exact: true }).click();
  await page.getByLabel("Words your brand never uses").fill("premium");
  await page.getByRole("button", { name: "Save the rules" }).click();
  await expect(page.getByText("Version 2, saved by Mara Lind")).toBeVisible();

  await page.getByRole("link", { name: "Batches" }).click();
  await page.getByRole("link", { name: "Start a batch" }).click();
  await page.getByRole("radio", { name: /^Marketplace listing/ }).check();
  await page.getByRole("button", { name: "Write copy for 200 products" }).click();
  await page.waitForURL(/\/batches\/[0-9a-f-]{36}$/);
  const batch = page.url();

  // The free plan has 150 credits. The batch stops there and goes on by itself once there are more.
  await expect(page.getByText("The credits of this period are used up. 50 products wait.")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "See the plans" }).click();
  await expect(page.getByText("150 of 150 credits used, 0 left")).toBeVisible();
  await page.getByRole("button", { name: "Upgrade to Studio" }).click();
  await page.getByRole("button", { name: "Pay with a card that is declined" }).click();
  await expect(page.getByRole("alert")).toHaveText("The card was declined. Nothing was paid.");
  await page.getByRole("button", { name: "Pay with a card that works" }).click();
  await expect(page.getByText(/^Studio plan, /)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("50 of 1,000 credits used, 950 left")).toBeVisible({ timeout: 15_000 });
  await page.goto(batch);
  await expect(page.getByRole("button", { name: /^Approve the \d+ that passed$/ })).toBeVisible({ timeout: 30_000 });

  // Each flagged product: remove what the data does not say, then approve.
  await page.goto(`${batch}?show=flagged`);
  const flagged = await page.locator("tbody a").evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).href));
  expect(flagged.length).toBeGreaterThan(0);
  for (const [index, link] of flagged.entries()) {
    await page.goto(link);
    const findings = page.getByRole("group", { name: /^Needs a look/ });
    await expect(findings.first()).toBeVisible();
    if (index === 0) {
      await page.keyboard.press("a");
      const refused = page.getByRole("alert").filter({ hasText: "Fix the marked words" });
      await expect(refused.or(page.getByRole("button", { name: /^Approve/, disabled: true }))).toBeVisible();
    }
    while ((await findings.count()) > 0) {
      const before = await findings.count();
      await findings.first().getByRole("button", { name: /^Remove/ }).click();
      await expect(findings).toHaveCount(before - 1);
    }
    await expect(page.getByText("Passed the check", { exact: true })).toBeVisible();
    await page.keyboard.press("a");
    // Approving moves on to the next product by itself.
    await page.waitForURL((url) => url.href !== link);
  }

  await page.goto(batch);
  await page.getByRole("button", { name: /^Approve the \d+ that passed$/ }).click();
  const exportLink = page.getByRole("link", { name: "Export 200 approved as CSV" });
  await expect(exportLink).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), exportLink.click()]);
  const rows = parse(readFileSync(await download.path()), { bom: true, columns: true }) as Record<string, string>[];
  expect(rows).toHaveLength(200);
  expect(Math.max(...rows.map((row) => row.Title!.length))).toBeLessThanOrEqual(60);
  for (const row of rows) expect(Object.values(row).join(" ")).not.toMatch(/waterproof to|best seller|customers love|Rated 4\.9|FDA|cheap-goods/i);

  await page.getByRole("button", { name: "Hand over 200 approved" }).click();
  await expect(page.getByText("Test shop: 200 handed over.")).toBeVisible({ timeout: 30_000 });
  const listings = (await (await fetch("http://127.0.0.1:8255/listings.json")).json()) as Record<string, { title: string; times: number }>;
  expect(rows.map((row) => [listings[row.SKU!]?.title, listings[row.SKU!]?.times])).toEqual(rows.map((row) => [row.Title, 1]));

  expect(problems).toEqual([]);
});

test("a person can edit, and what they write is checked too", async ({ page }) => {
  await signIn(page, address("noor"));
  const team = await createTeam(page, "Noor Haddad", "Tansy and Rook");
  const buffer = Buffer.from("SKU;Name;Category;Material;Capacity\nM-1;Fen Mug;Drinkware;Stoneware;300 ml\n");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByRole("button", { name: "Write copy for 1 product" }).click();
  await expect(page.getByRole("button", { name: "Approve the 1 that passed" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Fen Mug" }).click();
  await expect(page.getByRole("button", { name: /^Edit/ })).toBeVisible();
  await expect(page.getByText("Passed the check", { exact: true })).toBeVisible({ timeout: 15_000 });

  await page.keyboard.press("e");
  await page.getByLabel("Description").fill("The Fen Mug holds 400 ml. It is waterproof.");
  await page.getByRole("button", { name: "Save and check" }).click();
  const findings = page.getByRole("group", { name: /^Needs a look/ });
  await expect(findings.first()).toContainText("“400 ml” is not in the product data.");
  await expect(findings.last()).toContainText("waterproof");

  // One press puts the figure from the data in its place; the other claim turns out to be true.
  await findings.first().getByRole("button", { name: "Change to “300 ml”" }).click();
  await expect(findings).toHaveCount(1);
  await findings.getByRole("button", { name: "It is true" }).click();
  await page.getByLabel("Row").fill("Water resistance");
  await page.getByLabel("How do you know?").fill("Test report of the supplier");
  await page.getByRole("button", { name: "Add it to the product data" }).click();
  await expect(page.getByText("Passed the check", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Product data" })).toContainText("Confirmed by Noor Haddad: Test report of the supplier");

  // A new wording for one bullet, from the background worker.
  const bullet = page.getByRole("region", { name: "Copy", exact: true }).getByRole("listitem").filter({ hasText: "Made of" }).first();
  await bullet.hover();
  await bullet.getByRole("button", { name: "Rewrite this bullet" }).click();
  await expect(page.getByRole("region", { name: "History" })).toContainText("version 4", { timeout: 15_000 });
  await expect(page.getByRole("region", { name: "History" })).toContainText("Noor Haddad edited this copy, version 3");

  await page.getByText("What changed").first().click();
  await expect(page.getByRole("region", { name: "History" }).locator("del").first()).toBeVisible();
  await page.getByRole("link", { name: "Record" }).click();
  await expect(page.getByText("Confirmed for M-1: Water resistance, waterproof. Known from: Test report of the supplier")).toBeVisible();
});

test("the copy a shop already has is checked, sampled and exported", async ({ page }) => {
  await signIn(page, address("ines"));
  const team = await createTeam(page, "Ines Falk", "Tansy and Rook");
  const lines = ["SKU,Name,Category,Material,Capacity,Color,Current title,Current bullets,Current description"];
  const shop = (sku: string, text: string) => `${sku},Fen Mug,Drinkware,Stoneware,300 ml,Sand,Fen Mug,Made of stoneware | Holds 300 ml | Color: Sand,${text}`;
  lines.push(shop("M-1", "<p>A simple mug for every day.</p>"), shop("M-2", "<p>It will last for a long time.</p>"), shop("M-3", "<p>For coffee in the morning.</p>"));
  await importFile(page, team, { name: "shop.csv", mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByText("Check the copy your shop has").click();
  await page.getByRole("button", { name: "Check the copy of 3 products" }).click();
  await expect(page.getByRole("button", { name: "Approve the 2 that passed" })).toBeVisible({ timeout: 15_000 });
  const batch = page.url();
  await expect(page.getByRole("row", { name: /M-2/ })).toContainText("last");

  // A sample of what passed: one text is fine, in the other a person sees something the check does not.
  await page.getByRole("link", { name: "Read a sample" }).click();
  await page.getByRole("button", { name: "Draw a random sample" }).click();
  await page.getByRole("button", { name: "Nothing wrong, next" }).click();
  await expect(page.getByText("2 of 2")).toBeVisible();
  await page.getByRole("group", { name: "Description" }).getByRole("checkbox").check();
  await page.getByLabel("What is wrong with it?").fill("We do not say when to use it");
  await page.getByRole("button", { name: "Send it back to review, next" }).click();
  await expect(page.getByText(/^2 read, 1 with something the check had missed\./)).toBeVisible();

  await page.goto(batch);
  await page.getByRole("button", { name: "Approve the 1 that passed" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Google product file" }).click()]);
  const feed = readFileSync(await download.path(), "utf8").trimEnd().split("\n");
  expect(feed).toHaveLength(2);
  expect(feed[1]).not.toContain("trained_algorithmic_media");
});
