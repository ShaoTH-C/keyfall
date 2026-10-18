# -*- coding: utf-8 -*-
import io, json, os, re, collections, csv
import os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "_scratch", "grades")
cn = json.load(io.open(os.path.join(root, "syllabus-cn", "pieces.json"), encoding="utf-8"))
ps = json.load(io.open(os.path.join(root, "methods", "downloads", "psyllabus_meta", "new_clean_data.json"), encoding="utf-8"))

def surname(s):
    s = (s or "").strip()
    s = re.split(r"[ ,.]", s)[0]
    return s.lower()

def nums(text):
    t = (text or "").replace("．", ".").replace("Ｎｏ", "No")
    op = re.search(r"\bop(?:us)?\.?\s*(\d+)", t, re.I)
    no = re.search(r"\bno\.?\s*(\d+)", t, re.I)
    bwv = re.search(r"\bbwv\.?\s*(\d+)", t, re.I)
    k = re.search(r"\bk\.?\s*(\d{3})\b", t, re.I)
    hob = re.search(r"hob\.?\s*[xvi]*[:.]?\s*(\d+)", t, re.I)
    d = re.search(r"\bd\.?\s*(\d{3})\b", t, re.I)
    return {
        "op": int(op.group(1)) if op else None,
        "no": int(no.group(1)) if no else None,
        "bwv": int(bwv.group(1)) if bwv else None,
        "k": int(k.group(1)) if k else None,
        "hob": int(hob.group(1)) if hob else None,
        "d": int(d.group(1)) if d else None,
    }

idx = collections.defaultdict(list)
for key, v in ps.items():
    n = nums(key)
    idx[surname(v.get("composer"))].append((key, n, int(v["ps"])))

ALIAS = {"czerny": "czerny", "burgmuller": "burgm", "burgmüller": "burgm", "bach": "bach", "clementi": "clementi", "kuhlau": "kuhlau", "mozart": "mozart", "beethoven": "beethoven", "chopin": "chopin", "schumann": "schumann", "tchaikovsky": "tchaikovsky", "haydn": "haydn", "grieg": "grieg", "debussy": "debussy", "mendelssohn": "mendelssohn", "schubert": "schubert", "heller": "heller", "cramer": "cramer", "moszkowski": "moszkowski", "liszt": "liszt", "kabalevsky": "kabalevsky", "bartok": "bartok", "bartók": "bartok", "scarlatti": "scarlatti", "handel": "handel", "händel": "handel", "rachmaninoff": "rachmaninov", "rachmaninov": "rachmaninov", "brahms": "brahms", "khachaturian": "khachaturian", "prokofiev": "prokofiev", "shostakovich": "shostakovich", "scriabin": "scriabin", "lemoine": "lemoine", "duvernoy": "duvernoy", "bertini": "bertini", "gurlitt": "gurlitt", "streabbog": "streabbog", "beyer": "beyer", "hanon": "hanon", "loeschhorn": "loeschhorn", "kohler": "kohler", "köhler": "kohler", "diabelli": "diabelli", "dussek": "dussek", "hummel": "hummel", "weber": "weber", "field": "field", "satie": "satie", "ravel": "ravel", "albeniz": "albeniz", "granados": "granados", "villa-lobos": "villa", "gershwin": "gershwin", "joplin": "joplin"}

def ps_candidates(sn):
    a = ALIAS.get(sn, sn)
    out = []
    for s, lst in idx.items():
        if s.startswith(a[:5]) or a.startswith(s[:5]):
            out.extend(lst)
    return out

rows = []
hits = collections.Counter()
for r in cn:
    sn = surname(r.get("composer_en"))
    if not sn or sn == "unknown":
        continue
    n = nums(f"{r.get('opus','')} {r.get('title','')}")
    cands = ps_candidates(sn)
    found = []
    for key, m, lvl in cands:
        if n["op"] is not None and m["op"] == n["op"] and (n["no"] is None or m["no"] == n["no"]) and (n["no"] is not None or m["no"] is None):
            found.append((key, lvl))
        elif n["bwv"] is not None and m["bwv"] == n["bwv"]:
            found.append((key, lvl))
        elif n["k"] is not None and m["k"] == n["k"] and (n["no"] is None or m["no"] == n["no"]):
            found.append((key, lvl))
        elif n["hob"] is not None and m["hob"] == n["hob"]:
            found.append((key, lvl))
        elif n["d"] is not None and m["d"] == n["d"] and (n["no"] is None or m["no"] == n["no"]):
            found.append((key, lvl))
    if found:
        levels = sorted(set(l for _, l in found))
        if len(levels) <= 2:
            for key, lvl in found[:3]:
                rows.append({"sys": r["sys"], "level": r["level"], "cn_title": r.get("title"), "opus": r.get("opus"), "composer": r.get("composer_en"), "ps_key": key, "ps": lvl})
            hits[(r["sys"], str(r["level"]))] += 1

out = os.path.join(root, "data", "cn-matches.csv")
with io.open(out, "w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(f, fieldnames=["sys", "level", "cn_title", "opus", "composer", "ps_key", "ps"])
    w.writeheader()
    w.writerows(rows)
print("matched rows", len(rows), "pieces", sum(hits.values()), "of", len(cn))
table = collections.defaultdict(list)
for r in rows:
    table[(r["sys"], str(r["level"]))].append(r["ps"])
for sysname in ["CMA", "CCOM4", "CCOM3", "SHCM2022", "SHCM2026", "CCM"]:
    print("==", sysname)
    for (s, lvl), v in sorted(table.items(), key=lambda kv: (kv[0][0], kv[0][1].zfill(3))):
        if s != sysname:
            continue
        v2 = sorted(v)
        med = v2[len(v2) // 2]
        print(f"  level {lvl:>4}: n={len(v):2d} median PS {med}  mean {sum(v)/len(v):.1f}  dist {dict(sorted(collections.Counter(v).items()))}")
