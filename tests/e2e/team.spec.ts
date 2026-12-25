import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { address, createTeam, database, importFile, mailTo, signIn } from "./helpers";

const MUG = Buffer.from("SKU,Name,Category,Material,Capacity\nM-1,Fen Mug,Drinkware,Stoneware,300 ml\n");

test("a colleague is invited, joins, changes role and is removed", async ({ page, browser }) => {
  await signIn(page, address("owner"));
  const team = await createTeam(page, "Ada Quist", "Harrow Lane");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer: MUG });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByRole("button", { name: "Write copy for 1 product" }).click();
  await expect(page.getByRole("button", { name: "Approve the 1 that passed" })).toBeVisible({ timeout: 15_000 });
  const batch = page.url();

  const email = address("guest");
  await page.getByRole("link", { name: "Team", exact: true }).click();
  await page.getByLabel("E-mail address").fill(email);
  await page.getByRole("button", { name: "Send the invitation" }).click();
  await expect(page.getByText(`Sent to ${email}.`)).toBeVisible();
  await expect.poll(async () => (await mailTo(email)).length, { timeout: 15_000 }).toBe(1);
  expect((await mailTo(email))[0]!.text).toContain("Ada Quist would like you to join Harrow Lane as a reviewer.");

  const guest = await (await browser.newContext({ timezoneId: "Pacific/Auckland" })).newPage();
  await signIn(guest, email);
  await expect(guest.getByText("Harrow Lane invites you to join as a reviewer.")).toBeVisible();
  await guest.getByLabel("Your name").first().fill("Bo Tarn");
  await guest.getByRole("button", { name: "Join the team" }).click();
  await guest.waitForURL(`**/t/${team}`);
  // Times are shown as they are where the reader is, not where the server is.
  const time = guest.locator("tbody time").first();
  const there = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Pacific/Auckland" });
  await expect(time).toHaveText(there.format(new Date((await time.getAttribute("datetime"))!)));
  // A reviewer approves, and neither exports nor sees the plan's buttons.
  await guest.goto(batch);
  await guest.getByRole("button", { name: "Approve the 1 that passed" }).click();
  await expect(guest.getByText("Approved", { exact: true }).last()).toBeVisible();
  await expect(guest.getByRole("link", { name: /^Export/ })).toHaveCount(0);
  await guest.goto(`/t/${team}/usage`);
  await expect(guest.getByText("Only an owner can change the plan.")).toBeVisible();

  await page.reload();
  await page.getByLabel("Role of Bo Tarn").selectOption("editor");
  await expect.poll(async () => database("select role from app.memberships m join auth.\"user\" u on u.id = m.user_id where u.email = $1", [email])).toEqual([{ role: "editor" }]);
  await guest.goto(batch);
  await expect(guest.getByRole("link", { name: "Export 1 approved as CSV" })).toBeVisible();

  // The only owner stays the owner.
  await page.getByLabel("Role of Ada Quist").selectOption("reviewer");
  await expect(page.getByRole("alert").filter({ hasText: "A team needs an owner." })).toBeVisible();

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove Bo Tarn" }).click();
  await expect(page.getByText("Bo Tarn")).toHaveCount(0);
  expect((await guest.goto(batch))!.status()).toBe(404);
});

test("a program uses a key; then the team takes its data along and is gone", async ({ page, request }) => {
  await signIn(page, address("leaver"));
  const team = await createTeam(page, "Cleo Marsh", "Pell and Daughter");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer: MUG });
  await page.getByRole("button", { name: "Import these products" }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();

  await page.goto(`/t/${team}/members`);
  await page.getByLabel("Name of a new key").fill("Shop import");
  await page.getByRole("button", { name: "Make a key" }).click();
  const key = await page.locator("code").innerText();
  const check = (authorization: string) =>
    request.post("/api/v1/check", { headers: { authorization }, data: { rules: "Own storefront", product: { name: "Fen Mug", attributes: { Material: "Stoneware" } }, copy: { title: "Fen Mug", bullets: ["Made of oak."] } } });
  const answer = await check(`Bearer ${key}`);
  expect(answer.status()).toBe(200);
  expect(await answer.json()).toMatchObject({ clean: false, findings: [{ part: "bullets.0", words: "oak" }] });
  expect((await check("Bearer nothing")).status()).toBe(401);
  await page.reload();
  await expect(page.getByText(key)).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download everything" }).click()]);
  const data = JSON.parse(readFileSync(await download.path(), "utf8")) as { team: { name: string }; products: { sku: string }[] };
  expect(data.team.name).toBe("Pell and Daughter");
  expect(data.products.map((product) => product.sku)).toEqual(["M-1"]);

  await page.getByRole("button", { name: "Delete the team and all its data" }).click();
  await page.getByLabel("Write the name of the team to go on").fill("Pell");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "exactly as it is here" })).toBeVisible();
  await page.getByLabel("Write the name of the team to go on").fill("Pell and Daughter");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await page.waitForURL("**/teams");
  expect((await page.goto(`/t/${team}`))!.status()).toBe(404);
  expect((await check(`Bearer ${key}`)).status()).toBe(401);
  expect(await database("select 1 from app.teams where slug = $1", [team])).toEqual([]);
});

test("the operator sees how the service is doing and can start failed work again; nobody else finds the page", async ({ page, browser }) => {
  await signIn(page, address("curious"));
  const team = await createTeam(page, "Dario Fenn", "Kestrel Yard");
  await importFile(page, team, { name: "one.csv", mimeType: "text/csv", buffer: MUG });
  await page.getByRole("button", { name: "Import these products" }).click();
  await page.getByRole("link", { name: "Start a batch for these products" }).click();
  await page.getByRole("button", { name: "Write copy for 1 product" }).click();
  await expect(page.getByRole("button", { name: "Approve the 1 that passed" })).toBeVisible({ timeout: 15_000 });
  const batchId = page.url().split("/").at(-1)!;
  // What is left when every attempt has failed.
  await database("delete from app.drafts where item_id in (select id from app.items where batch_id = $1)", [batchId]);
  await database("update app.items set status = 'failed', latest_version = 0, findings = '{}', error = 'The copy could not be written after several attempts. Try again later.' where batch_id = $1", [batchId]);

  expect((await page.goto("/operator"))!.status()).toBe(404);

  const operator = await (await browser.newContext()).newPage();
  expect((await operator.goto("/operator"))!.url()).toContain("/sign-in");
  await signIn(operator, "operator@factseam.example");
  await operator.goto("/operator");
  await expect(operator.getByRole("row", { name: /^Kestrel Yard Free/ })).toBeVisible();
  await expect(operator.locator("body")).not.toContainText(/Fen Mug|Dario/);
  await operator.getByRole("listitem").filter({ hasText: "Kestrel Yard" }).getByRole("button", { name: "Write them again" }).click();
  await expect(operator.getByRole("listitem").filter({ hasText: "Kestrel Yard" })).toHaveCount(0);

  await page.goto(`/t/${team}/batches/${batchId}`);
  await expect(page.getByRole("button", { name: "Approve the 1 that passed" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Record" }).click();
  await expect(page.getByText(/again/).first()).toBeVisible();
});
