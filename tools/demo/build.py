"""Turn a take into an mp4. Time is real everywhere, except while the app waits for the model: that runs faster.

    FFMPEG=/path/to/ffmpeg python build.py .data/takes/1 docs/demo.mp4   # needs Pillow

Each picture is the frame Chrome painted at that moment, under a strip with the caption and the page's address, with
the pointer drawn where the script had it.
"""
import bisect, json, os, subprocess, sys
from pathlib import Path
from PIL import Image, ImageDraw

take, out = Path(sys.argv[1]), Path(sys.argv[2])
FPS, CARD, FADE = 30, 6.0, 0.5  # frames a second; seconds of end card; its fade
data = json.loads((take / "take.json").read_text())
frames, scale, strip_height = data["frames"], data["scale"], data["strip"]
start, end = frames[0]["t"], frames[-1]["t"]
waits = [w for w in data["waits"] if w["to"] - w["from"] > w["keep"]]


def film(t):
    """Where a moment of the recording is on the film."""
    cut = 0
    for wait in waits:
        whole = wait["to"] - wait["from"]
        cut += min(max(t - wait["from"], 0), whole) * (1 - wait["keep"] / whole)
    return t - start - cut


lay = lambda items: [(film(item["t"]), item) for item in items]
shots, strips, pointer, clicks = lay(frames[:-1]), lay(data["strips"]), lay(data["pointer"]), lay(data["clicks"])
length = film(end)
times = {id(laid): [moment for moment, _ in laid] for laid in (shots, strips, pointer)}


def latest(laid, t):
    return max(0, bisect.bisect_right(times[id(laid)], t) - 1)


pictures = {}


def picture(name, mode="RGB"):
    if name not in pictures:
        if len(pictures) > 60:
            for old in [key for key in pictures if key.startswith("frames/")][:30]:
                del pictures[old]
        pictures[name] = Image.open(take / name).convert(mode)
    return pictures[name]


def ring(canvas, x, y, age):
    """A click, seen for a third of a second."""
    size, clear = 10 + 70 * age, int(170 * (1 - age / 0.35))
    layer = Image.new("RGBA", (120, 120), (0, 0, 0, 0))
    ImageDraw.Draw(layer).ellipse([60 - size, 60 - size, 60 + size, 60 + size], outline=(48, 73, 168, clear), width=5)
    canvas.paste(layer, (int(x) - 60, int(y) - 60), layer)


def draw(t):
    canvas = Image.new("RGB", (1920, 1080), (231, 235, 241))
    canvas.paste(picture("frames/" + shots[latest(shots, t)][1]["file"]), (0, strip_height))
    index = latest(strips, t)
    began, strip = strips[index]
    now, before = picture(strip["file"]), picture(strips[max(0, index - 1)][1]["file"])
    changed = strips[max(0, index - 1)][1]["text"] != strip["text"]
    canvas.paste(Image.blend(before, now, min(1, (t - began) / 0.2)) if changed and t - began < 0.2 else now, (0, 0))
    _, hand = pointer[latest(pointer, t)]
    x, y = hand["x"] * scale, hand["y"] * scale + strip_height
    for moment, click in clicks:
        if 0 <= t - moment < 0.35:
            ring(canvas, click["x"] * scale, click["y"] * scale + strip_height, t - moment)
    arrow = picture("hand.png", "RGBA")
    canvas.paste(arrow, (round(x - 4 * scale), round(y - 2 * scale)), arrow)
    return canvas


if __name__ == "__main__":
    out.parent.mkdir(parents=True, exist_ok=True)
    encoder = subprocess.Popen(
        [os.environ.get("FFMPEG", "ffmpeg"), "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x1080", "-r", str(FPS), "-i", "-",
         "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
         "-c:v", "libx264", "-preset", "slow", "-tune", "animation", "-crf", "19", "-movflags", "+faststart", "-an", str(out)],
        stdin=subprocess.PIPE,
    )
    card, last = picture("card.png"), draw(length)
    for number in range(int((length + CARD) * FPS)):
        t = number / FPS
        image = draw(t) if t < length else Image.blend(last, card, min(1, (t - length) / FADE)) if t < length + FADE else card
        encoder.stdin.write(image.tobytes())
    encoder.stdin.close()
    if encoder.wait() != 0:
        sys.exit("ffmpeg failed")
    waited = sum(w["to"] - w["from"] for w in waits)
    print(f"recorded {end - start:.1f}s, film {length + CARD:.1f}s; {waited:.1f}s of waiting became {sum(w["keep"] for w in waits):.1f}s; {out.stat().st_size / 1e6:.1f} MB")
    for caption in data["captions"]:
        second = max(0, round(film(caption["t"])))
        print(f"  {second // 60}:{second % 60:02d}  {caption['text']}")
