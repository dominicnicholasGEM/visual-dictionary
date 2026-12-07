#!/usr/bin/env python3
"""Build the visual dictionary data files.

Validates the CSVs in data/ and writes site/data/catalog.json, which the web
app reads. No images are stored: every example is a location (lat, lon, zoom)
that the app shows on live satellite basemaps.

Also writes site/data/history/<example id>.json and
site/data/history/types/<type id>.json: every committed version of each
example and dictionary entry, read from the git history of data/catalog.csv
and data/taxonomy.csv, for the History section of example and type pages.
Without git (or with a shallow clone) the history is skipped or incomplete,
with a warning.

Usage:
    python3 scripts/build.py

Needs only the Python standard library (3.8+), and git for the history.
"""
import csv
import datetime
import io
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT_JSON = ROOT / "site" / "data" / "catalog.json"
HISTORY_DIR = ROOT / "site" / "data" / "history"
CATALOG_PATH = "data/catalog.csv"
TAXONOMY_PATH = "data/taxonomy.csv"
# Trailers the approval workflow adds to its commit messages (scripts/ingest_issue.py).
TRAILERS = {"Issue": "issue", "Requested-by": "requested_by", "Approved-by": "approved_by", "Reason": "reason"}

STATUSES = {"published", "draft"}
YES = {"yes", "y", "true", "1"}
NO = {"no", "n", "false", "0", ""}
SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
DEFAULT_ZOOM = 15
PRECISIONS = {"", "estimated", "extracted", "reported"}
CONFIDENCES = {"", "high", "uncertain"}
DATE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")

CATALOG_REQUIRED = ["id", "title", "infra_type", "latitude", "longitude", "country", "status"]


class Errors(list):
    def add(self, where, msg):
        self.append("{}: {}".format(where, msg))


def split_list(value):
    return [v.strip() for v in (value or "").split(";") if v.strip()]


def read_csv(name, required, errors):
    """Return a list of (line_number, row) with whitespace stripped."""
    path = DATA / name
    if not path.exists():
        errors.add(name, "file not found")
        return []
    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        missing = [c for c in required if c not in (reader.fieldnames or [])]
        if missing:
            errors.add(name, "missing columns: " + ", ".join(missing))
            return []
        rows = []
        for row in reader:
            clean = {k.strip(): (v or "").strip() for k, v in row.items() if k}
            if any(clean.values()):
                rows.append((reader.line_num, clean))
        return rows


def unique_slug(value, seen, field, where, errors):
    if not SLUG.match(value):
        errors.add(where, "{} '{}' must be lowercase-with-hyphens".format(field, value))
    if value in seen:
        errors.add(where, "duplicate {} '{}'".format(field, value))
    seen.add(value)


def load_trackers(errors):
    trackers, seen = [], set()
    for line, r in read_csv("gem_trackers.csv", ["tracker_id", "name", "url"], errors):
        where = "gem_trackers.csv line {}".format(line)
        unique_slug(r["tracker_id"], seen, "tracker_id", where, errors)
        trackers.append({"id": r["tracker_id"], "name": r["name"], "url": r["url"]})
    return trackers


def load_categories(errors):
    cats, seen = [], set()
    for line, r in read_csv("categories.csv", ["category_id", "name", "color"], errors):
        where = "categories.csv line {}".format(line)
        unique_slug(r["category_id"], seen, "category_id", where, errors)
        if not HEX.match(r["color"]):
            errors.add(where, "color '{}' must look like #1a2b3c".format(r["color"]))
        cats.append({"id": r["category_id"], "name": r["name"], "color": r["color"],
                     "description": r.get("description", "")})
    return cats


def load_types(category_ids, tracker_ids, errors):
    types, seen = [], set()
    for line, r in read_csv("taxonomy.csv", ["type_id", "name", "category"], errors):
        where = "taxonomy.csv line {} ({})".format(line, r["type_id"])
        unique_slug(r["type_id"], seen, "type_id", where, errors)
        if r["category"] not in category_ids:
            errors.add(where, "unknown category '{}' (see categories.csv)".format(r["category"]))
        trackers = split_list(r.get("gem_trackers"))
        for t in trackers:
            if t not in tracker_ids:
                errors.add(where, "unknown GEM tracker '{}' (see gem_trackers.csv)".format(t))
        types.append({
            "id": r["type_id"],
            "name": r["name"],
            "category": r["category"],
            "gem_trackers": trackers,
            "also_called": split_list(r.get("also_called")),
            "description": r.get("description", ""),
            "visual_cues": split_list(r.get("visual_cues")),
            "parent": r.get("parent_type", ""),
        })
    # A component type names the facility type it is found inside.
    for t in types:
        if t["parent"] and (t["parent"] not in seen or t["parent"] == t["id"]):
            errors.add("taxonomy.csv ({})".format(t["id"]),
                       "unknown parent_type '{}' (must be another type_id)".format(t["parent"]))
    return types


def number(value, lo, hi, name, where, errors, cast=float):
    try:
        n = cast(value)
    except ValueError:
        errors.add(where, "{} '{}' is not a valid number".format(name, value))
        return None
    if not lo <= n <= hi:
        errors.add(where, "{} {} is outside {}..{}".format(name, n, lo, hi))
        return None
    return n


def load_examples(type_ids, errors):
    examples, seen = [], set()
    for line, r in read_csv("catalog.csv", CATALOG_REQUIRED, errors):
        where = "catalog.csv line {} ({})".format(line, r.get("id") or "no id")
        for col in CATALOG_REQUIRED:
            if not r.get(col):
                errors.add(where, "'{}' is required".format(col))
        if r["id"]:
            unique_slug(r["id"], seen, "id", where, errors)
        if r["infra_type"] and r["infra_type"] not in type_ids:
            errors.add(where, "unknown infra_type '{}' (add it to taxonomy.csv first)".format(r["infra_type"]))
        status = r["status"].lower()
        if status and status not in STATUSES:
            errors.add(where, "status must be 'published' or 'draft'")
        cover = r.get("cover", "").lower()
        if cover not in YES | NO:
            errors.add(where, "cover must be yes or blank")
        lat = number(r["latitude"], -90, 90, "latitude", where, errors) if r["latitude"] else None
        lon = number(r["longitude"], -180, 180, "longitude", where, errors) if r["longitude"] else None
        zoom = DEFAULT_ZOOM
        if r.get("zoom"):
            zoom = number(r["zoom"], 3, 19, "zoom", where, errors, cast=int)
        if r.get("reference_url") and not r["reference_url"].startswith(("http://", "https://")):
            errors.add(where, "reference_url must start with http:// or https://")
        imagery_date = r.get("imagery_date", "")
        if imagery_date and not DATE.match(imagery_date):
            errors.add(where, "imagery_date must look like 2023, 2023-08 or 2023-08-14")
        precision = r.get("coordinates_precision", "").lower()
        if precision not in PRECISIONS:
            errors.add(where, "coordinates_precision must be estimated, extracted, reported or blank")
        confidence = r.get("confidence", "").lower()
        if confidence not in CONFIDENCES:
            errors.add(where, "confidence must be high, uncertain or blank")
        if status != "published":
            continue
        examples.append({
            "id": r["id"],
            "title": r["title"],
            "type": r["infra_type"],
            "lat": lat,
            "lon": lon,
            "zoom": zoom,
            "country": r["country"],
            "region": r.get("region", ""),
            "facility_name": r.get("facility_name", ""),
            "gem_id": r.get("gem_id", ""),
            "reference_url": r.get("reference_url", ""),
            "description": r.get("description", ""),
            "cover": cover in YES,
            "contributor": r.get("contributor", ""),
            "tags": split_list(r.get("tags")),
            "source_id": r.get("source_id", ""),
            "source_date": r.get("source_date", ""),
            "imagery_date": imagery_date,
            "coordinates_precision": precision,
            "confidence": confidence,
        })
    return examples


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT)] + list(args), capture_output=True, text=True,
                          encoding="utf-8", check=True).stdout


def commit_meta(sha, date, author, message):
    lines = message.strip().splitlines()
    meta = {"sha": sha, "date": date, "author": author, "summary": lines[0] if lines else ""}
    for line in lines[1:]:
        key, _, value = line.partition(": ")
        if key in TRAILERS and value.strip():
            meta[TRAILERS[key]] = value.strip()
    return meta


def csv_history(path, key):
    """Every committed version of each row of a CSV in git, oldest first: {row key: [version, ...]}.

    A version is a commit that created or changed the row. It records when, who and why (from
    the commit's author and the trailers the approval workflow writes), the fields that changed,
    and the whole row as it was then, so the site can show it and restore it."""
    try:
        log = git("log", "--reverse", "--format=%H%x1f%aI%x1f%an%x1f%B%x1e", "--", path)
    except (OSError, subprocess.CalledProcessError):
        return {}
    history, before = {}, {}
    for entry in log.split("\x1e"):
        entry = entry.strip("\n")
        if not entry:
            continue
        sha, date, author, message = entry.split("\x1f", 3)
        try:
            text = git("show", "{}:{}".format(sha, path)).lstrip("\ufeff")
        except subprocess.CalledProcessError:
            text = ""   # the commit deleted the file
        rows = {}
        for r in csv.DictReader(io.StringIO(text)):
            row = {k.strip(): (v or "").strip() for k, v in r.items() if k}
            if row.get(key):
                rows[row[key]] = row
        meta = commit_meta(sha, date, author, message)
        for id_, row in rows.items():
            old = before.get(id_)
            if old is None:
                version = dict(meta, kind="created", changes=[])
            else:
                changes = [[k, old.get(k, ""), v] for k, v in row.items() if old.get(k, "") != v]
                if not changes:
                    continue
                version = dict(meta, kind="edited", changes=changes)
            version["row"] = row
            history.setdefault(id_, []).append(version)
        before = rows
    return history


def write_history(folder, history, ids):
    """One JSON file per id in folder, replacing what was there. Returns the number of versions."""
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob("*.json"):
        old.unlink()
    for id_ in ids:
        with (folder / (id_ + ".json")).open("w", encoding="utf-8") as f:
            json.dump({"id": id_, "versions": history.get(id_, [])}, f, ensure_ascii=False, separators=(",", ":"))
    return sum(len(history.get(i, [])) for i in ids)


def write_all_history(example_ids, type_ids):
    try:
        shallow = git("rev-parse", "--is-shallow-repository").strip() == "true"
    except (OSError, subprocess.CalledProcessError):
        print("Warning: no git history here, so example and type pages show no history.")
        shallow = False
    if shallow:
        print("Warning: this is a shallow git clone, so the history is incomplete (use fetch-depth: 0).")
    n_ex = write_history(HISTORY_DIR, csv_history(CATALOG_PATH, "id"), example_ids)
    n_ty = write_history(HISTORY_DIR / "types", csv_history(TAXONOMY_PATH, "type_id"), type_ids)
    print("Wrote {} versions of {} examples and {} versions of {} types to {}/".format(
        n_ex, len(example_ids), n_ty, len(type_ids), HISTORY_DIR.relative_to(ROOT)))


def main():
    errors = Errors()
    trackers = load_trackers(errors)
    categories = load_categories(errors)
    types = load_types({c["id"] for c in categories}, {t["id"] for t in trackers}, errors)
    examples = load_examples({t["id"] for t in types}, errors)

    # One cover per type: the row marked cover = yes, else the first example.
    by_type = {}
    for e in examples:
        by_type.setdefault(e["type"], []).append(e)
    for type_id, items in by_type.items():
        covers = [e for e in items if e["cover"]]
        if len(covers) > 1:
            errors.add("catalog.csv", "type '{}' has {} rows with cover = yes; keep one".format(
                type_id, len(covers)))
    if errors:
        print("Found {} problem(s):".format(len(errors)))
        for e in errors:
            print("  - " + e)
        return 1

    type_name = {t["id"]: t["name"] for t in types}
    for t in types:
        items = by_type.get(t["id"], [])
        t["count"] = len(items)
        cover = next((e for e in items if e["cover"]), items[0] if items else None)
        t["cover"] = cover["id"] if cover else None
        t["children"] = sorted((c["id"] for c in types if c["parent"] == t["id"]), key=lambda i: type_name[i].lower())

    payload = {
        "generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "gem_trackers": trackers,
        "categories": categories,
        "types": sorted(types, key=lambda t: t["name"].lower()),
        "examples": sorted(examples, key=lambda e: (type_name[e["type"]].lower(), e["title"].lower())),
    }
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with OUT_JSON.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)

    covered = sum(1 for t in types if t["count"])
    print("OK: {} categories, {} types ({} with examples), {} examples. Wrote {}".format(
        len(categories), len(types), covered, len(examples), OUT_JSON.relative_to(ROOT)))
    write_all_history([e["id"] for e in examples], [t["id"] for t in types])
    return 0


if __name__ == "__main__":
    sys.exit(main())
