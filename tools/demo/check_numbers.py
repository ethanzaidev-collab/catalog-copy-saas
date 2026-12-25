"""The numbers the demo shows, counted here from the files, without any code of the app."""
import csv, json, re
NOT_ROWS = {"SKU", "Product name", "Category", "Description", "Current title", "Current bullets", "Current description"}
needs = json.load(open("config/readiness.json"))["byCategory"]
def read(file):
    rows = list(csv.DictReader(open(file, encoding="utf-8-sig"))); good, seen = [], set()
    for r in rows:
        if not r["SKU"] or not r["Product name"] or len(r["Product name"]) > 300 or r["SKU"] in seen: continue
        seen.add(r["SKU"]); good.append(r)
    return rows, good
def lacking(r):
    details = {k: v for k, v in r.items() if k not in NOT_ROWS and v and v.strip()}
    usable = [v for v in details.values() if v.strip().lower() not in ("no", "none")]
    named = all(any(word in label.lower() for label in details for word in words) for words in needs[r["Category"].lower()].values())
    return not named or len(usable) < 3  # Marketplace listing asks for 3 bullets at least
rows, demo = read("data/demo-catalog.csv"); _, new = read("data/new-arrivals.csv")
print("demo file:", len(demo), "of", len(rows), "rows;", sum(1 for r in demo if r["Current title"]), "with shop copy")
print("little to write from:", sum(1 for r in demo if sum(1 for k, v in r.items() if k not in NOT_ROWS and v.strip()) < 2))
print("miss something:", sum(map(lacking, demo)), "of", len(demo), "|", sum(map(lacking, new)), "of", len(new), "|", sum(map(lacking, demo + new)), "of", len(demo + new))
for sku in ("SKI-1424", "LIG-1150", "STA-1329"):
    r = next(r for r in demo + new if r["SKU"] == sku)
    print(sku, {k: v for k, v in r.items() if v and k not in ("Description", "Current bullets")})
