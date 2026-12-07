# Project context and handover

This note carries over the thinking from the planning conversation (25 November to 1 December 2026) that led to this repository. Read it before starting new work.

## The larger goal

Build a repeatable workflow that identifies energy infrastructure in satellite imagery, for any asset class, and records validated findings in one database. Plume attribution (matching methane plumes to infrastructure) is a later consumer of that database and is set aside for now.

The workflow, in order:

1. **Definitions** per asset class: types, descriptions, visual cues, reference examples. This repository is that layer.
2. **Candidate locations** from inventories (GEM trackers) and chosen search regions.
3. **Image chips**: a tight crop and a wider context crop per location, with the imagery date recorded.
4. **Identifier**: Claude or a trained detector classifies each chip. External datasets that are already model-identified skip this step.
5. **Human validation**: confirm, reject or reclassify, with a reason.
6. **Dictionary updates**: the best confirmed examples and the rejected lookalikes flow back into the definitions.
7. **Findings database**: confirmed features in one schema, with observation dates and provenance.

## What exists now

- This repository: a fork of `amaliallgem/visual-dictionary` at `dominicnicholasGEM/visual-dictionary`, extended with component types, the coal mine methane source examples, extra provenance fields, and an optional Google imagery provider. See `README.md` and `CHANGELOG.md`.
- The source spreadsheet for the coal mine examples (`data_and_visual_dictionary.xlsx`, version 1.0.1) is **not** in this repository. It contains Google Earth screenshots, so keep it out of any public repo.
- A resolution test at the Buchanan #1 ventilation shaft showed NAIP aerial imagery (0.6 m, public domain, US only) is softer than Google Earth Pro but adequate for shafts and other facility-scale features.

## Decisions so far

- The workflow stays asset-agnostic. Everything specific to an asset class lives in the definitions.
- Facility-level types and component-level types live in one dictionary, linked by `parent_type`.
- Lookalikes are not collected up front. They come from rejected candidates during validation.
- The identifier should be a script calling the Claude API, not a chat, so runs are repeatable and versioned.
- Candidates are ranked first by an open vision model run locally (free, and it learns from review decisions by comparing against them); Claude checks the top of the list when an API key is available.
- Uncertainty is its own field (`confidence`), not wording inside a description.
- Only admins (write access to the repository) can edit examples for now, signed in on the site with a read-only GitHub token; opening this to registered users is a later step. Every change is kept in git, and each example's History is read from it, so a bad edit is undone by restoring an earlier version as a new edit, never by rewriting history.

## Open questions

- **Imagery for model use.** Google's and Esri's terms appear to allow displaying imagery in a map but restrict storing it or using it with AI models. Which imagery the identifier may use is unresolved. NAIP works for US prototypes. Possible open sources elsewhere (Poland, New South Wales, Queensland) are unchecked. Commercial archive licences (Maxar, Airbus, Planet SkySat) are unexplored.
- **Historical imagery.** Many coal mine examples were clearest on older Google Earth Pro imagery. No API in use here serves historical imagery, and `imagery_date` is blank for the imported examples.
- **Questions for GEM, not yet sent:** whether GEM has Planet (and SkySat) access or any other high-resolution imagery licence, and who has reviewed imagery terms.
- **Coking ovens.** A dataset of coke oven boundaries identified by Transition Zero's vision models exists. It should enter at human validation (sample first to measure precision), and could supply examples for the empty `coke-oven-battery` type. Its licence and imagery dates are unknown.
- **Whether this copy merges back** into the original repository. The original author has not yet been consulted.

## Suggested next steps

1. Review the draft "how to recognise it" lists for the 14 coal mine component types.
2. Check the imported examples on the live imagery and remove the `needs imagery check` tag from those that are clear; adjust zoom or drop those that are not.
3. Add a Google Maps Platform key in `site/config.js` and demo. (`repo` is set and GitHub Pages is on: https://dominicnicholasgem.github.io/visual-dictionary/)
4. Prototype the identifier on US locations using NAIP chips and the definitions here, and measure it against the known coal mine features. Started 2026-12-03: `scripts/identify.py` (48 US component examples plus 12 controls, Claude Opus 5.5), with results on the site's Identifier test page. Next: review the misses, improve the cues it flags, and re-run.
5. Build a validation interface that records decisions and rejected lookalikes. Started 2026-12-03 as the area search: `scripts/search.py` finds candidates in a bounding box on NAIP (a no-AI pre-filter, then Claude with reference images from this dictionary), the site's Area search page records accept, reject or unsure with a note, accepted finds go through the Add page as new examples, and decisions are saved in `data/reviews/` so rejected lookalikes become references for the next check. First test box: the Leer mine, West Virginia. On 2026-12-04, while waiting for an API key, a local ranking step was added (`search.py rank`): DINOv2, an open vision model, runs on the user's Mac and scores each candidate against the dictionary's examples and the review decisions. It ranked the three known Leer shafts the filter catches 2, 3 and 4 of 205 for free, so it is now the main ranker and Claude is an optional second opinion on the top candidates. Next: review the Leer candidates, re-rank, and try a second box.
