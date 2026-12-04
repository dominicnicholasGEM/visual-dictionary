#!/usr/bin/env python3
"""NAIP identifier test: can Claude recognise coal mine components from the dictionary?

Three steps, each a subcommand:

  fetch   Pick the test locations: published US examples of the component
          types (by default the components of an underground coal mine), plus
          control points with no known feature. Look up the NAIP image date at
          each and download two NAIP images per location: a close-up for Claude
          (identifier/chips/, not committed) and small copies for the site
          (site/identifier/chips/). Writes identifier/testset.json.
  run     Send each location's two images to Claude with the dictionary entries
          for the candidate types, and record its answer. The location's id and
          title are never sent, since they name the answer. Writes
          site/data/identifier/<run-id>.json and updates runs.json for the
          site's Identifier page. Needs the anthropic package and an API key.
  score   Print the scores of a saved run (the latest by default).

NAIP (USDA National Agriculture Imagery Program) is public domain, so its
images may be stored, analysed and shared. It covers the contiguous US only.

Examples:
  python3 scripts/identify.py fetch
  .venv/bin/python scripts/identify.py run --dry-run
  .venv/bin/python scripts/identify.py run --limit 5
  .venv/bin/python scripts/identify.py run
  python3 scripts/identify.py score
"""
import argparse
import concurrent.futures
import csv
import datetime
import hashlib
import json
import math
import random
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
WORK = ROOT / "identifier"                    # test set (committed) and Claude's images (not committed)
TESTSET = WORK / "testset.json"
CHIPS = WORK / "chips"
SITE_CHIPS = ROOT / "site" / "identifier" / "chips"   # small copies shown on the site
RUNS = ROOT / "site" / "data" / "identifier"

NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer"
NAIP_NAME = "USDA NAIP via USGS The National Map (USGSNAIPPlus), public domain"
CLOSE_M, CLOSE_PX = 200, 600        # close-up: 200 m across
CONTEXT_M, CONTEXT_PX = 1000, 1000  # context: 1 km across; the close-up is its central fifth
SITE_PX = 360                       # size of the copies shown on the site

MODEL = "claude-opus-5-5"
# Claude Opus 5.5 prices per million tokens, for the run's cost estimate.
PRICE = {"input": 4.00, "output": 20.00, "cache_write": 5.00, "cache_read": 0.20}

R_EARTH = 6378137.0


# ---------- data ----------

def read_csv(name):
    with (DATA / name).open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def split_list(value):
    return [v.strip() for v in (value or "").split(";") if v.strip()]


def candidate_types(parent):
    """Dictionary entries Claude chooses between: the components of `parent`."""
    types = [t for t in read_csv("taxonomy.csv") if t.get("parent_type") == parent]
    if not types:
        sys.exit("No types in data/taxonomy.csv have parent_type '{}'.".format(parent))
    return sorted(types, key=lambda t: t["type_id"])


def distance_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = (math.sin((p2 - p1) / 2) ** 2
         + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return 2 * 6371000 * math.asin(math.sqrt(a))


def offset(lat, lon, bearing_deg, dist_m):
    b = math.radians(bearing_deg)
    dlat = dist_m * math.cos(b) / 111320.0
    dlon = dist_m * math.sin(b) / (111320.0 * math.cos(math.radians(lat)))
    return round(lat + dlat, 6), round(lon + dlon, 6)


# ---------- NAIP ----------

def http_get(url, timeout=120, tries=5):
    for attempt in range(1, tries + 1):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return r.read()
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt == tries:
                raise
            print("  retrying after error: {}".format(e), file=sys.stderr)
            time.sleep(10 * attempt)


def chip_url(lat, lon, ground_m, px):
    """exportImage URL for a north-up square `ground_m` metres across, centred on lat/lon."""
    x = R_EARTH * math.radians(lon)
    y = R_EARTH * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    h = ground_m / 2 / math.cos(math.radians(lat))  # Web Mercator stretches distances by 1/cos(lat)
    q = {
        "bbox": "{:.2f},{:.2f},{:.2f},{:.2f}".format(x - h, y - h, x + h, y + h),
        "bboxSR": 3857, "imageSR": 3857, "size": "{0},{0}".format(px),
        "format": "jpg", "compressionQuality": 85, "bandIds": "0,1,2", "f": "image",
    }
    return NAIP + "/exportImage?" + urllib.parse.urlencode(q)


def naip_info(lat, lon):
    """The newest NAIP image at a point (the service shows the newest year first)."""
    q = {
        "geometry": "{},{}".format(lon, lat), "geometryType": "esriGeometryPoint", "inSR": 4326,
        "spatialRel": "esriSpatialRelIntersects", "where": "Category = 1",
        "outFields": "Name,State,Year,acquisition_date,resolution_value", "returnGeometry": "false", "f": "json",
    }
    d = json.loads(http_get(NAIP + "/query?" + urllib.parse.urlencode(q), timeout=60))
    feats = [f["attributes"] for f in d.get("features", [])]
    if not feats:
        return None
    a = max(feats, key=lambda x: (x.get("Year") or 0, x.get("acquisition_date") or 0))
    date = ""
    if a.get("acquisition_date"):
        date = datetime.datetime.fromtimestamp(a["acquisition_date"] / 1000, datetime.timezone.utc).strftime("%Y-%m-%d")
    return {"date": date, "year": a.get("Year"), "state": a.get("State"),
            "resolution_m": a.get("resolution_value"), "image": a.get("Name")}


def small_copy(src, dest, url):
    """The site's copy: resize Claude's image if Pillow is installed, else ask NAIP for a small one."""
    if dest.exists() and dest.stat().st_size > 1000:
        return
    try:
        from PIL import Image
    except ImportError:
        return download(url, dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        im.convert("RGB").resize((SITE_PX, SITE_PX), Image.LANCZOS).save(dest, "JPEG", quality=80, optimize=True)


def download(url, path):
    if path.exists() and path.stat().st_size > 1000:
        return
    data = http_get(url)
    if data[:3] != b"\xff\xd8\xff":
        raise RuntimeError("NAIP returned an error instead of an image: {}".format(data[:200]))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


# ---------- fetch ----------

def cmd_fetch(args):
    types = {t["type_id"] for t in candidate_types(args.parent)}
    catalog = [r for r in read_csv("catalog.csv") if (r.get("status") or "published") == "published"]
    examples = [r for r in catalog if r["infra_type"] in types and r["country"] == args.country]
    if not examples:
        sys.exit("No published examples in {} for the components of {}.".format(args.country, args.parent))

    cases = []
    for r in examples:
        cases.append({
            "id": r["id"], "title": r["title"], "truth": r["infra_type"],
            "truth_possible": "possible" in r["title"].lower(),
            "lat": float(r["latitude"]), "lon": float(r["longitude"]),
            "coordinates_precision": r.get("coordinates_precision", ""),
        })

    # Controls: points 400-700 m from an example, at least 250 m from every known example.
    rng = random.Random(args.seed)
    every = [(float(r["latitude"]), float(r["longitude"])) for r in catalog]
    n = 0
    while n < args.controls:
        base = rng.choice(examples)
        lat, lon = offset(float(base["latitude"]), float(base["longitude"]), rng.uniform(0, 360), rng.uniform(400, 700))
        if min(distance_m(lat, lon, a, b) for a, b in every) < 250:
            continue
        n += 1
        cases.append({"id": "control-{:02d}".format(n), "title": "Control point near " + base["title"],
                      "truth": "none", "truth_possible": False, "lat": lat, "lon": lon,
                      "coordinates_precision": ""})
        every.append((lat, lon))

    # Case numbers are what Claude sees; shuffle so they say nothing about the answer.
    rng.shuffle(cases)
    for i, c in enumerate(cases, 1):
        c["case"] = "case-{:03d}".format(i)

    def prepare(c):
        c["naip"] = naip_info(c["lat"], c["lon"])
        c["chips"] = {}
        for kind, m, px in (("close", CLOSE_M, CLOSE_PX), ("context", CONTEXT_M, CONTEXT_PX)):
            url = chip_url(c["lat"], c["lon"], m, px)
            path = CHIPS / "{}_{}.jpg".format(c["case"], kind)
            download(url, path)
            small_copy(path, SITE_CHIPS / path.name, chip_url(c["lat"], c["lon"], m, SITE_PX))
            c["chips"][kind] = {"ground_m": m, "px": px, "url": url,
                                "site": "identifier/chips/{}_{}.jpg".format(c["case"], kind)}
        return c

    print("Fetching NAIP images for {} locations ({} examples, {} controls)...".format(
        len(cases), len(examples), args.controls))
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        for c in pool.map(prepare, cases):
            done += 1
            print("  {}/{} {} {} NAIP {}".format(done, len(cases), c["case"], c["id"],
                                                 (c["naip"] or {}).get("date") or "no image"))

    missing = [c["id"] for c in cases if not c["naip"]]
    WORK.mkdir(exist_ok=True)
    TESTSET.write_text(json.dumps({
        "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "parent": args.parent, "country": args.country, "seed": args.seed,
        "imagery": NAIP_NAME, "cases": cases,
    }, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Wrote {} ({} cases).".format(TESTSET.relative_to(ROOT), len(cases)))
    if missing:
        print("No NAIP image at: {}".format(", ".join(missing)))


# ---------- run ----------

def system_prompt(types):
    entries = []
    for t in types:
        lines = ['<type id="{}">'.format(t["type_id"]), "Name: " + t["name"]]
        if t.get("also_called"):
            lines.append("Also called: " + ", ".join(split_list(t["also_called"])))
        lines.append("Description: " + t["description"])
        lines.append("How to recognise it:")
        lines += ["- " + c for c in split_list(t["visual_cues"])]
        lines.append("</type>")
        entries.append("\n".join(lines))
    return """You are helping test a visual dictionary of energy infrastructure. For each location you will see two aerial images of a place within the area of an underground coal mine in the United States. Decide which kind of mine component, if any, is at the centre.

About the images:
- Both come from the USDA National Agriculture Imagery Program (NAIP): about 0.6 m per pixel (0.3 m in some states), north up, true colour.
- Image 1, the close-up, is {close} m across. Image 2, the context view, is {context} m across; the close-up is its central fifth.
- The location is the centre of both images. Its coordinates were taken from maps and may be off by up to about 50 m, so judge the feature nearest the centre.
- Some locations are controls with no known component nearby. If nothing near the centre matches a component type, answer "none". If the imagery doesn't let you decide, answer "unclear". Don't pick a type just to give one.

The component types, from the dictionary:

{entries}

Your answer:
- predicted_type: the id of the type that best matches the feature at the centre, or "none" or "unclear".
- confidence: high, medium or low.
- alternative_types: other type ids that could also fit, most likely first; empty if none.
- feature_visible: whether any built feature (a pad, building, equipment, fenced area, road end or cleared site) is visible within about 50 m of the centre.
- evidence: one to three sentences on what you see that supports your answer.
- cue_feedback: one or two sentences on how well the dictionary's description and cues for your predicted type matched what you see, and what cue or wording would have helped.""".format(
        close=CLOSE_M, context=CONTEXT_M, entries="\n\n".join(entries))


def answer_schema(type_ids):
    return {
        "type": "object",
        "properties": {
            "predicted_type": {"type": "string", "enum": type_ids + ["none", "unclear"]},
            "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
            "alternative_types": {"type": "array", "items": {"type": "string", "enum": type_ids}},
            "feature_visible": {"type": "boolean"},
            "evidence": {"type": "string"},
            "cue_feedback": {"type": "string"},
        },
        "required": ["predicted_type", "confidence", "alternative_types", "feature_visible", "evidence", "cue_feedback"],
        "additionalProperties": False,
    }


def image_block(path):
    import base64
    return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                        "data": base64.standard_b64encode(path.read_bytes()).decode("ascii")}}


def user_content(c):
    date = (c.get("naip") or {}).get("date") or "unknown date"
    return [
        {"type": "text", "text": "Image 1: close-up, {} m across. NAIP image from {}.".format(CLOSE_M, date)},
        image_block(CHIPS / "{}_close.jpg".format(c["case"])),
        {"type": "text", "text": "Image 2: context view, {} m across.".format(CONTEXT_M)},
        image_block(CHIPS / "{}_context.jpg".format(c["case"])),
        {"type": "text", "text": "Which component type, if any, is at the centre?"},
    ]


def cost(u):
    return (u["input_tokens"] * PRICE["input"] + u["output_tokens"] * PRICE["output"]
            + u["cache_creation_input_tokens"] * PRICE["cache_write"]
            + u["cache_read_input_tokens"] * PRICE["cache_read"]) / 1e6


def ask_claude(client, anthropic, system, schema, c, effort):
    try:
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",  # if Opus declines for policy reasons, the API retries on its default fallback model
            system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user_content(c)}],
            output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
        )
    except anthropic.BadRequestError as e:
        return {"error": "bad request: {}".format(e.message)}
    except anthropic.AuthenticationError:
        raise
    except anthropic.RateLimitError as e:
        return {"error": "rate limited: {}".format(e.message)}
    except anthropic.APIStatusError as e:
        return {"error": "API error {}: {}".format(e.status_code, e.message)}
    except anthropic.APIConnectionError as e:
        return {"error": "connection error: {}".format(e)}

    u = response.usage
    usage = {k: getattr(u, k, 0) or 0 for k in
             ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")}
    out = {"served_by": response.model, "stop_reason": response.stop_reason, "usage": usage,
           "cost_usd": round(cost(usage), 5), "request_id": getattr(response, "_request_id", None)}
    if response.stop_reason == "refusal":
        details = getattr(response, "stop_details", None)
        out["error"] = "declined ({})".format(getattr(details, "category", None) if details else "no details")
        return out
    if response.stop_reason == "max_tokens":
        out["error"] = "ran out of tokens before answering"
        return out
    text = next((b.text for b in response.content if b.type == "text"), "")
    try:
        out["answer"] = json.loads(text)
    except ValueError:
        out["error"] = "answer was not valid JSON: {}".format(text[:200])
    return out


NO_KEY = ("No Anthropic API key is set. In this terminal, run\n"
          "  export ANTHROPIC_API_KEY=<your key>\n"
          "(create a key at console.anthropic.com), then run this command again.")
BAD_KEY = "The Anthropic API refused the key in ANTHROPIC_API_KEY. Check it, set it again, and rerun."


def claude_client(anthropic):
    """The API client; exits with a plain message, before any work, if no key or token is set."""
    client = anthropic.Anthropic(max_retries=4)
    if not (client.api_key or client.auth_token or getattr(client, "_token_cache", None)):
        sys.exit(NO_KEY)
    return client


def git_commit():
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                              text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def cmd_run(args):
    if not TESTSET.exists():
        sys.exit("No test set yet. Run: python3 scripts/identify.py fetch")
    testset = json.loads(TESTSET.read_text(encoding="utf-8"))
    types = candidate_types(testset["parent"])
    type_ids = [t["type_id"] for t in types]
    names = {t["type_id"]: t["name"] for t in types}
    system = system_prompt(types)
    schema = answer_schema(type_ids)

    cases = [c for c in testset["cases"] if c.get("naip")]
    if args.cases:
        wanted = set(args.cases.split(","))
        cases = [c for c in cases if c["case"] in wanted or c["id"] in wanted]
    if args.limit:
        cases = cases[: args.limit]
    if not cases:
        sys.exit("No locations to run.")
    for c in cases:
        for kind in ("close", "context"):
            if not (CHIPS / "{}_{}.jpg".format(c["case"], kind)).exists():
                sys.exit("Missing image for {}. Run: python3 scripts/identify.py fetch".format(c["case"]))

    if args.dry_run:
        print(system)
        print("\n--- first request's user message ---")
        for b in user_content(cases[0]):
            print("[image]" if b["type"] == "image" else b["text"])
        print("\nWould send {} requests to {} at effort {}. Rough cost: ${:.2f}-{:.2f}.".format(
            len(cases), MODEL, args.effort, len(cases) * 0.03, len(cases) * 0.08))
        return

    try:
        import anthropic
    except ImportError:
        sys.exit("The anthropic package is missing. Install it with:\n"
                 "  python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements-identifier.txt\n"
                 "then run this script with .venv/bin/python.")
    client = claude_client(anthropic)

    run_id = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
    print("Run {}: {} locations, {} at effort {}.".format(run_id, len(cases), MODEL, args.effort))

    # Send the first request alone, so the dictionary is cached before the others start.
    results = {}

    def one(c):
        return c["case"], ask_claude(client, anthropic, system, schema, c, args.effort)

    def report(case, r):
        c = next(x for x in cases if x["case"] == case)
        a = r.get("answer") or {}
        mark = "error" if r.get("error") else ("ok" if a.get("predicted_type") == c["truth"] else "miss")
        print("  {:>3}/{} {} truth={} predicted={} ({}) {}".format(
            len(results), len(cases), case, c["truth"], a.get("predicted_type", "-"),
            a.get("confidence", "-"), r.get("error") or mark))

    try:
        case, r = one(cases[0])
        results[case] = r
        report(case, r)
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            for case, r in pool.map(one, cases[1:]):
                results[case] = r
                report(case, r)
    except anthropic.AuthenticationError:
        sys.exit(BAD_KEY)
    except KeyboardInterrupt:
        print("Stopped; saving the {} answers so far.".format(len(results)))

    rows = []
    for c in cases:
        if c["case"] not in results:
            continue
        r = results[c["case"]]
        a = r.get("answer") or {}
        rows.append({
            "case": c["case"], "id": c["id"], "title": c["title"], "truth": c["truth"],
            "truth_possible": c["truth_possible"], "lat": c["lat"], "lon": c["lon"],
            "naip": c.get("naip"), "chips": {k: v["site"] for k, v in c["chips"].items()},
            "chip_urls": {k: v["url"] for k, v in c["chips"].items()},
            "predicted": a.get("predicted_type"), "confidence": a.get("confidence"),
            "alternatives": a.get("alternative_types", []), "feature_visible": a.get("feature_visible"),
            "evidence": a.get("evidence", ""), "cue_feedback": a.get("cue_feedback", ""),
            "match": bool(a) and a.get("predicted_type") == c["truth"],
            "served_by": r.get("served_by"), "usage": r.get("usage"), "cost_usd": r.get("cost_usd", 0),
            "error": r.get("error"),
        })

    run = {
        "run_id": run_id,
        "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "model": MODEL, "effort": args.effort,
        "served_by": sorted({r["served_by"] for r in rows if r.get("served_by")}),
        "imagery": testset["imagery"], "close_m": CLOSE_M, "context_m": CONTEXT_M,
        "parent": testset["parent"], "types": type_ids, "type_names": names,
        "dictionary_hash": hashlib.sha1(system.encode("utf-8")).hexdigest()[:10],
        "git_commit": git_commit(),
        "cost_usd": round(sum(r["cost_usd"] or 0 for r in rows), 4),
        "summary": summarise(rows),
        "results": rows,
    }
    save_run(run)
    print_summary(run)


def save_run(run):
    RUNS.mkdir(parents=True, exist_ok=True)
    name = run["run_id"] + ".json"
    (RUNS / name).write_text(json.dumps(run, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    index_path = RUNS / "runs.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else []
    index = [r for r in index if r["run_id"] != run["run_id"]]
    s = run["summary"]
    index.insert(0, {"run_id": run["run_id"], "created": run["created"], "file": name, "model": run["model"],
                     "effort": run["effort"], "locations": s["locations"], "features": s["features"]["n"],
                     "correct": s["features"]["correct"], "cost_usd": run["cost_usd"]})
    index_path.write_text(json.dumps(index, indent=1) + "\n", encoding="utf-8")
    print("Saved {}".format((RUNS / name).relative_to(ROOT)))


# ---------- score ----------

def summarise(rows):
    feats = [r for r in rows if r["truth"] != "none" and not r["error"]]
    controls = [r for r in rows if r["truth"] == "none" and not r["error"]]
    by_type = defaultdict(lambda: {"n": 0, "correct": 0, "predicted": Counter()})
    for r in feats:
        t = by_type[r["truth"]]
        t["n"] += 1
        t["correct"] += r["match"]
        t["predicted"][r["predicted"]] += 1
    return {
        "locations": len(rows),
        "errors": sum(1 for r in rows if r["error"]),
        "features": {
            "n": len(feats),
            "correct": sum(r["match"] for r in feats),
            "in_alternatives": sum(1 for r in feats if not r["match"] and r["truth"] in (r["alternatives"] or [])),
            "unclear": sum(1 for r in feats if r["predicted"] == "unclear"),
            "said_none": sum(1 for r in feats if r["predicted"] == "none"),
            "wrong_type": sum(1 for r in feats if r["predicted"] not in (r["truth"], "unclear", "none")),
            "correct_high_confidence": sum(1 for r in feats if r["match"] and r["confidence"] == "high"),
            "certain_labels": {
                "n": sum(1 for r in feats if not r["truth_possible"]),
                "correct": sum(1 for r in feats if not r["truth_possible"] and r["match"]),
            },
        },
        "controls": {
            "n": len(controls),
            "said_none": sum(1 for r in controls if r["predicted"] == "none"),
            "unclear": sum(1 for r in controls if r["predicted"] == "unclear"),
            "false_positive": sum(1 for r in controls if r["predicted"] not in ("none", "unclear")),
        },
        "by_type": {k: {"n": v["n"], "correct": v["correct"], "predicted": dict(v["predicted"].most_common())}
                    for k, v in sorted(by_type.items())},
    }


def pct(a, b):
    return "{}/{} ({:.0f}%)".format(a, b, 100.0 * a / b) if b else "0/0"


def print_summary(run):
    s = run["summary"]
    f, c = s["features"], s["controls"]
    print("\n{} · {} at effort {} · ${:.2f}".format(run["run_id"], run["model"], run["effort"], run["cost_usd"]))
    print("Known features: {} correct; another {} had the right type as an alternative.".format(
        pct(f["correct"], f["n"]), f["in_alternatives"]))
    print("  wrong type {}, said none {}, unclear {}.".format(f["wrong_type"], f["said_none"], f["unclear"]))
    print("  Labels not marked 'possible': {} correct.".format(pct(f["certain_labels"]["correct"], f["certain_labels"]["n"])))
    print("Controls: {} said none, {} unclear, {} named a component (false positive).".format(
        pct(c["said_none"], c["n"]), c["unclear"], c["false_positive"]))
    if s["errors"]:
        print("Errors: {} (see the run file).".format(s["errors"]))
    print("By type:")
    for t, v in s["by_type"].items():
        print("  {:<28} {}  predicted: {}".format(t, pct(v["correct"], v["n"]),
                                                   ", ".join("{} {}".format(k, n) for k, n in v["predicted"].items())))


def cmd_score(args):
    index_path = RUNS / "runs.json"
    if not index_path.exists():
        sys.exit("No runs yet.")
    index = json.loads(index_path.read_text(encoding="utf-8"))
    name = args.run + ".json" if args.run else index[0]["file"]
    print_summary(json.loads((RUNS / name).read_text(encoding="utf-8")))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch", help="pick test locations and download NAIP images")
    f.add_argument("--parent", default="coal-mine-underground", help="test the components of this type")
    f.add_argument("--country", default="United States", help="NAIP covers the contiguous US only")
    f.add_argument("--controls", type=int, default=12, help="control points with no known feature")
    f.add_argument("--seed", type=int, default=42)
    f.add_argument("--workers", type=int, default=4)
    r = sub.add_parser("run", help="ask Claude to identify each location")
    r.add_argument("--effort", default="high", choices=["low", "medium", "high", "xhigh", "max"])
    r.add_argument("--limit", type=int, help="only the first N locations")
    r.add_argument("--cases", help="comma-separated case numbers or example ids")
    r.add_argument("--workers", type=int, default=4)
    r.add_argument("--dry-run", action="store_true", help="print the prompt; send nothing")
    s = sub.add_parser("score", help="print a saved run's scores")
    s.add_argument("run", nargs="?", help="run id (default: the latest)")
    args = p.parse_args()
    {"fetch": cmd_fetch, "run": cmd_run, "score": cmd_score}[args.cmd](args)


if __name__ == "__main__":
    main()
