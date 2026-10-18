# -*- coding: utf-8 -*-
import io, json, os, collections
import os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "_scratch", "grades")
meta = json.load(io.open(os.path.join(root, "methods", "downloads", "psyllabus_meta", "new_clean_data.json"), encoding="utf-8"))
base = os.path.join(root, "data", "psyllabus-midi", "mid", "mid")
rows = []
missing = 0
for key, v in meta.items():
    f = os.path.join(base, key + ".mid")
    if not os.path.exists(f):
        missing += 1
        continue
    rows.append({
        "id": key,
        "file": f.replace(os.sep, "/"),
        "ps": int(v["ps"]),
        "syllabus": v.get("syllabus"),
        "composer": v.get("composer"),
        "period": v.get("period"),
        "duration": v.get("duration"),
        "boards": json.dumps(v.get("related_entries") or {}, ensure_ascii=False),
    })
rows.sort(key=lambda r: r["id"])
json.dump(rows, io.open(os.path.join(root, "data", "psyllabus-manifest.json"), "w", encoding="utf-8"), ensure_ascii=False)
json.dump(rows[:6], io.open(os.path.join(root, "data", "psyllabus-smoke.json"), "w", encoding="utf-8"), ensure_ascii=False)
print("rows", len(rows), "missing", missing)
print(sorted(collections.Counter(r["ps"] for r in rows).items()))
