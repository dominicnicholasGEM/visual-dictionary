#!/usr/bin/env python3
"""Area search: find new examples of a component type inside a bounding box.

  find    Download NAIP imagery (USDA, public domain, contiguous US only) for
          the box, and run a pre-filter with no AI: pad-sized patches of bare
          ground, found from NAIP's near-infrared band. Each patch becomes a
          candidate with a close-up and a context image. Known examples inside
          the box are checked against the candidates, to measure how many the
          pre-filter catches. Writes site/data/search/<name>.json.
  rank    Score each candidate with an open vision model (DINOv2) running on
          this computer: how closely its close-up resembles known examples of
          the target type from the dictionary (outside the box) and accepted
          finds, minus any resemblance to rejected ones. Free; needs PyTorch
          (scripts/requirements-local.txt). Re-run after each review round.
  check   Ask Claude about each candidate. Claude sees the dictionary entries
          for the component types, close-ups of known examples of the target
          type from outside the box as references, and the candidate's two
          images. Needs the anthropic package and an API key.
  review  Record your decisions: the Area search page downloads them as a CSV,
          and this saves them in data/reviews/<name>.csv and shows them on the
          page for everyone. Rejected candidates become "not this" references
          for later checks.
  score   Print a search's summary.

Candidates are reviewed on the site's Area search page: accepted ones go
through the Add page and the usual approval workflow, so they become new
examples, and later searches use them as references.

Examples:
  .venv/bin/python scripts/search.py find leer --bbox=-80.00,39.29,-79.91,39.345
  .venv/bin/python scripts/search.py rank leer
  .venv/bin/python scripts/search.py check leer --dry-run
  .venv/bin/python scripts/search.py check leer --limit 10
  .venv/bin/python scripts/search.py review leer ~/Downloads/leer-review.csv
  .venv/bin/python scripts/search.py score leer
"""
import argparse
import concurrent.futures
import csv
import datetime
import json
import math
import re
import sys
from pathlib import Path

import identify as idf  # shared NAIP and Claude helpers (scripts/identify.py)

ROOT = idf.ROOT
WORK = ROOT / "search"                     # NAIP blocks and full-size candidate images (not committed)
SITE_DATA = ROOT / "site" / "data" / "search"
SITE_IMG = ROOT / "site" / "search"        # small candidate close-ups shown on the site

BLOCK_M = 2000      # each NAIP download covers 2 km x 2 km ...
BLOCK_PX = 4000     # ... at 0.5 m per pixel
MARGIN_M = 600      # extra imagery around the box, so context images near its edge are complete
SITE_PX = 300

# Pre-filter settings (1 m grid). See README: "Area search". Tuned on the Leer box, where NAIP was
# flown in autumn: coloured leaves have a low NDVI (0.1-0.25), so grey colour is used as well as NDVI.
NDVI_BARE = 0.06        # bare ground and gravel are near 0
MAX_SAT = 0.25          # ... and grey: (max - min) / max of the true-colour bands; foliage is more saturated
MIN_BRIGHT = 90         # ... and not dark (water and shadow are also low NDVI and grey)
CLOSE_RADIUS_M = 2      # fills small gaps in a pad (fan housings, equipment, shadows)
OPEN_RADIUS_M = 4       # removes bare strips narrower than ~8 m (roads, tracks, streams)
MIN_AREA_M2 = 600       # smallest pad kept (the three isolated Leer shaft pads are 1,300-2,500 m²)
MAX_AREA_M2 = 8000      # largest (bigger is usually a quarry, mine yard, gas well pad, field or town)
MIN_FILL = 0.25         # patch area / its bounding box: drops long, winding shapes
MIN_VEG_AROUND = 0.6    # share of vegetation within 100 m: keeps isolated pads, drops towns and yards.
                        # Shafts inside a mine yard or town are missed; look at those yards directly.
FOUND_M = 75            # a known example counts as found if a candidate is this close


# ---------- geometry ----------

def merc(lat, lon):
    x = idf.R_EARTH * math.radians(lon)
    y = idf.R_EARTH * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return x, y


def unmerc(x, y):
    lon = math.degrees(x / idf.R_EARTH)
    lat = math.degrees(2 * math.atan(math.exp(y / idf.R_EARTH)) - math.pi / 2)
    return lat, lon


class Grid:
    """NAIP blocks covering the box plus a margin, in Web Mercator."""

    def __init__(self, bbox):
        self.bbox = bbox
        lon0, lat0, lon1, lat1 = bbox
        self.k = 1 / math.cos(math.radians((lat0 + lat1) / 2))   # mercator metres per ground metre
        x0, y0 = merc(lat0, lon0)
        x1, y1 = merc(lat1, lon1)
        m = MARGIN_M * self.k
        self.x0, self.y1 = x0 - m, y1 + m                          # top-left
        self.bm = BLOCK_M * self.k                                 # block size, mercator metres
        self.nx = math.ceil((x1 + m - self.x0) / self.bm)
        self.ny = math.ceil((self.y1 - (y0 - m)) / self.bm)
        self.px = self.bm / BLOCK_PX                               # mercator metres per pixel

    def block_bbox(self, row, col):
        bx0 = self.x0 + col * self.bm
        by1 = self.y1 - row * self.bm
        return bx0, by1 - self.bm, bx0 + self.bm, by1

    def to_pixel(self, lat, lon):
        """Pixel (column, row) in the full-resolution mosaic."""
        x, y = merc(lat, lon)
        return (x - self.x0) / self.px, (self.y1 - y) / self.px

    def to_latlon(self, col, row, scale=1):
        return unmerc(self.x0 + col * scale * self.px, self.y1 - row * scale * self.px)

    def area_km2(self):
        lon0, lat0, lon1, lat1 = self.bbox
        w = idf.distance_m(lat0, lon0, lat0, lon1)
        h = idf.distance_m(lat0, lon0, lat1, lon0)
        return w * h / 1e6


def block_url(grid, row, col, bands):
    bx0, by0, bx1, by1 = grid.block_bbox(row, col)
    q = {"bbox": "{:.2f},{:.2f},{:.2f},{:.2f}".format(bx0, by0, bx1, by1), "bboxSR": 3857, "imageSR": 3857,
         "size": "{0},{0}".format(BLOCK_PX), "format": "jpg", "compressionQuality": 90,
         "bandIds": bands, "f": "image"}
    return idf.NAIP + "/exportImage?" + idf.urllib.parse.urlencode(q)


def block_path(work, row, col, kind):
    return work / "blocks" / "r{}_c{}_{}.jpg".format(row, col, kind)


# ---------- find ----------

def load_known(bbox, types):
    lon0, lat0, lon1, lat1 = bbox
    out = []
    for r in idf.read_csv("catalog.csv"):
        if (r.get("status") or "published") != "published" or r["infra_type"] not in types:
            continue
        lat, lon = float(r["latitude"]), float(r["longitude"])
        if lat0 <= lat <= lat1 and lon0 <= lon <= lon1:
            out.append({"id": r["id"], "title": r["title"], "type": r["infra_type"], "lat": lat, "lon": lon})
    return out


def load_block(work, row, col, kind, bs, step):
    """A NAIP block as a float array, averaged down from 0.5 m to 1 m pixels."""
    import numpy as np
    from PIL import Image
    with Image.open(block_path(work, row, col, kind)) as im:
        a = np.asarray(im.convert("RGB"), dtype=np.float32)
    return a.reshape(bs, step, bs, step, 3).mean(axis=(1, 3))


def prefilter(grid, work):
    """Bare, bright, pad-shaped patches at 1 m. Returns candidate dicts."""
    import numpy as np
    from scipy import ndimage

    step = 2                                   # 0.5 m -> 1 m
    bs = BLOCK_PX // step
    bare = np.zeros((grid.ny * bs, grid.nx * bs), dtype=bool)
    veg = np.zeros_like(bare)
    for row in range(grid.ny):
        for col in range(grid.nx):
            ir = load_block(work, row, col, "nir", bs, step)       # bands: near-infrared, red, green
            rgb = load_block(work, row, col, "rgb", bs, step)
            ndvi = (ir[..., 0] - ir[..., 1]) / np.maximum(ir[..., 0] + ir[..., 1], 1)
            top, low = rgb.max(axis=-1), rgb.min(axis=-1)
            sat = (top - low) / np.maximum(top, 1)
            bright = rgb.mean(axis=-1)
            sl = (slice(row * bs, (row + 1) * bs), slice(col * bs, (col + 1) * bs))
            bare[sl] = (ndvi < NDVI_BARE) & (sat < MAX_SAT) & (bright > MIN_BRIGHT)
            veg[sl] = (ndvi > 0.1) | ((sat > 0.3) & (bright > 40))   # leaves, green or autumn-coloured

    m_per_px = step * grid.px / grid.k          # ground metres per pixel of the 1 m grid
    def disk(radius_m):
        r = max(1, round(radius_m / m_per_px))
        yy, xx = np.ogrid[-r:r + 1, -r:r + 1]
        return xx * xx + yy * yy <= r * r

    closed = ndimage.binary_closing(bare, structure=disk(CLOSE_RADIUS_M))
    opened = ndimage.binary_opening(closed, structure=disk(OPEN_RADIUS_M))
    labels, n = ndimage.label(opened)
    objs = ndimage.find_objects(labels)
    px_area = m_per_px ** 2
    lon0, lat0, lon1, lat1 = grid.bbox
    ring = int(round(100 / m_per_px))
    cands = []
    for i, sl in enumerate(objs, 1):
        if sl is None:
            continue
        mask = labels[sl] == i
        area = mask.sum() * px_area
        if not (MIN_AREA_M2 <= area <= MAX_AREA_M2):
            continue
        h, w = mask.shape
        fill = mask.sum() / float(h * w)
        if fill < MIN_FILL:
            continue
        cy, cx = ndimage.center_of_mass(mask)
        cy += sl[0].start
        cx += sl[1].start
        lat, lon = grid.to_latlon(cx, cy, scale=step)
        if not (lat0 <= lat <= lat1 and lon0 <= lon <= lon1):
            continue
        # Share of vegetation within 100 m: high for an isolated pad in forest or fields.
        y0, y1 = max(0, int(cy) - ring), min(veg.shape[0], int(cy) + ring)
        x0, x1 = max(0, int(cx) - ring), min(veg.shape[1], int(cx) + ring)
        around = float(veg[y0:y1, x0:x1].mean())
        if around < MIN_VEG_AROUND:
            continue
        cands.append({"lat": round(lat, 6), "lon": round(lon, 6), "area_m2": int(round(area, -1)),
                      "fill": round(float(fill), 2), "vegetation_around": round(around, 2)})
    # Isolated pads first: they are the likeliest shaft sites.
    cands.sort(key=lambda c: (-c["vegetation_around"], c["area_m2"]))
    return cands, int(bare.sum() * px_area)


_blocks = {}


def rgb_block(work, row, col):
    """A decoded RGB block, keeping the last few (candidates are cropped in block order)."""
    from PIL import Image
    k = (str(work), row, col)
    if k not in _blocks:
        if len(_blocks) >= 4:
            _blocks.pop(next(iter(_blocks)))
        with Image.open(block_path(work, row, col, "rgb")) as im:
            _blocks[k] = im.convert("RGB")
    return _blocks[k]


def crop(grid, work, lat, lon, ground_m, out_px):
    """A north-up square of the RGB mosaic, `ground_m` across, resized to out_px."""
    from PIL import Image
    cx, cy = grid.to_pixel(lat, lon)
    half = ground_m * grid.k / grid.px / 2
    left, top = int(round(cx - half)), int(round(cy - half))
    size = int(round(2 * half))
    canvas = Image.new("RGB", (size, size))
    for row in range(int(top // BLOCK_PX), int((top + size) // BLOCK_PX) + 1):
        for col in range(int(left // BLOCK_PX), int((left + size) // BLOCK_PX) + 1):
            if not (0 <= row < grid.ny and 0 <= col < grid.nx):
                continue
            im = rgb_block(work, row, col)
            bx, by = col * BLOCK_PX, row * BLOCK_PX
            box = (max(left, bx) - bx, max(top, by) - by,
                   min(left + size, bx + BLOCK_PX) - bx, min(top + size, by + BLOCK_PX) - by)
            if box[2] > box[0] and box[3] > box[1]:
                canvas.paste(im.crop(box), (box[0] + bx - left, box[1] + by - top))
    return canvas.resize((out_px, out_px), Image.LANCZOS)


def carry_reviews(name, cands):
    """After a new find, keep earlier decisions: match them to the new candidates by location."""
    path = REVIEWS / (name + ".csv")
    if not path.exists():
        return
    with path.open(newline="", encoding="utf-8") as f:
        old = list(csv.DictReader(f))
    for r in old:
        lat, lon = float(r["lat"]), float(r["lon"])
        c = min(cands, key=lambda c: idf.distance_m(lat, lon, c["lat"], c["lon"]), default=None)
        if c and idf.distance_m(lat, lon, c["lat"], c["lon"]) <= 30:
            r["candidate"] = c["id"]
            c["review"] = {"decision": r["decision"], "note": r.get("note", "")}
        else:
            r["candidate"] = "gone-" + r["candidate"].replace("gone-", "")   # kept for the record
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=REVIEW_COLUMNS, lineterminator="\n")
        w.writeheader()
        w.writerows({k: r.get(k, "") for k in REVIEW_COLUMNS} for r in old)


def cmd_find(args):
    name = slug(args.name)
    bbox = [float(v) for v in args.bbox.split(",")]
    if len(bbox) != 4 or bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        sys.exit("--bbox must be min_lon,min_lat,max_lon,max_lat")
    types = {t["type_id"] for t in idf.candidate_types(args.parent)}
    if args.target not in types:
        sys.exit("--target must be one of: " + ", ".join(sorted(types)))
    grid = Grid(bbox)
    if grid.area_km2() > args.max_km2:
        sys.exit("The box is {:.0f} km²; the limit is {} km² (--max-km2). Large boxes take long to download."
                 .format(grid.area_km2(), args.max_km2))
    work = WORK / name
    naip = idf.naip_info((bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2)
    if not naip:
        sys.exit("No NAIP imagery at the centre of the box. NAIP covers the contiguous US only.")
    print("{}: {:.1f} km², {} NAIP blocks of 2 km (imagery {} and nearby years).".format(
        name, grid.area_km2(), grid.nx * grid.ny, naip["date"]))

    jobs = [(row, col, kind, bands) for row in range(grid.ny) for col in range(grid.nx)
            for kind, bands in (("rgb", "0,1,2"), ("nir", "3,0,1"))]

    def get(job):
        row, col, kind, bands = job
        idf.download(block_url(grid, row, col, bands), block_path(work, row, col, kind))
        return job

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i, _ in enumerate(pool.map(get, jobs), 1):
            if i % 10 == 0 or i == len(jobs):
                print("  downloaded {}/{}".format(i, len(jobs)))

    cands, bare_m2 = prefilter(grid, work)
    print("Pre-filter: {} candidate patches ({:.2f} km² of bare ground in all).".format(len(cands), bare_m2 / 1e6))
    if args.preview:                       # for tuning the settings: report and stop, writing nothing
        for k in load_known(bbox, types):
            d = min((idf.distance_m(k["lat"], k["lon"], c["lat"], c["lon"]) for c in cands), default=None)
            print("  {:<30} nearest candidate {} m{}".format(k["id"], round(d) if d is not None else "-",
                                                             "" if d is not None and d <= FOUND_M else "  (missed)"))
        return

    (work / "chips").mkdir(parents=True, exist_ok=True)
    (SITE_IMG / name).mkdir(parents=True, exist_ok=True)
    for i, c in enumerate(cands, 1):
        c["id"] = "c{:04d}".format(i)
    # Crop in block order, so each block is decoded about once.
    for c in sorted(cands, key=lambda c: tuple(int(v // BLOCK_PX) for v in reversed(grid.to_pixel(c["lat"], c["lon"])))):
        close = crop(grid, work, c["lat"], c["lon"], idf.CLOSE_M, idf.CLOSE_PX)
        close.save(work / "chips" / (c["id"] + "_close.jpg"), quality=88)
        crop(grid, work, c["lat"], c["lon"], idf.CONTEXT_M, idf.CONTEXT_PX).save(
            work / "chips" / (c["id"] + "_context.jpg"), quality=88)
        close.resize((SITE_PX, SITE_PX)).save(SITE_IMG / name / (c["id"] + ".jpg"), quality=78, optimize=True)
        c["image"] = "search/{}/{}.jpg".format(name, c["id"])

    carry_reviews(name, cands)
    known = load_known(bbox, types)
    for k in known:
        near = min(cands, key=lambda c: idf.distance_m(k["lat"], k["lon"], c["lat"], c["lon"]), default=None)
        k["nearest_candidate"] = near["id"] if near else None
        k["distance_m"] = round(idf.distance_m(k["lat"], k["lon"], near["lat"], near["lon"])) if near else None
        k["found"] = bool(near) and k["distance_m"] <= FOUND_M

    search = {
        "name": name, "title": args.title or name, "bbox": bbox, "target": args.target, "parent": args.parent,
        "created": now(), "imagery": idf.NAIP_NAME, "naip_date": naip["date"],
        "area_km2": round(grid.area_km2(), 1),
        "prefilter": {"ndvi_bare": NDVI_BARE, "max_sat": MAX_SAT, "min_bright": MIN_BRIGHT,
                      "close_radius_m": CLOSE_RADIUS_M, "open_radius_m": OPEN_RADIUS_M,
                      "min_area_m2": MIN_AREA_M2, "max_area_m2": MAX_AREA_M2, "min_fill": MIN_FILL,
                      "min_vegetation_around": MIN_VEG_AROUND},
        "known": known, "candidates": cands, "check": None,
    }
    save(search)
    print_summary(search)


# ---------- check ----------

REVIEWS = ROOT / "data" / "reviews"         # review decisions, one CSV per search (committed)
REFS = WORK / "_refs"                        # NAIP close-ups of reference examples (not committed)


def read_reviews():
    """Every committed review decision: {(search, candidate): row}."""
    out = {}
    for path in sorted(REVIEWS.glob("*.csv")):
        with path.open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                out[(r["search"], r["candidate"])] = r
    return out


def ref_chip(ex):
    """NAIP close-up of a catalog example, downloaded once."""
    path = REFS / (ex["id"] + "_close.jpg")
    idf.download(idf.chip_url(float(ex["latitude"]), float(ex["longitude"]), idf.CLOSE_M, idf.CLOSE_PX), path)
    return path


def review_chip(r):
    """NAIP close-up of a reviewed candidate: the search's own image if it's on this computer, else downloaded once."""
    own = WORK / r["search"] / "chips" / (r["candidate"] + "_close.jpg")
    if own.exists():
        return own
    path = REFS / "{}_{:.5f}_{:.5f}_close.jpg".format(r["search"], float(r["lat"]), float(r["lon"]))
    idf.download(idf.chip_url(float(r["lat"]), float(r["lon"]), idf.CLOSE_M, idf.CLOSE_PX), path)
    return path


def references(target, bbox, n_pos, n_neg, names):
    """Reference close-ups: examples of the target type from the dictionary, outside the box, and
    things that are not the target: other component types and candidates a reviewer rejected.
    Examples confirmed by a person (found by an area search, or high confidence) come first, so
    each review round gives Claude better references."""
    lon0, lat0, lon1, lat1 = bbox
    inside = lambda r: lon0 <= float(r["longitude"]) <= lon1 and lat0 <= float(r["latitude"]) <= lat1
    catalog = [r for r in idf.read_csv("catalog.csv")
               if (r.get("status") or "published") == "published" and r["country"] == "United States"
               and not inside(r) and "possible" not in r["title"].lower()]

    def confirmed(r):
        return "found by area search" in r.get("tags", "") or r.get("confidence") == "high"

    taken = []                                   # places already used: one picture per place

    def apart(r):
        lat, lon = float(r["latitude"]), float(r["longitude"])
        return all(idf.distance_m(lat, lon, a, b) > 150 for a, b in taken)

    def spread(rows, n, key):
        """Up to n rows, one per `key` value before any seconds, none within 150 m of another."""
        picked, seen = [], set()
        for second in (False, True):
            for r in rows:
                if len(picked) == n:
                    return picked
                if r in picked or (key(r) in seen and not second) or not apart(r):
                    continue
                picked.append(r)
                seen.add(key(r))
                taken.append((float(r["latitude"]), float(r["longitude"])))
        return picked

    pos = sorted((r for r in catalog if r["infra_type"] == target), key=lambda r: (not confirmed(r), r["id"]))
    pos = spread(pos, n_pos, lambda r: r.get("facility_name") or r["id"])
    refs_pos = [{"label": names[target], "path": ref_chip(r), "source": r["id"]} for r in pos]

    rejected = [r for r in read_reviews().values() if r["decision"] == "rejected"]
    refs_neg = []
    for r in rejected[: n_neg // 2]:
        refs_neg.append({"label": "not a {}: rejected by a reviewer{}".format(
            names[target].lower(), " ({})".format(r["note"]) if r.get("note") else ""),
            "path": review_chip(r), "source": "{}/{}".format(r["search"], r["candidate"])})
    others = spread(sorted((r for r in catalog if r["infra_type"] in names and r["infra_type"] != target),
                           key=lambda r: (not confirmed(r), r["id"])), n_neg - len(refs_neg), lambda r: r["infra_type"])
    refs_neg += [{"label": names[r["infra_type"]], "path": ref_chip(r), "source": r["id"]} for r in others]
    return refs_pos, refs_neg


def check_prompt(types, target):
    base = idf.system_prompt(types)
    name = next(t["name"] for t in types if t["type_id"] == target)
    return base.replace(
        "Decide which kind of mine component, if any, is at the centre.",
        "This time the locations are candidates from an automatic search for new {0} sites: patches of bare "
        "ground picked out by a simple filter. Most will be something else, such as a gas well pad, a farm "
        "building, a logging clearing or a quarry. Decide which kind of mine component, if any, is at the centre. "
        "Before the candidate you will see reference close-ups of known examples, some of a {0} and some of other "
        "things.".format(name.lower()),
    ).replace(
        "- The location is the centre of both images. Its coordinates were taken from maps and may be off by up to "
        "about 50 m, so judge the feature nearest the centre.",
        "- The centre of both images is the middle of the bare patch the filter found. Judge the feature on that "
        "patch or right next to it.",
    ).replace(
        "- Some locations are controls with no known component nearby. If nothing near the centre matches a component "
        "type, answer \"none\". If the imagery doesn't let you decide, answer \"unclear\". Don't pick a type just to give one.",
        "- Most candidates are not mine components. Don't pick a type just to give one.",
    ).replace(
        '- predicted_type: the id of the type that best matches the feature at the centre, or "none" or "unclear".',
        '- predicted_type: the id of the type that best matches the feature at the centre; "other" if there is a '
        'built feature that is not a mine component (a gas well pad, house, farm, quarry, substation); "none" if '
        'there is no built feature; "unclear" if the imagery doesn\'t let you decide.',
    )


def reference_content(refs):
    content = [{"type": "text", "text": "Reference close-ups, each {} m across, from NAIP:".format(idf.CLOSE_M)}]
    for i, r in enumerate(refs, 1):
        content.append({"type": "text", "text": "Reference {}: {}, at the centre.".format(i, r["label"])})
        content.append(idf.image_block(r["path"]))
    content[-1]["cache_control"] = {"type": "ephemeral"}   # the references are the same in every request
    return content


def candidate_content(work, c, naip_date):
    return [
        {"type": "text", "text": "Candidate. Image 1: close-up, {} m across. NAIP image from about {}.".format(
            idf.CLOSE_M, naip_date)},
        idf.image_block(work / "chips" / (c["id"] + "_close.jpg")),
        {"type": "text", "text": "Image 2: context view, {} m across.".format(idf.CONTEXT_M)},
        idf.image_block(work / "chips" / (c["id"] + "_context.jpg")),
        {"type": "text", "text": "Which component type, if any, is at the centre of the candidate?"},
    ]


def cmd_check(args):
    search = load(args.name)
    work = WORK / search["name"]
    types = idf.candidate_types(search["parent"])
    type_ids = [t["type_id"] for t in types]
    schema = idf.answer_schema(type_ids)
    schema["properties"]["predicted_type"]["enum"] = type_ids + ["other", "none", "unclear"]
    system = check_prompt(types, search["target"])
    if not args.dry_run:                      # check the key before downloading anything
        try:
            import anthropic
        except ImportError:
            sys.exit("The anthropic package is missing: .venv/bin/pip install -r scripts/requirements-search.txt")
        client = idf.claude_client(anthropic)
    names = {t["type_id"]: t["name"] for t in types}
    print("Getting reference images (the first time, from NAIP: this can take a few minutes)...")
    pos, neg = references(search["target"], search["bbox"], args.refs, args.negatives, names)
    refs = reference_content(pos + neg)

    todo = [c for c in search["candidates"] if args.recheck or not c.get("answer")]
    if args.limit:
        todo = todo[: args.limit]
    for c in todo:
        if not (work / "chips" / (c["id"] + "_close.jpg")).exists():
            sys.exit("Missing images for {}. Run find again.".format(c["id"]))
    if not todo:
        sys.exit("Every candidate already has an answer (use --recheck to ask again).")

    if args.dry_run:
        print(system)
        print("\n--- references ---")
        for b in refs:
            print("[image]" if b["type"] == "image" else b["text"])
        print("\n--- then, per candidate ---")
        for b in candidate_content(work, todo[0], search["naip_date"]):
            print("[image]" if b["type"] == "image" else b["text"])
        print("\nWould check {} candidates with {} at effort {}. Rough cost: ${:.2f}-{:.2f}.".format(
            len(todo), idf.MODEL, args.effort, len(todo) * 0.03, len(todo) * 0.08))
        return

    def ask(c):
        content = refs + candidate_content(work, c, search["naip_date"])
        try:
            r = client.beta.messages.create(
                model=idf.MODEL, max_tokens=16000,
                betas=["server-side-fallback-2026-07-01"], fallbacks="default",
                system=system,
                messages=[{"role": "user", "content": content}],
                output_config={"effort": args.effort, "format": {"type": "json_schema", "schema": schema}},
            )
        except anthropic.AuthenticationError:
            raise
        except (anthropic.APIStatusError, anthropic.APIConnectionError) as e:
            return c, {"error": str(e)[:300]}
        u = r.usage
        usage = {k: getattr(u, k, 0) or 0 for k in
                 ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")}
        out = {"served_by": r.model, "cost_usd": round(idf.cost(usage), 5)}
        if r.stop_reason in ("refusal", "max_tokens"):
            out["error"] = "stopped: " + r.stop_reason
            return c, out
        text = next((b.text for b in r.content if b.type == "text"), "")
        try:
            out["answer"] = json.loads(text)
        except ValueError:
            out["error"] = "answer was not valid JSON"
        return c, out

    print("Checking {} candidates with {} ({} references, {} negatives).".format(
        len(todo), idf.MODEL, len(pos), len(neg)))
    done = 0
    try:
        first = ask(todo[0])                                    # caches the references before the rest start
        results = [first]
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            for res in pool.map(ask, todo[1:]):
                results.append(res)
                done = len(results)
                if done % 10 == 0:
                    print("  {}/{}".format(done, len(todo)))
    except anthropic.AuthenticationError:
        sys.exit(idf.BAD_KEY)

    for c, out in results:
        a = out.get("answer") or {}
        c["answer"] = {"predicted": a.get("predicted_type"), "confidence": a.get("confidence"),
                       "alternatives": a.get("alternative_types", []), "evidence": a.get("evidence", ""),
                       "cue_feedback": a.get("cue_feedback", ""), "error": out.get("error"),
                       "served_by": out.get("served_by"), "cost_usd": out.get("cost_usd", 0)}
    search["check"] = {
        "checked": now(), "model": idf.MODEL, "effort": args.effort,
        "references": [r["source"] for r in pos], "negatives": [r["source"] for r in neg],
        "cost_usd": round(sum((c.get("answer") or {}).get("cost_usd") or 0 for c in search["candidates"]), 4),
        "git_commit": idf.git_commit(),
    }
    save(search)
    print_summary(search)


# ---------- rank (local model, no API) ----------

def cmd_rank(args):
    """Score every candidate by how closely it resembles known examples, with an open vision model
    running on this computer. Free, and quick once the imagery is downloaded."""
    try:
        import numpy as np
        import torch, torchvision, transformers  # noqa: F401  (only to check they're installed)
    except ImportError:
        sys.exit("The local model needs PyTorch: .venv/bin/pip install -r scripts/requirements-local.txt")
    import time
    import local_model as lm

    search = load(args.name)
    work = WORK / search["name"]
    cands = search["candidates"]
    paths = [work / "chips" / (c["id"] + "_close.jpg") for c in cands]
    missing = [c["id"] for c, p in zip(cands, paths) if not p.exists()]
    if missing:
        sys.exit("Missing images for {} candidates (e.g. {}). Run find again.".format(len(missing), missing[0]))
    names = {t["type_id"]: t["name"] for t in idf.candidate_types(search["parent"])}

    # Positives: dictionary examples of the target outside the box (the known ones inside it are held
    # out, so they test the ranking), plus candidates accepted in any review. Negatives: rejected ones.
    print("Getting reference images (the first time, from NAIP: this can take a few minutes)...")
    pos, _ = references(search["target"], search["bbox"], 10 ** 6, 0, names)
    pos = [{"path": r["path"], "source": r["source"]} for r in pos]
    known = [(k["lat"], k["lon"]) for k in search["known"]]
    near = lambda r, pts, m: any(idf.distance_m(float(r["lat"]), float(r["lon"]), a, b) <= m for a, b in pts)
    taken = [(float(e["latitude"]), float(e["longitude"])) for e in idf.read_csv("catalog.csv")
             if e["id"] in {p["source"] for p in pos}]
    neg = []
    for r in read_reviews().values():
        if r["decision"] == "accepted" and not near(r, taken, 150) \
                and not (r["search"] == search["name"] and near(r, known, FOUND_M)):
            pos.append({"path": review_chip(r), "source": "{}/{}".format(r["search"], r["candidate"])})
        elif r["decision"] == "rejected":
            neg.append({"path": review_chip(r), "source": "{}/{}".format(r["search"], r["candidate"])})
    if not pos:
        sys.exit("No examples of {} to compare with.".format(search["target"]))

    t0 = time.time()
    embed = lm.Embedder(WORK / "_local" / (lm.MODEL.split("/")[-1] + ".npz"))
    print("Fingerprinting {} reference images and {} candidates with {} on this computer...".format(
        len(pos) + len(neg), len(cands), lm.MODEL))
    P = embed([r["path"] for r in pos])
    N = embed([r["path"] for r in neg]) if neg else None
    X = embed(paths, progress=lambda n, total: print("  {}/{}".format(n, total)))
    scores, best_pos, best_neg, penalty = lm.similarity_scores(X, P, N, k=args.k)
    order = np.argsort(-scores)
    for r, i in enumerate(order, 1):
        cands[i]["local"] = {
            "rank": r, "score": round(float(scores[i]), 4), "like": pos[best_pos[i]]["source"],
            "like_rejected": neg[best_neg[i]]["source"] if penalty[i] > 0 else None,
        }
    search["rank"] = {
        "ranked": now(), "model": lm.MODEL, "crop_m": round(idf.CLOSE_M * lm.CROP_FRACTION), "views": lm.VIEWS,
        "k": args.k, "references": [r["source"] for r in pos], "negatives": [r["source"] for r in neg],
        "seconds": round(time.time() - t0, 1), "git_commit": idf.git_commit(),
    }
    save(search)
    print_summary(search)
    known_at = {k["nearest_candidate"]: k["id"] for k in search["known"] if k["found"]}
    print("\nTop {} by the local model:".format(args.show))
    for i in order[: args.show]:
        c = cands[i]
        print("  {:>3}. {}  score {:.3f}  most like {}{}{}".format(
            c["local"]["rank"], c["id"], c["local"]["score"], c["local"]["like"],
            "  (known: {})".format(known_at[c["id"]]) if c["id"] in known_at else "",
            "  (also like rejected {})".format(c["local"]["like_rejected"]) if c["local"]["like_rejected"] else ""))


# ---------- review ----------

REVIEW_COLUMNS = ["search", "candidate", "lat", "lon", "decision", "note", "claude_predicted", "claude_confidence", "reviewed"]


def cmd_review(args):
    """Record review decisions from the CSV the Area search page downloads."""
    search = load(args.name)
    by_id = {c["id"]: c for c in search["candidates"]}
    path = REVIEWS / (search["name"] + ".csv")
    rows = {}
    if path.exists():
        with path.open(newline="", encoding="utf-8") as f:
            rows = {r["candidate"]: r for r in csv.DictReader(f)}
    with open(args.csv, newline="", encoding="utf-8-sig") as f:
        incoming = list(csv.DictReader(f))
    n = 0
    for r in incoming:
        if r.get("search") and r["search"] != search["name"]:
            sys.exit("{} holds decisions for the search '{}', not '{}'.".format(args.csv, r["search"], search["name"]))
        c = by_id.get(r.get("candidate", ""))
        if not c:
            sys.exit("Unknown candidate in {}: {}".format(args.csv, r.get("candidate")))
        if r.get("decision") not in ("accepted", "rejected", "unsure", ""):
            sys.exit("Unknown decision for {}: {}".format(c["id"], r.get("decision")))
        if not r.get("decision"):
            rows.pop(c["id"], None)
            continue
        a = c.get("answer") or {}
        rows[c["id"]] = {"search": search["name"], "candidate": c["id"], "lat": c["lat"], "lon": c["lon"],
                         "decision": r["decision"], "note": (r.get("note") or "").strip(),
                         "claude_predicted": a.get("predicted") or "", "claude_confidence": a.get("confidence") or "",
                         "reviewed": r.get("reviewed") or now()[:10]}
        n += 1
    REVIEWS.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=REVIEW_COLUMNS, lineterminator="\n")
        w.writeheader()
        for cid in sorted(rows):
            w.writerow({k: rows[cid].get(k, "") for k in REVIEW_COLUMNS})
    for c in search["candidates"]:
        r = rows.get(c["id"])
        c["review"] = {"decision": r["decision"], "note": r.get("note", "")} if r else None
    save(search)
    print("Recorded {} decisions in {}.".format(n, path.relative_to(ROOT)))
    print_summary(search)


# ---------- files ----------

def slug(s):
    s = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    if not s:
        sys.exit("Give the search a name, e.g. leer.")
    return s


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load(name):
    path = SITE_DATA / (slug(name) + ".json")
    if not path.exists():
        sys.exit("No search called {}. Run find first.".format(name))
    return json.loads(path.read_text(encoding="utf-8"))


def summary(s):
    cands = s["candidates"]
    answered = [c for c in cands if (c.get("answer") or {}).get("predicted")]
    hits = [c for c in answered if c["answer"]["predicted"] == s["target"]]
    known_t = [k for k in s["known"] if k["type"] == s["target"]]
    by_id = {c["id"]: c for c in cands}
    confirmed = [k for k in known_t if k["found"] and
                 ((by_id.get(k["nearest_candidate"]) or {}).get("answer") or {}).get("predicted") == s["target"]]
    return {
        "candidates": len(cands), "checked": len(answered), "target_hits": len(hits),
        "target_hits_high": sum(1 for c in hits if c["answer"]["confidence"] == "high"),
        "known_target": len(known_t), "known_found_by_prefilter": sum(1 for k in known_t if k["found"]),
        "known_confirmed_by_claude": len(confirmed) if answered else None,
        "known_local_ranks": sorted((by_id.get(k["nearest_candidate"]) or {}).get("local", {}).get("rank", 0)
                                    for k in known_t if k["found"]) if s.get("rank") else None,
        "accepted": sum(1 for c in cands if (c.get("review") or {}).get("decision") == "accepted"),
        "rejected": sum(1 for c in cands if (c.get("review") or {}).get("decision") == "rejected"),
    }


def save(s):
    s["summary"] = summary(s)
    SITE_DATA.mkdir(parents=True, exist_ok=True)
    (SITE_DATA / (s["name"] + ".json")).write_text(json.dumps(s, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    index_path = SITE_DATA / "searches.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else []
    index = [x for x in index if x["name"] != s["name"]]
    index.insert(0, {"name": s["name"], "title": s["title"], "file": s["name"] + ".json", "target": s["target"],
                     "created": s["created"], "area_km2": s["area_km2"], **s["summary"]})
    index_path.write_text(json.dumps(index, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Saved {}".format((SITE_DATA / (s["name"] + ".json")).relative_to(ROOT)))


def print_summary(s):
    m = s["summary"]
    print("\n{} · target {} · {} km²".format(s["title"], s["target"], s["area_km2"]))
    print("Pre-filter: {} candidates.".format(m["candidates"]))
    print("Known {} in the box: {}; within {} m of a candidate: {}.".format(
        s["target"], m["known_target"], FOUND_M, m["known_found_by_prefilter"]))
    for k in s["known"]:
        print("  {:<30} {:<24} nearest candidate {} at {} m{}".format(
            k["id"], k["type"], k["nearest_candidate"], k["distance_m"], "" if k["found"] else "  (missed)"))
    if m["checked"]:
        print("Claude: {} checked; {} called {} ({} with high confidence). Known ones confirmed: {}/{}.".format(
            m["checked"], m["target_hits"], s["target"], m["target_hits_high"],
            m["known_confirmed_by_claude"], m["known_target"]))
    if m.get("known_local_ranks") is not None:
        r = s["rank"]
        print("Local model ({}, {} references, {} rejected): known ones ranked {} of {}. Took {} s.".format(
            r["model"], len(r["references"]), len(r["negatives"]),
            ", ".join(str(x) for x in m["known_local_ranks"]) or "-", m["candidates"], r["seconds"]))
    if m["accepted"] or m["rejected"]:
        print("Review: {} accepted, {} rejected.".format(m["accepted"], m["rejected"]))


def cmd_score(args):
    print_summary(load(args.name))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("find", help="download NAIP for a box and find candidate patches")
    f.add_argument("name", help="short name for the search, e.g. leer")
    f.add_argument("--bbox", required=True, help="min_lon,min_lat,max_lon,max_lat")
    f.add_argument("--title", help="readable title for the site")
    f.add_argument("--target", default="mine-ventilation-shaft", help="type to look for")
    f.add_argument("--parent", default="coal-mine-underground")
    f.add_argument("--max-km2", type=float, default=150)
    f.add_argument("--workers", type=int, default=6)
    f.add_argument("--preview", action="store_true", help="report candidates and known examples found, write nothing")
    c = sub.add_parser("check", help="ask Claude about each candidate")
    c.add_argument("name")
    c.add_argument("--effort", default="high", choices=["low", "medium", "high", "xhigh", "max"])
    c.add_argument("--refs", type=int, default=6, help="reference examples of the target type")
    c.add_argument("--negatives", type=int, default=4, help="reference examples of other things")
    c.add_argument("--limit", type=int)
    c.add_argument("--recheck", action="store_true", help="ask again about candidates already answered")
    c.add_argument("--workers", type=int, default=4)
    c.add_argument("--dry-run", action="store_true")
    k = sub.add_parser("rank", help="score candidates with a vision model on this computer (free, no API)")
    k.add_argument("name")
    k.add_argument("--k", type=int, default=3, help="compare with this many of the most similar examples")
    k.add_argument("--show", type=int, default=20, help="print this many of the top candidates")
    r = sub.add_parser("review", help="record decisions from the CSV the Area search page downloads")
    r.add_argument("name")
    r.add_argument("csv", help="the downloaded review CSV")
    s = sub.add_parser("score", help="print a search's summary")
    s.add_argument("name")
    args = p.parse_args()
    {"find": cmd_find, "rank": cmd_rank, "check": cmd_check, "review": cmd_review, "score": cmd_score}[args.cmd](args)


if __name__ == "__main__":
    main()
