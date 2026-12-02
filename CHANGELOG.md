# Changelog

Newest entries first.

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
