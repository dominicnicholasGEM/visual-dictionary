# Changelog

Newest entries first.

## 2026-12-07 · main
Edited the dictionary entry for Access shaft (non-ventilation) from #3, committed automatically by the approval workflow.
- Files: `data/taxonomy.csv`, `CHANGELOG.md`

## 2026-12-07 · main
Edited the dictionary entry for Access shaft (non-ventilation) DN1 from #2, committed automatically by the approval workflow.
- Files: `data/taxonomy.csv`, `CHANGELOG.md`

## 2026-12-07 · main
Admins can now edit dictionary entries from the site, not just examples: **✎ Edit this entry** on a type page changes its name, definition, other names and "How to recognise" cues (one per line). It works like example editing: the issue (labelled `edit-type`) is applied as soon as an admin opens it, and each type page has a **History** with **Restore**. Also fixed "How to recognise a access shaft" to "an access shaft", and type names like LNG keep their capitals in headings.
- Files: `site/app.js`, `site/style.css`, `scripts/build.py`, `scripts/ingest_issue.py`, `.github/workflows/add-example.yml`, `README.md`, `CHANGELOG.md`

## 2026-12-07 · main
After a deploy, a browser could keep an older copy of the site's script or styles for up to 10 minutes and show a mix of old and new, which made the live site look different from a local copy. The publish workflow now tags the script and style links with the commit, the catalog is rechecked on every visit so edits show at once, and the new sign-in code no longer breaks on an older cached page.
- Files: `.github/workflows/pages.yml`, `site/app.js`, `CHANGELOG.md`

## 2026-12-07 · main
Editing an example is now limited to admins (people with write access to the repository), who sign in on the new **Admin sign-in** page with a read-only GitHub token; others no longer see the Edit button, and the approval workflow refuses edits from anyone else. An admin's edit is applied as soon as they open the issue. Each example page also has a **History** section, built from the git history of `data/catalog.csv`, showing every version with who, when, why and what changed; an admin can **Restore** any older version, which goes through as a new edit so nothing is lost. Try it on `mine-shaft-other-0001`.
- Files: `site/app.js`, `site/index.html`, `site/style.css`, `scripts/build.py`, `scripts/ingest_issue.py`, `.github/workflows/add-example.yml`, `.github/workflows/pages.yml`, `.gitignore`, `README.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-04 · main
Added `search.py rank`, which ranks area search candidates with an open vision model (DINOv2) running on this computer: free, no API key. Each candidate is scored by how closely it resembles the dictionary's examples of the target type and accepted finds, and marked down if it looks more like a rejected find; re-running it after each review round is how the search learns. On the Leer box the three known shafts the filter catches now rank 2, 3 and 4 of 205 (they were 13, 31 and 32), and stay there after test rejections. The Area search page sorts by this rank, shows the top 20 on the map and each card's closest reference.
- Files: `scripts/local_model.py`, `scripts/search.py`, `scripts/requirements-local.txt`, `site/data/search/`, `site/app.js`, `README.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-03 · main
`search.py check` and `identify.py run` now stop at once with a plain message when no Anthropic API key is set, instead of crashing with a traceback after downloading the reference images.
- Files: `scripts/identify.py`, `scripts/search.py`, `CHANGELOG.md`

## 2026-12-03 · main
Added an area search, to find new examples inside a bounding box and grow the dictionary as a training set. `scripts/search.py find` downloads NAIP imagery for the box and picks out isolated, pad-sized patches of bare ground with no AI; `check` asks Claude about each one, with reference images of known examples from the dictionary and of things that aren't the target; `review` records the decisions made on the new **Area search** page. Accepted finds open the Add page, prefilled and tagged `found by area search`; rejected ones become "not this" references for the next check. First run: a 47 km² box around the Leer mine, West Virginia, gave 205 candidates and caught the 3 isolated known shafts (the 2 inside the main mine yard are missed). The Claude check isn't run yet: it needs an API key.
- Files: `scripts/search.py`, `scripts/requirements-search.txt`, `site/data/search/`, `site/search/leer/`, `site/app.js`, `site/index.html`, `site/style.css`, `.gitignore`, `README.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-03 · main
Added a first identifier test. `scripts/identify.py` downloads public-domain NAIP aerial images of the 48 US coal mine component examples plus 12 control points, asks Claude Opus 5.5 to pick the component type at the centre using only the dictionary's descriptions and visual cues, and scores the answers against GEM's labels. A new **Identifier test** page shows each run's scores, both images per location, Claude's answer and its feedback on the cues. NAIP is used because Google's and Esri's terms don't allow image analysis.
- Files: `scripts/identify.py`, `scripts/requirements-identifier.txt`, `identifier/testset.json`, `site/identifier/chips/`, `site/app.js`, `site/index.html`, `site/style.css`, `.gitignore`, `README.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-03 · main
This copy now lives in its own fork, `dominicnicholasGEM/visual-dictionary` (git remote `origin`; Amalia's repository stays as `upstream`). Set `repo` in `site/config.js` to the fork so the Add and Edit buttons open issues there. Issues, the `new-example`, `edit-example` and `approved` labels, and GitHub Pages (deployed by Actions) are turned on in the fork.
- Files: `site/config.js`, `CLAUDE.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-03 · main
Added an **Edit this example** button to example pages. It opens the Add form filled in with the example's details and map view, and submits a GitHub issue (labelled `edit-example`) that lists each changed field. When approved, the workflow replaces that row in `data/catalog.csv` in place, keeping its id.
- Files: `site/app.js`, `site/style.css`, `scripts/ingest_issue.py`, `.github/workflows/add-example.yml`, `README.md`, `CHANGELOG.md`

## 2026-12-03 · main
Added a Dark / Light button to the header. The site already followed the device's dark mode; now visitors can choose, and the browser remembers it. A new `theme` setting in `site/config.js` ("auto", "light" or "dark") sets the default. Badge and hint colours now also adapt to dark mode.
- Files: `site/index.html`, `site/app.js`, `site/style.css`, `site/config.js`, `README.md`, `CHANGELOG.md`

## 2026-12-03 · main
Added a continent filter to the Map page, between type and country, and a count beside every type, continent and country choice. Picking one zooms the map to its examples. Countries are grouped into continents by a small list in `site/app.js`; transcontinental countries are placed where their examples are (Russia, Türkiye and Azerbaijan under Asia).
- Files: `site/app.js`, `README.md`, `CHANGELOG.md`

## 2026-12-03 · main
Made the Map page filterable: click one or more categories to show only those (e.g. coal mine components), then narrow by type and country. The map zooms to what is shown. Category and country choices are shared with Browse.
- Files: `site/app.js`, `site/style.css`, `README.md`, `CHANGELOG.md`

## 2026-12-02 · main
Changed the attribution on Google imagery maps from "Google" to "Google Maps", the text Google's Map Tiles API policies accept in place of the logo. Noted in the README that the policies allow the imagery for map display only.
- Files: `site/app.js`, `site/style.css`, `README.md`, `CHANGELOG.md`

## 2026-12-02 · main
Moved site settings into a new `site/config.js` and made the imagery provider an explicit option (`imagery: "google"` or `"esri"`), now set to Google. Without a key, or if Google fails, the site shows Esri and the map caption says why. `?imagery=esri|google` in the address overrides the setting for comparing providers.
- Files: `site/config.js`, `site/app.js`, `site/index.html`, `README.md`, `docs/project-context.md`, `CHANGELOG.md`

## 2026-12-01 · main
Added `docs/project-context.md`, a handover note covering the larger identification workflow, decisions, open questions and next steps, and pointed CLAUDE.md at it.
- Files: `docs/project-context.md`, `CLAUDE.md`, `CHANGELOG.md`

## 2026-12-01 · main
Added an option to show Google satellite imagery through the Map Tiles API, by pasting an API key into `site/app.js`. Esri stays the default and the fallback. Not yet tested with a real key.
- Files: `site/app.js`, `site/style.css`, `site/index.html`, `README.md`, `CHANGELOG.md`

## 2026-12-01 · main
Made this copy of amaliallgem/visual-dictionary and extended it to hold components inside facilities. Added a `parent_type` column, a "Coal mine components" category with 14 types, and 135 examples imported from GEM's coal mine methane sources visual dictionary (v1.0.1). Added example fields for source ID, source date, imagery date, coordinates precision and confidence, and showed them in the app. The Add page's target repository is now a placeholder to be set.
- Files: `data/categories.csv`, `data/taxonomy.csv`, `data/catalog.csv`, `scripts/build.py`, `scripts/import_cmm_dictionary.py`, `site/app.js`, `site/style.css`, `README.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `CHANGELOG.md`

## 2026-11-24 · main
Added a `sessions/` folder with a summary of the conversation that built this repo: goals, decisions, how the design changed, and next steps. It contains no personal data.
- Files: `sessions/README.md`, `sessions/summary/2026-11-18_building-the-visual-dictionary.md`, `CHANGELOG.md`

## 2026-11-24 · main
Approved submissions now add their own changelog entry, in the same commit as the new catalog rows, so every change to the repo is logged here.
- Files: `scripts/ingest_issue.py`, `.github/workflows/add-example.yml`, `CHANGELOG.md`

## 2026-11-24 · main
Started this changelog and added CLAUDE.md, which asks for an entry here with every change. Entries below were filled in from the earlier commit history.
- Files: `CHANGELOG.md`, `CLAUDE.md`

## 2026-11-19 · main
Added Hassi Messaoud (onshore oil and gas field) from approved submission #2, committed automatically by the approval workflow.
- Files: `data/catalog.csv`

## 2026-11-19 · main
Fixed approvals made close together failing: the approval workflow now starts from the latest `main` and retries the save if `main` changes underneath it. Failure comments now say whether the submission or the save failed.
- Files: `.github/workflows/add-example.yml`

## 2026-11-19 · main
Added Galkynysh (onshore oil and gas field) from approved submission #1, committed automatically by the approval workflow.
- Files: `data/catalog.csv`

## 2026-11-18 · main
First version of the visual dictionary: a static web app with live Esri satellite maps, 80 infrastructure types in 10 categories, 90 example locations drawn mostly from Global Energy Monitor data, an "Add an example" page, and workflows to publish the site and add approved submissions.
- Files: `site/`, `data/`, `scripts/`, `.github/workflows/`, `README.md`, `CONTRIBUTING.md`, `LICENSE`, `.gitignore`
