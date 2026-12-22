import json, pathlib

BASE = pathlib.Path(__file__).resolve().parent
data = json.loads((BASE / "ground-truth.json").read_text(encoding="utf-8"))
tpl = (BASE / "viewer.template.html").read_text(encoding="utf-8")

# Pretty JSON, UTF-8 kept as-is; escape any "</" so it can't close the script tag
embedded = json.dumps(data, ensure_ascii=False, indent=1).replace("</", "<\\/")

html = tpl.replace("__GT_DATA__", embedded)
(BASE / "viewer.html").write_text(html, encoding="utf-8")
print("built viewer.html:", len(html), "chars; embedded", len(data["events"]), "events")
