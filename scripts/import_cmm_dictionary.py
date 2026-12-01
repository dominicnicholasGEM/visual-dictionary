#!/usr/bin/env python3
"""One-off import of GEM's coal mine methane sources visual dictionary.

Reads the spreadsheet "Coal mine boundaries and methane sources data and
visual dictionary" (version 1.0.1) and appends its examples to
data/catalog.csv as component-level examples. Screenshots in the spreadsheet
are not copied: like every other example, each row is just a location shown
on live imagery.

Usage:
    python3 scripts/import_cmm_dictionary.py path/to/data_and_visual_dictionary.xlsx

Needs openpyxl (pip install openpyxl). The rest of the repo needs only the
standard library; this script is kept for the record and for re-imports.
"""
import csv
import re
import sys
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "data" / "catalog.csv"
METHODOLOGY = "https://www.gem.wiki/Coal_Mine_Boundaries_and_Methane_Sources"
CONTRIBUTOR = "GEM coal mine methane sources v1.0.1"

SHEETS = [
    ("Visual dictionary - Ventilation", "ventilation system"),
    ("Visual dictionary - Degasificat", "degasification system"),
    ("Visual dictionary - Other", "other"),
]
# (category, subcategory) in the spreadsheet -> (type_id in taxonomy.csv, zoom)
TYPE_MAP = {
    ("ventilation system", "shaft"): ("mine-ventilation-shaft", 18),
    ("ventilation system", "vent"): ("mine-ventilation-vent", 18),
    ("ventilation system", "regenerative thermal oxidizer (RTO)"): ("vam-oxidiser", 18),
    ("degasification system", "gas well"): ("cmm-gas-well", 18),
    ("degasification system", "flare"): ("cmm-flare", 18),
    ("degasification system", "drainage station"): ("cmm-drainage-station", 17),
    ("degasification system", "drainage pipeline"): ("cmm-drainage-pipeline", 16),
    ("degasification system", "gas to electric station"): ("cmm-power-station", 17),
    ("degasification system", "combined heat and power plant"): ("cmm-chp-plant", 17),
    ("other", "dewatering station"): ("mine-dewatering-station", 18),
    ("other", "mine entrance or exit"): ("mine-entrance", 17),
    ("other", "slope access or production shaft"): ("mine-production-shaft", 17),
    ("other", "preparation plant"): ("coal-preparation-plant", 16),
    ("other", "shaft"): ("mine-shaft-other", 18),
}
SUBCATEGORIES = {sub for _, sub in TYPE_MAP} | {
    "coal storage", "ammonia processing plant", "adit or drift", "not coal mine related"}
LABELS = {
    "Mine:": "mine", "Description:": "description", "Coordinates (WGS 84):": "coords",
    "Data source date:": "date", "Notes:": "notes", "Coordinates precision:": "precision", "ID:": "id",
}
UNCERTAIN = re.compile(r"\b(possible|possibly|probable|probably|likely|unclear|uncertain)\b|\?", re.I)


def read_examples(path):
    wb = load_workbook(path)
    out = []
    for sheet, category in SHEETS:
        sub = country = None
        block = {}
        for r in wb[sheet].iter_rows(values_only=True):
            if r[0] is None:
                continue
            a = str(r[0]).strip()
            rest = [x for x in r[1:] if x is not None]
            if a in SUBCATEGORIES and rest and str(rest[0]).startswith("="):
                sub = a
            elif a in LABELS:
                for j, x in enumerate(r[1:], 1):
                    if x is not None:
                        block.setdefault(j, {})[LABELS[a]] = x
                if a == "ID:":  # last row of a block
                    for _, b in sorted(block.items()):
                        b.update(category=category, sub=sub, country=country)
                        out.append(b)
                    block = {}
            elif not rest and a != "Contents" and not a.startswith(("Visual", "Note")) and len(a) < 30:
                country = a
    return out


def source_date(v):
    if hasattr(v, "year"):
        return "{:04d}-{:02d}".format(v.year, v.month)
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return " ".join(str(v or "").split())


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 1
    with CATALOG.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        columns = reader.fieldnames
        existing = list(reader)
    have_source = {r.get("source_id") for r in existing if r.get("source_id")}
    counters = {}
    for r in existing:
        m = re.match(r"^(.*)-(\d{4})$", r["id"])
        if m:
            counters[m.group(1)] = max(counters.get(m.group(1), 0), int(m.group(2)))

    rows, skipped = [], []
    for e in read_examples(sys.argv[1]):
        # An example may show two features (two ids, two coordinate pairs).
        e["id"] = "; ".join(re.findall(r"M\d+\.[BP]\d+", str(e["id"]))) or str(e["id"]).strip()
        if e["id"] in have_source:
            continue
        points = re.findall(r"(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)", str(e["coords"]))
        if not points:
            skipped.append("{} ({}): no single location".format(e["id"], e.get("description", "")))
            continue
        type_id, zoom = TYPE_MAP[(e["category"], e["sub"])]
        counters[type_id] = counters.get(type_id, 0) + 1
        lat = sum(float(a) for a, _ in points) / len(points)  # centre of the view
        lon = sum(float(b) for _, b in points) / len(points)
        desc = " ".join(str(e.get("description", "")).split())
        tags = [e["category"], "needs imagery check"]
        row = dict.fromkeys(columns, "")
        row.update({
            "id": "{}-{:04d}".format(type_id, counters[type_id]),
            "title": "{}: {}".format(e["mine"].strip(), desc),
            "infra_type": type_id,
            "latitude": "{:.6f}".format(lat),
            "longitude": "{:.6f}".format(lon),
            "zoom": zoom,
            "country": e["country"],
            "facility_name": e["mine"].strip(),
            "gem_id": e["id"].split(".")[0],
            "reference_url": METHODOLOGY,
            "description": " ".join(str(e.get("notes", "")).split()),
            "contributor": CONTRIBUTOR,
            "tags": "; ".join(tags),
            "status": "published",
            "source_id": e["id"],
            "source_date": source_date(e.get("date")),
            "coordinates_precision": str(e.get("precision", "")).strip().lower(),
            "confidence": "uncertain" if UNCERTAIN.search(desc) else "",
        })
        rows.append(row)

    with CATALOG.open("a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=columns, lineterminator="\n")
        w.writerows(rows)
    print("Added {} examples to data/catalog.csv".format(len(rows)))
    for msg in skipped:
        print("Skipped " + msg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
