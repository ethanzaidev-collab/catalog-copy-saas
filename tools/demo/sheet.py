"""Stills from a take on one sheet, to look at before encoding: python sheet.py .data/takes/1 [seconds between stills]"""
import sys
from PIL import ImageDraw, Image

every = float(sys.argv[2]) if len(sys.argv) > 2 else 3
sys.argv = [sys.argv[0], sys.argv[1], "none"]
from build import draw, length, take  # noqa: E402 - build reads the take named on the command line

moments = [i * every for i in range(int(length / every) + 1)]
for page in range(0, len(moments), 12):
    sheet = Image.new("RGB", (3 * 800, 4 * 450), "white")
    for i, t in enumerate(moments[page : page + 12]):
        still = draw(t).resize((800, 450))
        ImageDraw.Draw(still).text((4, 434), f"{t:.1f}s", fill=(185, 42, 23))
        sheet.paste(still, (i % 3 * 800, i // 3 * 450))
    sheet.save(take / f"sheet-{page // 12 + 1}.jpg", quality=85)
print(f"{len(moments)} stills, {length:.1f}s without the end card")
