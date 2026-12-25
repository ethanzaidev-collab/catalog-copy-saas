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

  await page.getByRole("link", { name: "Write copy for these products" }).click();
  await page.getByText("Marketplace listing").click();
  await page.getByText("Warm", { exact: true }).click();
  await page.getByRole("button", { name: "Write copy for 200 products" }).click();
  await page.waitForURL(/\/batches\/[0-9a-f-]{36}$/);
  const batch = page.url();
  await expect(page.getByRole("button", { name: /^Approve the \d+ that passed$/ })).toBeVisible({ timeout: 30_000 });

  // Each flagged product: remove what the data does not say, then approve.
  await page.goto(`${batch}?show=flagged`);
  const flagged = await page.locator("tbody a").evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).href));
  expect(flagged.length).toBeGreaterThan(0);
  for (const [index, link] of flagged.entries()) {
    await page.goto(link);
    const findings = page.getByRole("region", { name: "What to look at" });
    await expect(findings).toBeVisible();
    if (index === 0) {
      await page.keyboard.press("a");
      await expect(page.getByRole("alert").filter({ hasText: /Fix the marked words|cannot/ }).or(page.getByRole("button", { name: /Approve/, disabled: true }))).toBeVisible();
    }
    while (await findings.isVisible()) {
      const version = await page.getByText(/version \d+\./).textContent();
      await findings.getByRole("button", { name: /^Remove this/ }).first().click();
      await expect(page.getByText(version!)).toBeHidden();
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

  expect(problems).toEqual([]);
});

test("a person can edit, and what they write is checked too", async ({ page }) => {
  await signIn(page, address("noor"));
  const team = await createTeam(page, "Noor Haddad", "Tansy and Rook");
  const buffer = Buffer.from("SKU;Name;Category;Material;Capacity\nM-1;Fen Mug;Drinkware;Stoneware;300 ml\n");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Write copy for these products" }).click();
  await page.getByRole("button", { name: "Write copy for 1 product" }).click();
  await expect(page.getByRole("button", { name: "Approve the 1 that passed" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Fen Mug" }).click();
  await expect(page.getByRole("button", { name: /^Edit/ })).toBeVisible();
  await expect(page.getByText("Passed the check", { exact: true })).toBeVisible({ timeout: 15_000 });

  await page.keyboard.press("e");
  await page.getByLabel("Description").fill("The Fen Mug holds 400 ml. It is waterproof.");
  await page.getByRole("button", { name: "Save and check" }).click();
  const findings = page.getByRole("region", { name: "What to look at" });
  await expect(findings).toContainText("“400 ml” is not in the product data.");
  await expect(findings).toContainText("waterproof");

  await page.keyboard.press("e");
  await page.getByLabel("Description").fill("The Fen Mug holds 300 ml.");
  await page.getByRole("button", { name: "Save and check" }).click();
  await expect(page.getByText("Passed the check", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "History" })).toContainText("Noor Haddad edited this copy");
});
