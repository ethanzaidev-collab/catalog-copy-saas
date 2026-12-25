import { expect, test } from "@playwright/test";
import { address, createTeam, fill, importFile, setUp, signIn, teamPaths } from "./helpers";

test("on a phone nothing runs off the side, on any page", async ({ browser }) => {
  const mine = await setUp(browser);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await mine.context.storageState(), isMobile: true, hasTouch: true });
  const page = await phone.newPage();
  for (const template of [...teamPaths.filter((path) => !/export$|progress$/.test(path)), "/teams", "/sign-in", "/"]) {
    await page.goto(fill(template, mine.ids));
    const cut = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("main *")]
        .filter((element) => element.scrollWidth > element.clientWidth + 1 && (element === document.documentElement || /auto|scroll/.test(getComputedStyle(element).overflowX)))
        .map((element) => element.outerHTML.slice(0, 120)),
    );
    expect(cut, template).toEqual([]);
  }
});

test("a thread runs from a statement to its row, and a claim nothing backs has a loose end", async ({ page }) => {
  await signIn(page, address("threads"));
  const team = await createTeam(page, "Ines Falk", "Tansy and Rook");
  const buffer = Buffer.from("SKU,Name,Category,Material,Capacity,Current title,Current description\nM-1,Fen Mug,Drinkware,Stoneware,300 ml,Fen Mug,Holds 300 ml. Fully waterproof.\n");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByText("Check the copy your shop has").click();
  await page.getByRole("button", { name: "Check the copy of 1 product" }).click();
  await expect(page.getByText("waterproof")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Fen Mug" }).click();

  const threads = page.locator("svg.threads path");
  await expect(threads).toHaveCount(1);
  await expect(threads).toHaveClass("loose");
  const statement = page.getByRole("region", { name: "Copy", exact: true }).locator(".stitch", { hasText: "300 ml" });
  await statement.hover();
  await expect(page.locator("svg.threads path:not(.loose)")).toHaveCount(1);

  // It begins at the edge of the row for the capacity and ends under the words.
  const line = (await page.locator("svg.threads path:not(.loose)").boundingBox())!;
  const row = (await page.locator(".tag-row", { hasText: "Capacity" }).boundingBox())!;
  const words = (await statement.boundingBox())!;
  expect(Math.abs(line.x - (row.x + row.width))).toBeLessThan(5);
  expect(Math.abs(line.x + line.width - words.x)).toBeLessThan(5);
  expect(line.y).toBeLessThan(Math.max(row.y + row.height, words.y + words.height) + 3);
});
