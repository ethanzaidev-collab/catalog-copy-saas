"""Record the demo: drive the real app in Chrome and save every frame the browser paints, with its time.

    python record.py .data/takes/1             # the whole story
    DEMO_FAST=1 python record.py .data/takes/x # the same steps without the pauses, to try them out

The app has to run on this machine with a fresh database (docs/demo_video_script.md says how). Nothing is drawn into
the app's pages. Captions, the address of the page and the pointer, which Chrome does not paint into its frames, are
written down with their times here and put on by build.py.
"""
import asyncio, base64, json, os, re, sys, time, urllib.request
from pathlib import Path
from playwright.async_api import async_playwright

APP, MAIL, SHOP = "http://localhost:8250", "http://localhost:8253", "http://localhost:8255"
FAST = bool(os.environ.get("DEMO_FAST"))
OUT = Path(sys.argv[1]); (OUT / "frames").mkdir(parents=True, exist_ok=True)
SCALE, WIDTH, HEIGHT, STRIP = 1.25, 1536, 808, 56  # the strip with the caption goes above the page: 1920x1080 together

FURNITURE = 87  # what Chrome takes from the height of its window for itself

frames, waits, captions, places, pointer, clicks, notes = [], [], [], [], [], [], {}
now = time.time


class Person:
    """One browser window of one person."""

    def __init__(self, page, name):
        self.page, self.name, self.x, self.y, self.cdp = page, name, WIDTH * 0.6, HEIGHT * 0.55, None
        page.set_default_timeout(30_000)
        page.on("framenavigated", lambda frame: frame == page.main_frame and self.cdp and places.append({"t": now(), "who": name, "url": frame.url}))

    async def on_air(self):
        """The film shows this window from now on."""
        for other in people:
            if other.cdp:
                await other.cdp.send("Page.stopScreencast")
                await other.cdp.detach()
                other.cdp = None
        await self.page.bring_to_front()
        self.cdp = await self.page.context.new_cdp_session(self.page)

        async def keep(event):
            name = f"{len(frames):06d}.jpg"
            frames.append({"file": name, "t": now()})
            (OUT / "frames" / name).write_bytes(base64.b64decode(event["data"]))
            try:
                await self.cdp.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})
            except Exception:
                pass  # the window went off the air in the meantime

        self.cdp.on("Page.screencastFrame", lambda event: asyncio.ensure_future(keep(event)))
        await self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 95, "maxWidth": 1920, "maxHeight": 1200})
        places.append({"t": now(), "who": self.name, "url": self.page.url})
        pointer.append({"t": now(), "x": self.x, "y": self.y})

    async def move(self, x, y, seconds=0.45):
        """In an arc of small steps, slow at both ends, so the page sees a hand and not a jump."""
        steps = 2 if FAST else max(8, int(seconds * 60))
        x0, y0 = self.x, self.y
        for step in range(1, steps + 1):
            part = step / steps
            part = part * part * (3 - 2 * part)
            self.x, self.y = x0 + (x - x0) * part, y0 + (y - y0) * part
            await self.page.mouse.move(self.x, self.y)
            pointer.append({"t": now(), "x": self.x, "y": self.y})
            if not FAST:
                await asyncio.sleep(seconds / steps * 0.6)

    async def scroll_to(self, target, room=150):
        """Scrolls the way a wheel does until the target stands well inside the window."""
        box = await target.bounding_box()
        if not box or (box["y"] >= 40 and box["y"] + box["height"] <= HEIGHT - 90):
            return
        by = box["y"] - room if box["y"] < 40 or box["height"] > HEIGHT - 300 else box["y"] + box["height"] - (HEIGHT - room - 90)
        await self.page.evaluate("(by) => window.scrollBy({top: by, behavior: 'smooth'})", by)
        await self.page.wait_for_timeout(50 if FAST else 650)

    async def point(self, target, seconds=0.45, at=0.5):
        await target.wait_for()
        await self.scroll_to(target)
        # Of words that run over two lines, the first: the middle of the whole would be beside them.
        x, y, width, height = await target.evaluate("(e) => { const r = e.getClientRects()[0]; return [r.x, r.y, r.width, r.height]; }")
        await self.move(x + width * at, y + height / 2, seconds)

    async def click(self, target, seconds=0.45, at=0.5):
        await self.point(target, seconds, at)
        await rest(0.15)
        clicks.append({"t": now(), "x": self.x, "y": self.y})
        await self.page.mouse.down()
        await self.page.mouse.up()

    async def type(self, target, text):
        await self.click(target, 0.35, 0.3)
        await target.press_sequentially(text, delay=0 if FAST else 24)


people = []


def say(text):
    captions.append({"t": now(), "text": text})


async def rest(seconds):
    await asyncio.sleep(0.02 if FAST else seconds)


class model_at_work:
    """What happens in here waits for the model. build.py runs through it in `keep` seconds."""

    def __init__(self, what, keep):
        self.what, self.keep = what, keep

    async def __aenter__(self):
        self.start = now()

    async def __aexit__(self, *_):
        waits.append({"from": self.start + 0.5, "to": now() - 0.2, "keep": self.keep, "what": self.what})


def letter_to(address):
    with urllib.request.urlopen(f"{MAIL}/messages.json?to={address}") as answer:
        return re.search(r"http\S+token=\S+", json.load(answer)[0]["text"])[0]


async def sign_in_unseen(page, address, team=None, name=None):
    """For the people who are already there when the film starts."""
    await page.goto(f"{APP}/sign-in")
    await page.get_by_label("E-mail address").fill(address)
    await page.get_by_role("button", name="Send me a link").click()
    await page.get_by_text("A sign-in link is on its way").wait_for()
    await page.goto(letter_to(address))
    await page.get_by_role("button", name="Sign in to Factseam").click()
    await page.wait_for_url("**/teams")
    if team:
        await page.get_by_label("Your name").fill(name)
        await page.get_by_label("Team name").fill(team)
        await page.get_by_role("button", name="Create the team").click()
        await page.wait_for_url("**/products/import")


async def import_file(mara, file, team):
    page = mara.page
    await page.locator("#file").set_input_files(file)
    await rest(0.4)
    await mara.click(page.get_by_role("button", name="Upload and check"))
    await page.wait_for_url(re.compile(r"/import/[0-9a-f-]{36}$"))


async def story(browser):
    async def window(name):
        context = await browser.new_context(no_viewport=True, color_scheme="light", accept_downloads=True)
        person = Person(await context.new_page(), name)
        people.append(person)
        return person

    noor, operator, mara = await window("Noor"), await window("Operator"), await window("Mara")
    size = await mara.page.evaluate("[innerWidth, innerHeight, devicePixelRatio]")
    if size[0] != WIDTH or not HEIGHT <= size[1] <= HEIGHT + 4 or size[2] != SCALE:  # build.py cuts off the spare lines
        sys.exit(f"The window is {size}, not {[WIDTH, HEIGHT, SCALE]}. Change FURNITURE.")
    await sign_in_unseen(noor.page, "noor@tansyrook.example", "Tansy and Rook", "Noor Haddad")
    await sign_in_unseen(operator.page, "operator@factseam.example")
    page = mara.page
    button = lambda name, **more: page.get_by_role("button", name=name, **more)
    link = lambda name, **more: page.get_by_role("link", name=name, **more)

    # 1. What it is.
    await page.goto(APP)
    await page.wait_for_timeout(900)
    await mara.on_air()
    say("<b>Factseam</b> writes product copy in which every statement is tied to the product data")
    await rest(1.2)
    await mara.point(page.locator(".stitch", has_text="stainless steel").first, 0.6)
    await rest(1.9)

    # 2. Sign up by mail, set up a team.
    say("Sign up with a link by e-mail. The demo keeps its mail in a <b>local mailbox</b>.")
    await mara.click(link("Sign in or create an account"))
    await page.wait_for_url("**/sign-in")
    await mara.type(page.get_by_label("E-mail address"), "mara@quillmere.example")
    await mara.click(button("Send me a link"), 0.3)
    await page.get_by_text("A sign-in link is on its way").wait_for()
    await rest(0.7)
    await page.goto(MAIL)
    await rest(0.7)
    await mara.click(page.locator("article a").first, 0.5, 0.2)
    await mara.click(button("Sign in to Factseam"))
    await page.wait_for_url("**/teams")
    await mara.type(page.get_by_label("Your name"), "Mara Lind")
    await mara.type(page.get_by_label("Team name"), "Quillmere Supply")
    await mara.click(button("Create the team"), 0.3)
    await page.wait_for_url("**/products/import")
    team = page.url.split("/")[4]
    home = f"{APP}/t/{team}"

    # 3. Any CSV.
    say("Upload any product file. Columns are matched by name, and <b>rows that cannot be used are listed</b>.")
    await rest(0.5)
    await import_file(mara, "data/demo-catalog.csv", team)
    await page.get_by_text("Can be imported: 200 of 204 rows.").wait_for()
    await rest(3.0)
    await mara.click(button("Import these products"))
    await page.get_by_role("heading", name="Import finished").wait_for()
    await rest(1.0)

    # 4. The copy the shop has today, checked in code.
    say("First, the copy this shop already has: checked against its own data <b>in code, without a model</b>")
    await mara.click(link("Start a batch for these products"))
    await page.wait_for_url("**/batches/new**")
    await mara.click(page.get_by_text("Check the copy your shop has"))
    await mara.click(button(re.compile(r"^Check the copy of \d+ products$")))
    await page.wait_for_url(re.compile(r"/batches/[0-9a-f-]{36}$"))
    audit = page.url
    await button(re.compile(r"^Approve the \d+ that passed$")).wait_for()
    await rest(2.8)

    # 5. Fix one: a figure from the data, a sentence from the model, then approve.
    old = "SKI-1424"  # says 85 ml where the data says 75 ml, and "100% natural"
    row = page.get_by_role("row").filter(has_text=old)
    say("Red marks what the data does not say. <b>It cannot pass without a person.</b>")
    await mara.click(row.get_by_role("link").first)
    findings = page.get_by_role("group", name=re.compile("^Needs a look"))
    await findings.first.wait_for()
    await rest(0.6)
    await mara.point(page.locator(".stitch-broken").first, 0.5)
    await rest(2.4)
    say("A wrong figure: <b>one press</b> puts the one from the data in its place")
    await mara.point(button(re.compile("^Change to")).first)
    await rest(1.4)
    count = await findings.count()
    await mara.click(button(re.compile("^Change to")).first, 0.1)
    await page.wait_for_function("(n) => document.querySelectorAll('[role=group][aria-label^=\"Needs a look\"]').length < n", arg=count)
    await rest(1.6)
    say("An empty claim: the model writes <b>that one sentence</b> again, the rest stays word for word")
    async with model_at_work("one sentence again", 1.8):
        await mara.click(findings.first.get_by_role("button", name=re.compile("^Rewrite")))
        await page.get_by_text("One part is being written again").wait_for()
        await page.get_by_text("One part is being written again").wait_for(state="hidden", timeout=120_000)
    await rest(2.2)
    notes["old copy"] = {"sku": old, "left to look at": await findings.count(), "url": page.url}
    if await findings.count():
        # A real second reader gets the whole text again, and may object to a sentence the rules let through.
        by_reader = await findings.first.get_by_text("second reader objected").count()
        say("The <b>second reader</b> objects to another sentence. Remove it, then approve." if by_reader else "What is still marked can be <b>removed</b>. Then the copy can be approved.")
        await rest(2.2)
        while count := await findings.count():
            await mara.click(findings.first.get_by_role("button", name=re.compile("^Remove")))
            await page.wait_for_function("(n) => document.querySelectorAll('[role=group][aria-label^=\"Needs a look\"]').length < n", arg=count)
            await rest(1.0)
    await rest(0.8)
    await mara.click(button(re.compile("^Approve")))
    await page.wait_for_url(lambda url: url != notes["old copy"]["url"])

    # 6. House rules.
    say("Each team sets its own rules per channel: <b>tone, limits, words to avoid</b>")
    await mara.click(link("Rules", exact=True))
    await page.wait_for_url(re.compile("/rules$"))
    await mara.click(link("Marketplace listing", exact=True))
    await page.wait_for_url(re.compile(r"/rules/[0-9a-f-]{36}$"))
    await mara.click(page.get_by_text("Warm", exact=True))
    await mara.type(page.get_by_label("Words your brand never uses"), "premium, luxurious")
    await mara.click(button("Save the rules"))
    await page.wait_for_url(re.compile("/rules$"))
    await rest(1.4)

    # 7. New products, written by the model.
    # The offline stand-in has no second reader, and the film should not say that it has.
    checks = "code and a second reader</b> check" if os.environ.get("DEMO_MODEL") else "code</b> checks"
    say(f"New arrivals: the model writes, then <b>{checks} every sentence")
    await page.goto(f"{home}/products/import")
    await import_file(mara, "data/new-arrivals.csv", team)
    await mara.click(button("Import these products"))
    await mara.click(link("Start a batch for these products"))
    await page.wait_for_url("**/batches/new**")
    await mara.click(page.get_by_role("radio", name=re.compile("^Marketplace listing")))
    await rest(0.5)
    async with model_at_work("12 products", 3.5):
        await mara.click(button("Write copy for 12 products"))
        await page.wait_for_url(re.compile(r"/batches/[0-9a-f-]{36}$"))
        batch = page.url
        await mara.move(WIDTH * 0.72, HEIGHT * 0.3)
        await button(re.compile(r"^Approve the \d+ that passed$")).wait_for(timeout=300_000)
    await rest(3.0)

    # 8. Where a statement comes from.
    say("Every statement carries <b>the number of its row</b>. Point at it, and the thread leads there.")
    await mara.click(link("Shale Table Lamp"))
    stitches = page.locator("[data-sheet] .stitch:not(.stitch-broken)")
    await stitches.first.wait_for()
    await rest(0.6)
    many = await stitches.count()
    for index in dict.fromkeys(max(0, min(many - 1, index)) for index in (1, many // 2, many - 2)):
        await mara.point(stitches.nth(index), 0.5)
        await rest(1.4)
    say("This row hides <b>an order to the AI</b>. Product data is data, so the copy does not follow it.")
    await page.goto(batch)
    await mara.click(link("Sedge Planner 120"))
    await mara.point(page.locator(".tag-row", has_text="New task").first, 0.6)
    await rest(3.4)

    # 9. Approve, export, hand over.
    say("Approve what passed, export it as CSV, or hand it over to a shop, <b>here a stand-in</b>")
    await page.goto(batch)
    await mara.click(button(re.compile(r"^Approve the \d+ that passed$")))
    export = link(re.compile(r"^Export \d+ approved as CSV"))
    await export.wait_for()
    async with page.expect_download() as download:
        await mara.click(export)
    await (await download.value).save_as(OUT / "export.csv")
    await mara.click(button(re.compile("^Hand over")))
    await page.get_by_text(re.compile(r"^Test shop: \d+ handed over")).wait_for()
    await rest(1.2)
    await page.goto(SHOP)
    await rest(2.2)

    # 10. Credits and a payment.
    say("One credit per text. When they run out, a batch <b>stops and waits</b> instead of overspending.")
    await page.goto(f"{home}/batches/new")
    await mara.point(page.get_by_text(re.compile("will be written and the rest waits")), 0.6, 0.3)
    await rest(3.2)
    say("Upgrade on the provider's page. <b>Test mode only</b>: a live key stops the app from starting.")
    await mara.click(link("See the plans"))
    await rest(0.8)
    await mara.click(button("Upgrade to Studio"))
    await button("Pay with a card that works").wait_for()
    await rest(1.2)
    await mara.click(button("Pay with a card that works"))
    await page.get_by_text(re.compile("^Studio plan, ")).wait_for()
    await page.get_by_text(re.compile("of 1,000 credits used")).wait_for()
    await rest(2.4)

    # 11. Somebody from another team, before and after an invitation.
    await noor.page.goto(f"{APP}/teams")
    say("Noor is in another team. The address of Mara's batch <b>shows her nothing</b>.")
    await noor.on_air()
    await rest(0.4)
    await noor.page.goto(batch)
    await rest(2.4)
    say("Mara invites her as a reviewer, by address: <b>only that mailbox can accept</b>")
    await page.goto(f"{home}/members")
    await mara.on_air()
    await mara.type(page.get_by_label("E-mail address"), "noor@tansyrook.example")
    await mara.click(button("Send the invitation"))
    await page.get_by_text("Sent to noor@tansyrook.example.").wait_for()
    await rest(1.0)
    await noor.page.goto(f"{APP}/teams")
    await noor.on_air()
    await rest(0.9)
    await noor.click(noor.page.get_by_role("button", name=re.compile("^Join the team")))
    await noor.page.wait_for_url(re.compile(f"/t/{team}"))
    say("A reviewer reads, edits and approves. She <b>cannot import, write, export or pay</b>.")
    await noor.page.goto(audit)
    await noor.move(WIDTH * 0.7, HEIGHT * 0.25)
    await rest(3.0)

    # 12. Whoever runs the service.
    await operator.page.goto(f"{APP}/operator")
    say("Whoever runs the service sees plans, usage and failures, <b>never the products or the copy</b>")
    await operator.on_air()
    await rest(1.6)
    await operator.point(operator.page.get_by_role("row", name=re.compile("^Quillmere Supply")), 0.6, 0.7)
    await rest(2.6)
    notes.update({"batch": batch, "audit": audit, "team": team})


async def drawings(browser):
    """The strips with the captions, the end card and the pointer, set in the app's own typeface."""
    font = base64.b64encode(Path("node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2").read_bytes()).decode()
    style = (
        f"@font-face{{font-family:Archivo;src:url(data:font/woff2;base64,{font}) format('woff2');font-weight:100 900;font-stretch:62% 125%}}"
        "*{box-sizing:border-box;margin:0}html{background:transparent}body{font-family:Archivo;color:#172338;-webkit-font-smoothing:antialiased}"
        f"#strip{{width:{WIDTH}px;height:{STRIP}px;background:#172338;color:#c6d0e2;display:flex;align-items:center;gap:32px;padding:0 24px;font-size:21px}}"
        "#strip b{color:#fff;font-weight:640}#strip small{margin-left:auto;font-size:14px;color:#93a2bb;white-space:nowrap;text-align:right;line-height:1.35}"
        f"#card{{width:{WIDTH}px;height:{HEIGHT + STRIP}px;background:#fff;padding:0 150px;display:flex;flex-direction:column;justify-content:center}}"
        "#card h1{font-size:64px;font-weight:680;font-stretch:112%;letter-spacing:-.015em}#card .lead{font-size:25px;margin:6px 0 34px;color:#55637a}"
        "#card li{list-style:none;font-size:22px;padding:13px 0 13px 18px;border-bottom:1px solid #c3ccd9;border-left:4px solid #3049a8}#card ul{padding:0;border-top:1px solid #c3ccd9}"
        "#card .link{font-size:26px;font-weight:640;margin-top:36px}#card .small{font-size:18px;color:#55637a;margin-top:14px;line-height:1.5}"
    )
    model = os.environ.get("DEMO_MODEL", "the offline stand-in")
    card = (
        "<div id=card><h1>Factseam</h1><p class=lead>Product copy that sticks to the product data.</p><ul>"
        "<li>Every statement is tied to a row, checked in code and by a second reader</li>"
        "<li>Teams, roles and invitations, kept apart by PostgreSQL row security</li>"
        "<li>Credits that cannot be overspent, test payments, imports, exports, an API</li>"
        "<li>A blind evaluation on 110 held-out products, with its limits, in the repository</li></ul>"
        "<p class=link>github.com/ethanzaidev-collab/catalog-copy-saas</p>"
        f"<p class=small>A personal demo project on synthetic data. Recorded live; the copy was written by {model}.<br>"
        "Only the time spent waiting for the model is sped up. Mail, payments and the shop are stand-ins on the same machine.</p></div>"
    )
    context = await browser.new_context(viewport={"width": WIDTH, "height": HEIGHT + STRIP}, device_scale_factor=SCALE)
    page = await context.new_page()

    async def draw(html, file, selector):
        await page.set_content(f"<style>{style}</style>{html}")
        await page.evaluate("document.fonts.ready")
        await page.locator(selector).screenshot(path=OUT / file, omit_background=True)

    await draw(card, "card.png", "#card")
    await draw('<svg id=hand width="26" height="34" viewBox="0 0 26 34"><path d="M4 2v23.5l6-5.4 3.9 9.4 4.4-1.9-3.9-9.2h8.1z" fill="#172338" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>', "hand.png", "#hand")

    def shown(place):
        """The address without the long ids; the rest of it is as it is in the browser."""
        address = re.sub(r"^https?://", "", place["url"]).split("?")[0].rstrip("/")
        return re.sub(r"([0-9a-f]{4})[0-9a-f]{4}-[0-9a-f-]{27}", r"\1…", address)

    strips, seen = [], {}
    for t in sorted({c["t"] for c in captions} | {p["t"] for p in places}):
        text = [c["text"] for c in captions if c["t"] <= t][-1:]
        place = [p for p in places if p["t"] <= t][-1:]
        if not text or not place:
            continue
        key = (text[0], place[0]["who"], shown(place[0]))
        if key not in seen:
            seen[key] = f"strip-{len(seen):03d}.png"
            await draw(f"<div id=strip><span>{key[0]}</span><small>{key[1]}<br>{key[2]}</small></div>", seen[key], "#strip")
            if await page.evaluate("document.querySelector('#strip span').getBoundingClientRect().height > 30"):
                print("two lines:", key[0])
        if not strips or strips[-1]["file"] != seen[key]:
            strips.append({"t": t, "file": seen[key], "text": key[0]})
    return strips


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            channel="chrome", args=["--hide-scrollbars", "--force-color-profile=srgb", f"--force-device-scale-factor={SCALE}", f"--window-size={WIDTH},{HEIGHT + FURNITURE}"]
        )
        try:
            await story(browser)
        except Exception:
            for person in people:
                await person.page.screenshot(path=OUT / f"failed-{person.name}.png")
            raise
        end = now()
        frames.append({"file": frames[-1]["file"], "t": end})
        await asyncio.sleep(0.3)
        await browser.close()
        plain = await playwright.chromium.launch(channel="chrome", args=["--force-color-profile=srgb"])
        strips = await drawings(plain)
        await plain.close()
    data = {"scale": SCALE, "strip": round(STRIP * SCALE), "frames": frames, "waits": waits, "strips": strips, "pointer": pointer, "clicks": clicks, "captions": captions, "notes": notes}
    (OUT / "take.json").write_text(json.dumps(data, indent=1))
    print(len(frames), "frames,", round(end - frames[0]["t"], 1), "s;", json.dumps(notes))
    for wait in waits:
        print(f"  waited {wait['to'] - wait['from']:.1f}s for {wait['what']}")


asyncio.run(main())
