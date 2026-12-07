# Visual Dictionary of Infrastructure

A searchable visual dictionary that helps researchers recognise energy infrastructure and other common features in satellite imagery.

> **About this copy.** This repository is a copy of [amaliallgem/visual-dictionary](https://github.com/amaliallgem/visual-dictionary), extended to show how **components inside a facility** can sit alongside whole facilities. It adds 14 coal mine component types (ventilation shafts, gas drainage wells, flares and more) and 135 examples from Global Energy Monitor's coal mine boundaries and methane sources research (version 1.0.1). See [What this copy adds](#what-this-copy-adds).

- **94 infrastructure types** in 11 categories. They cover every kind of site in Global Energy Monitor's asset trackers (coal, oil and gas, LNG, power, heavy industry and more), plus related features such as railways, jetties and ships.
- Each type is a **dictionary entry**: a definition, other names, a "how to recognise it" list, and links to the GEM trackers that cover it.
- Each **example** is a real location shown on **live Esri World Imagery** (Leaflet). **No imagery is stored or redistributed.**
- **227 examples across 48 types**, mostly drawn from GEM tracker data and GEM research. Only operating sites whose location GEM records as *exact* were used, where the tracker records accuracy. Every one was checked on the imagery.
- A built-in **Add an example** page lets anyone propose new examples, with no coding needed.
- The app is a free, open-source **static website**, with no server or database. It's hosted on GitHub Pages.

## The app

| View | What it shows |
|---|---|
| **Browse** | Example cards, each with a live satellite "cover". Filter by category, country or GEM tracker, search, and sort. |
| **A–Z index** | Every type alphabetically, with a letter jump bar. Types without examples are greyed out, so gaps are visible. |
| **By category** | Types grouped by sector, each tile showing its cover example. |
| **Map** | All examples on one world map, coloured by category. Click categories to show only those, then narrow by type, continent and country; each choice shows its count and the map zooms to it. |
| **Type page** | The dictionary entry, with a large interactive map of its cover example and every example below it. |
| **Example page** | A full interactive map with scale bar, reset button and optional place labels; details; links to the GEM.wiki page, Google Maps, Google Earth and OpenStreetMap. |
| **+ Add** | Frame a site on the map, fill in a short form and submit it (see below). |

The site follows each visitor's light or dark device setting. The **Dark / Light** button in the header switches it, and the browser remembers the choice. To change the default for everyone, set `theme` in `site/config.js` to `"light"` or `"dark"` (`"auto"` follows the device).

## What this copy adds

- **Component types.** `data/taxonomy.csv` has a new `parent_type` column. A type with a parent is a component found inside that kind of facility. Component pages link to their parent, and a facility page lists its components. Open the *Underground coal mine* entry to see this.
- **Coal mine components.** A new category with 14 types, taken from the subcategories of GEM's coal mine methane sources data dictionary. The "how to recognise it" lists for these types are first drafts and need review by someone who knows the infrastructure.
- **135 component examples**, imported with `scripts/import_cmm_dictionary.py`. One spreadsheet example (a drainage pipeline) has no single location and was skipped.
- **New example fields** in `data/catalog.csv`: `source_id` (the feature ID in the source dataset), `source_date`, `imagery_date`, `coordinates_precision` and `confidence`. Examples whose description says "possible" or similar are marked `uncertain` and show a badge.
- **Not yet checked on Esri imagery.** The imported examples were identified on Google Earth Pro, sometimes on older imagery. They are tagged `needs imagery check` until someone confirms the feature is visible on the Esri imagery shown here. `imagery_date` is blank for the same reason.

Before the **+ Add** page can submit to this repository, set `repo` in `site/config.js` and create the `new-example`, `edit-example`, `edit-type` and `approved` labels.

## Adding examples (no coding)

1. Open the app's **+ Add** page, or the **+ Add an example** link on any type page.
2. Paste coordinates, a Google Maps link or a place name, then pan and zoom until the feature fills the frame. The view is saved exactly as framed: centre and zoom.
3. Pick the type and fill in the title. Country and region fill in automatically.
4. Press **Submit on GitHub**. This opens a pre-filled GitHub issue; press *Create*. To add several sites, use **Add to my list** and submit them together.
5. A maintainer checks the location and adds the **`approved`** label. A GitHub Action then adds the rows to `data/catalog.csv`, checks them, redeploys the site and closes the issue.

People without a GitHub account can use **Download CSV** and email the file to a maintainer.

## Editing an example or a dictionary entry

Editing is limited to admins for now: people with write access to this repository. (Later this could open up to registered users; `canEdit()` in `site/app.js` is the one place that decides.)

**Signing in.** Create a read-only GitHub token at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new): a *fine-grained* token, *Public repositories* access, no permissions. Then open **Admin sign-in** in the site's footer and paste it. The site asks GitHub who you are and whether you have write access here, and shows your name in the header. The token can't change anything; it's kept in this browser only, and **Sign out** removes it.

1. On the example's page, press **✎ Edit this example**. The same form opens with the example's details and map view filled in, plus its source ID, source date and coordinate precision.
2. Change any fields or reframe the map, and say why in **Why the change?**.
3. Press **Submit edit on GitHub**, then *Create*. The issue lists each changed field before and after, and is labelled `edit-example`.
4. Because an admin opened it, the GitHub Action applies it straight away: it replaces that example's row in `data/catalog.csv` (its id stays the same), checks it, commits it with the issue, editor and reason in the commit message, redeploys the site and closes the issue. An edit issue opened by anyone else isn't applied, even if someone adds `approved`: the workflow checks the author's access itself and comments to say so.

**Dictionary entries** (a type's name, definition, other names and the "How to recognise" cues) work the same way. On the type's page, press **✎ Edit this entry**; the cues are one per line. Submitting opens an issue labelled `edit-type`, and the workflow replaces that type's row in `data/taxonomy.csv`.

To edit directly instead, change the row in `data/catalog.csv` or `data/taxonomy.csv` and run `python3 scripts/build.py`.

## Revision history

Each example page and each type page has a **History** section listing every version of that example or entry, newest first: when it was added or edited, by whom, why, and a before-and-after table of the fields that changed, with links to the commit and the issue. It's built by `scripts/build.py` from the git history of `data/catalog.csv` and `data/taxonomy.csv`, so it covers changes made any way (through the site or by editing the CSV directly), and nothing extra is stored.

To undo an erroneous edit, an admin presses **Restore this version** on an older version. That opens the Edit form filled with that version exactly, with the reason set to "Restore the version of …"; submitting it goes through the same steps as any edit. Nothing is ever deleted from the history: the restore becomes a new version on top, so it can be undone too.

The publish workflow checks out the full git history for this (`fetch-depth: 0`). In a shallow clone `build.py` warns and the history shows only recent versions.

## How it's organised

```
data/
  categories.csv     sectors (id, name, colour, description)
  gem_trackers.csv   Global Energy Monitor trackers (id, name, url)
  taxonomy.csv       infrastructure types: the dictionary entries
  catalog.csv        example locations: one row per example
scripts/
  build.py           validates the CSVs and writes site/data/catalog.json and each example's
                     and type history (site/data/history/, from git log) (standard library only)
  ingest_issue.py    adds or edits rows from an approved or admin GitHub issue, and writes the commit message
  import_cmm_dictionary.py  one-off import of GEM's coal mine methane sources dictionary (needs openpyxl)
  identify.py        the NAIP identifier test (see below; the run step needs the anthropic package)
  search.py          area search: find candidates in a bounding box, rank them with a local model, check them with Claude, record reviews
  local_model.py     the local vision model (DINOv2) that search.py rank uses (needs PyTorch)
data/reviews/        review decisions from area searches, one CSV per search
identifier/          the identifier test's locations (testset.json); its NAIP images are downloaded, not committed
search/              area search NAIP blocks, images and local-model fingerprints (downloaded or computed, not committed)
site/                the web app: index.html, config.js (settings), app.js, style.css;
                     data/identifier/ and identifier/chips/ hold the identifier test's results and small NAIP images;
                     data/search/ and search/ hold area search results and small NAIP close-ups
.github/workflows/
  pages.yml          checks the data and publishes the site on every push to main
  add-example.yml    applies approved "new" example issues, and example and entry edits opened by admins
```

## Quick start

```bash
python3 scripts/build.py
python3 -m http.server 8765 --directory site   # then open http://localhost:8765
```

## Imagery

All maps use one provider, **Esri World Imagery**, streamed at view time with Esri's credit line. An optional **Place labels** overlay (also Esri) can be switched on with the layer button.

- **Account:** The app uses Esri's public tile endpoint, which needs no account. Before heavy or public use, create a free **ArcGIS Location Platform** account, generate an API key restricted to basemaps, and paste it into `esriApiKey` in `site/config.js`. The app then switches to Esri's keyed endpoint. Esri's terms of use apply either way.
- **Limits:** Esri has little detailed imagery over open sea, so offshore wind farms, platforms and FSRUs moored offshore may show as blank water. Imagery dates vary, so some sites show older or newer stages than GEM's status.

### Choosing the imagery provider

Set `imagery` in `site/config.js` to `"google"` or `"esri"`. It is set to `"google"`, which shows Google satellite imagery through the **Map Tiles API** once a key is added; until then the site shows Esri and says so on each map. To compare the two without editing the file, add `?imagery=esri` or `?imagery=google` to the address, for example `http://localhost:8765/?imagery=esri#/map`.

To set up Google:

1. In the Google Cloud project, enable the **Map Tiles API** and make sure billing is on.
2. Create an API key for the site. Restrict it to the Map Tiles API and to this site's address as an HTTP referrer (add `http://localhost:8765/*` for local previews). Set a daily quota.
3. Paste the key into `googleMapsApiKey` in `site/config.js`.

The key is visible to anyone who opens the site, which is normal for map keys and is why the restrictions matter. If Google can't be reached, the app falls back to Esri and the map caption says why. The map shows the attribution Google returns for each view and the text "Google Maps", which Google's [Map Tiles API policies](https://developers.google.com/maps/documentation/tile/policies) accept where the logo doesn't fit. This option has not been tested with a real key yet. Google's policies allow the imagery for displaying maps only: not saving or bulk downloading it, image analysis, object detection, or tracing features from it.

## Identifier test (NAIP)

A first test of the identifier step: can Claude recognise coal mine components from this dictionary's descriptions and visual cues? It uses NAIP aerial imagery (USDA, about 0.6 m per pixel, contiguous US only), which is public domain, so the images may be stored, sent to an AI model and shared. Google and Esri imagery are not used for this, because their terms don't allow image analysis.

- **Locations:** the published US examples of underground coal mine components (48 at present: ventilation shafts, gas wells, production shafts and others), plus 12 control points 400 to 700 m from an example and at least 250 m from any known feature.
- **What Claude sees:** for each location, a 200 m NAIP close-up and a 1 km context view, the NAIP image date, and the description and visual cues of each component type. It isn't told the example's name or id. It answers with a type, `none` or `unclear`, a confidence, alternatives, what it saw, and feedback on the dictionary's cues.
- **Scoring:** answers are compared with GEM's labels. Those labels are themselves marked *needs imagery check*, and some say "possible", so a "miss" can be a wrong label or a feature NAIP doesn't show.
- **Results** appear on the site's **Identifier test** page, one entry per run, with both images, the answer and the feedback.

To run it (Python 3.10 or later):

```bash
python3 scripts/identify.py fetch                        # pick the locations, download NAIP images (standard library only)
python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements-identifier.txt
export ANTHROPIC_API_KEY=...                             # an Anthropic API key (console.anthropic.com)
.venv/bin/python scripts/identify.py run --dry-run       # show the prompt; sends nothing
.venv/bin/python scripts/identify.py run --limit 5       # try five locations
.venv/bin/python scripts/identify.py run                 # all locations
python3 scripts/identify.py score                        # print the latest run's scores
```

The run uses Claude Opus 5.5 at effort `high` (`--effort` changes it) and costs roughly $0.03 to $0.08 per location, so a full run of 60 locations is a few dollars. If Opus declines a request for policy reasons, the API retries it on its default fallback model and the run records which model answered. Each run is saved in `site/data/identifier/` with the model, effort, a hash of the dictionary text and the git commit, so runs can be compared after the dictionary changes.

## Area search (NAIP)

Find new examples of a component inside a bounding box, and build up the dictionary as a training set. The loop:

1. **You give an area and a type**, e.g. a box around a mine and `mine-ventilation-shaft`.
2. **NAIP imagery** for the box is downloaded in 2 km blocks at 0.5 m per pixel, in true colour and in near-infrared. It's free, and public domain.
3. **A pre-filter with no AI** finds pad-sized patches of bare ground: low NDVI (the near-infrared vegetation index), grey, not dark, wider than a road, 600 to 8,000 m², compact, and mostly surrounded by vegetation. Known examples inside the box are used to check that the filter catches them.
4. **A vision model on your own computer ranks the candidates** (`search.py rank`, free, no API key). An open image model, DINOv2, turns the central 100 m of each close-up into a numeric fingerprint, averaged over its 8 rotations and flips. Each candidate is scored by how similar it is to its 3 most similar examples of the target type: the dictionary's examples outside the box, and finds accepted in earlier reviews. A candidate that looks more like a rejected find than like any example is marked down by the difference. Similarities are measured relative to the other candidates in the box, because they all share one photo flight, season and landscape; without this, a few rejected houses from the box pushed most candidates down, real shafts included. The known examples inside the box are left out of the references, so their ranks measure how well the ranking works. On the Leer box the 3 known shafts the filter catches ranked 2, 3 and 4 of 205, and 1, 2 and 4 with only the 5 Alabama shafts as references. The model runs in about a minute on an Apple Silicon Mac; on other computers it uses the CPU, more slowly.
5. **Claude can check each candidate as well** (`search.py check`, needs an API key). It sees the dictionary entries for the component types, reference close-ups of known examples taken from this dictionary (outside the box, with examples confirmed by a person first), close-ups of things that are not the target, including candidates rejected in earlier reviews, and the candidate's 200 m close-up and 1 km context view.
6. **You review** each candidate on the site's **Area search** page: Accept, Reject or Unsure, with an optional note. Accept opens the Add page framed on the find, tagged `found by area search`, so it goes through the usual issue and approval workflow and becomes a new example.
7. **Download your decisions** from the page and record them with `search.py review`. They're saved in `data/reviews/<name>.csv` and shown on the page for everyone. Then run `rank` again: accepted finds become examples to match and rejected ones become lookalikes to mark down, so each round of review improves the ranking (and gives Claude better references). The local model itself isn't retrained; the examples it compares with are. Once there are a few hundred decisions, they could train a dedicated detector.

```bash
python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements-local.txt
.venv/bin/python scripts/search.py find leer --bbox=-80.00,39.29,-79.91,39.345 --title "Leer mine, West Virginia"
.venv/bin/python scripts/search.py rank leer              # local model, free; run again after each review
.venv/bin/python scripts/search.py check leer --dry-run   # show the prompt and references; sends nothing
export ANTHROPIC_API_KEY=...                              # an Anthropic API key
.venv/bin/python scripts/search.py check leer --limit 10  # try ten candidates
.venv/bin/python scripts/search.py check leer             # all candidates
.venv/bin/python scripts/search.py review leer ~/Downloads/leer-review.csv
```

`find` and `rank` need no API key. `rank` downloads DINOv2 (about 350 MB, Apache-2.0) from Hugging Face the first time, and PyTorch is about 1 GB; `requirements-search.txt` alone is enough for `find`, `check` and `review`. A 50 km² box takes 40 NAIP downloads, which the slow USGS server takes several minutes to send; they're kept in `search/` (not committed), so running `find` again with other filter settings is quick. Running `find` again renumbers the candidates, and earlier decisions are matched to the new ones by location; run `rank` again afterwards. `check` costs roughly $0.03 to $0.08 per candidate, with the reference images cached between requests. The search results, with 300 px close-ups, are saved in `site/data/search/` and `site/search/` and committed so the live site can show them.

## Example data

Examples marked with a GEM ID come from Global Energy Monitor's public tracker map data (CC BY 4.0), retrieved November 2026:
- **Power plants:** from the Global Integrated Power Tracker map, using only units recorded with *exact* location accuracy.
- **Iron and steel, cement, iron ore mines:** from the tracker maps, *exact* locations only.
- **Coal mines, coal terminals, LNG terminals and chemical plants:** these map files don't record location accuracy, so each location was checked by eye on the imagery.

In each case the largest operating sites were chosen, with one per country.

## Licenses

Code: MIT. Data in `data/`: CC BY 4.0 (example locations from Global Energy Monitor, CC BY 4.0). Map imagery belongs to Esri and its providers and is not part of this repository.
