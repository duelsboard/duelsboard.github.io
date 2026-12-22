import json, pathlib

BASE = pathlib.Path(__file__).resolve().parent
data = json.loads((BASE / "ground-truth.json").read_text(encoding="utf-8"))
tpl = (BASE / "viewer.template.html").read_text(encoding="utf-8")


def load(name):
    """Read an optional JSON artifact next to build.py; None when absent."""
    p = BASE / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def emb(x):
    """Pretty JSON, UTF-8 kept as-is; escape any "</" so it can't close the script tag.

    None becomes the JSON literal null, so a missing detector/diff artifact embeds as
    `null` and the viewer degrades gracefully (inert overlay) instead of leaving a
    `__..._DATA__` token behind.
    """
    return json.dumps(x, ensure_ascii=False, indent=1).replace("</", "<\\/")


# Optional overlay artifacts (report section 5): detector.json + gt-diff.json embed beside the
# GT block; when a file is absent we still substitute the token with null so the built
# page stays self-contained and free of leftover placeholders.
det, diff = load("detector.json"), load("gt-diff.json")

html = (
    tpl.replace("__GT_DATA__", emb(data))
       .replace("__DET_DATA__", emb(det))
       .replace("__DIFF_DATA__", emb(diff))
)
(BASE / "viewer.html").write_text(html, encoding="utf-8")
print(
    "built viewer.html:", len(html), "chars; embedded",
    len(data["events"]), "events;",
    "det", ("yes" if det else "null"), "/ diff", ("yes" if diff else "null"),
)
