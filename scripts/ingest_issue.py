#!/usr/bin/env python3
"""Add or edit example rows in data/catalog.csv from a GitHub issue.

Used by .github/workflows/add-example.yml when a maintainer adds the
`approved` label to an issue created from the app's "Add an example" page
or an example's "Edit this example" button.

Reads the issue body (env ISSUE_BODY) and takes the first ```csv block.
- New examples: checks the header, gives each row a free id if its id is
  already taken, and appends the rows.
- Edits (the body contains EDIT_MARKER): replaces the row with the same id,
  in place. Fails if that id isn't in the catalog.
- Dictionary entry edits (the body contains EDIT_TYPE_MARKER): replaces the
  row with the same type_id in data/taxonomy.csv, in place.
Then adds an entry at the top of CHANGELOG.md (env ISSUE_NUMBER and BRANCH
name the issue and branch). Prints a short Markdown report and writes it to
$GITHUB_OUTPUT as `report`. Exits 1 if nothing could be changed.

If env COMMIT_MSG_FILE is set, also writes the commit message there, with
trailers that scripts/build.py reads for each example's History section:
Issue (env ISSUE_URL), Requested-by (env ISSUE_AUTHOR), Approved-by
(env APPROVER) and Reason (the edit form's "Why the change?" answer).
"""
import csv
import datetime
import io
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "data" / "catalog.csv"
TAXONOMY = ROOT / "data" / "taxonomy.csv"
CHANGELOG = ROOT / "CHANGELOG.md"
EDIT_MARKER = "<!-- edit-example -->"
EDIT_TYPE_MARKER = "<!-- edit-type -->"


def add_changelog_entry(added, edit=False):
    """Insert an entry at the top of CHANGELOG.md (below its header)."""
    if not CHANGELOG.exists():
        return
    number = os.environ.get("ISSUE_NUMBER", "").strip()
    branch = os.environ.get("BRANCH", "").strip() or "main"
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    type_names = {}
    taxonomy = ROOT / "data" / "taxonomy.csv"
    if taxonomy.exists():
        with taxonomy.open(newline="", encoding="utf-8") as f:
            type_names = {t["type_id"]: t["name"] for t in csv.DictReader(f)}
    def type_label(type_id):
        name = type_names.get(type_id, type_id.replace("-", " "))
        # Lowercase the first letter unless it's an acronym (LNG, FSRU…).
        return name if name[:2].isupper() else name[:1].lower() + name[1:]
    names = ", ".join("{} ({})".format(r["title"], type_label(r["infra_type"])) for r in added)
    source = "approved submission #{}".format(number) if number else "an approved submission"
    entry = (
        "## {} · {}\n"
        "{} {} from {}, committed automatically by the approval workflow.\n"
        "- Files: `data/catalog.csv`, `CHANGELOG.md`\n\n"
    ).format(today, branch, "Edited" if edit else "Added", names, source)
    text = CHANGELOG.read_text(encoding="utf-8")
    i = text.find("\n## ")
    text = text + "\n" + entry if i == -1 else text[: i + 1] + entry + text[i + 1:]
    CHANGELOG.write_text(text, encoding="utf-8")


def add_type_changelog_entry(names):
    """Insert an entry for edited dictionary entries at the top of CHANGELOG.md."""
    if not CHANGELOG.exists():
        return
    number = os.environ.get("ISSUE_NUMBER", "").strip()
    branch = os.environ.get("BRANCH", "").strip() or "main"
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    source = "#{}".format(number) if number else "an admin's edit"
    entry = (
        "## {} · {}\n"
        "Edited the dictionary entry for {} from {}, committed automatically by the approval workflow.\n"
        "- Files: `data/taxonomy.csv`, `CHANGELOG.md`\n\n"
    ).format(today, branch, ", ".join(names), source)
    text = CHANGELOG.read_text(encoding="utf-8")
    i = text.find("\n## ")
    text = text + "\n" + entry if i == -1 else text[: i + 1] + entry + text[i + 1:]
    CHANGELOG.write_text(text, encoding="utf-8")


def write_commit_message(summary, body):
    """The commit message: a summary line, then trailers saying where the change came from."""
    path = os.environ.get("COMMIT_MSG_FILE")
    if not path:
        return
    m = re.search(r"^\*\*Why:\*\*\s*(.+)$", body, re.M)
    trailers = [
        ("Issue", os.environ.get("ISSUE_URL", "")),
        ("Requested-by", os.environ.get("ISSUE_AUTHOR", "")),
        ("Approved-by", os.environ.get("APPROVER", "")),
        ("Reason", " ".join(m.group(1).split()) if m else ""),
    ]
    lines = [summary, ""] + ["{}: {}".format(k, v.strip()) for k, v in trailers if v.strip()]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def output(report):
    print(report)
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write("report<<EOF_REPORT\n{}\nEOF_REPORT\n".format(report))


def main():
    body = os.environ.get("ISSUE_BODY", "")
    m = re.search(r"```csv\s*\n(.*?)```", body, re.S)
    if not m:
        output("No ```csv block found in the issue, so nothing was added.")
        return 1

    number = os.environ.get("ISSUE_NUMBER", "").strip()
    ref = " (#{})".format(number) if number else ""
    if EDIT_TYPE_MARKER in body:
        code, ids = edit_types(m.group(1))
        if code == 0:
            write_commit_message("Edit entry {}{}".format(", ".join(ids), ref), body)
        return code

    with CATALOG.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        columns = reader.fieldnames
        existing = list(reader)
    taken = {r["id"] for r in existing}

    incoming = list(csv.DictReader(io.StringIO(m.group(1).strip() + "\n")))
    if not incoming:
        output("The ```csv block has no rows, so nothing was added.")
        return 1
    unknown = set(incoming[0].keys()) - set(columns)
    if unknown:
        output("Unknown columns in the submission: {}. Nothing was added.".format(", ".join(sorted(unknown))))
        return 1

    if EDIT_MARKER in body:
        code = apply_edits(incoming, columns, existing)
        if code == 0:
            write_commit_message("Edit {}{}".format(", ".join(r["id"].strip() for r in incoming), ref), body)
        return code

    added = []
    for r in incoming:
        row = {c: (r.get(c) or "").strip() for c in columns}
        row["status"] = row["status"] or "published"
        # Give the row a free id: <infra_type>-<next number>.
        if not row["id"] or row["id"] in taken:
            prefix = row["infra_type"] + "-"
            nums = [int(i[len(prefix):]) for i in taken if i.startswith(prefix) and i[len(prefix):].isdigit()]
            row["id"] = prefix + str(max(nums + [0]) + 1).zfill(4)
        taken.add(row["id"])
        added.append(row)

    with CATALOG.open("a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=columns, lineterminator="\n")
        for row in added:
            w.writerow(row)

    add_changelog_entry(added)
    write_commit_message("Add {}{}".format(
        added[0]["id"] if len(added) == 1 else "{} examples".format(len(added)), ref), body)

    lines = ["Added {} example(s) to `data/catalog.csv`:".format(len(added))]
    lines += ["- `{}`: {} ({})".format(r["id"], r["title"], r["infra_type"]) for r in added]
    output("\n".join(lines))
    return 0


def edit_types(block):
    """Replace rows of data/taxonomy.csv, matched by type_id, keeping their place in the file."""
    with TAXONOMY.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        columns = reader.fieldnames
        existing = list(reader)
    incoming = list(csv.DictReader(io.StringIO(block.strip() + "\n")))
    if not incoming:
        output("The ```csv block has no rows, so nothing was changed.")
        return 1, []
    unknown = set(incoming[0].keys()) - set(columns)
    if unknown:
        output("Unknown columns in the submission: {}. Nothing was changed.".format(", ".join(sorted(unknown))))
        return 1, []
    index = {r["type_id"]: i for i, r in enumerate(existing)}
    missing = [r.get("type_id") or "(no type_id)" for r in incoming if (r.get("type_id") or "").strip() not in index]
    if missing:
        output("These type_ids aren't in `data/taxonomy.csv`, so nothing was changed: {}.".format(", ".join(missing)))
        return 1, []
    lines, ids, names = [], [], []
    for r in incoming:
        i = index[r["type_id"].strip()]
        before = existing[i]
        # Columns the submission leaves out keep their current value.
        row = {c: (r[c] if c in r else before.get(c)) or "" for c in columns}
        row = {c: v.strip() for c, v in row.items()}
        changed = [c for c in columns if (before.get(c) or "") != row[c]]
        existing[i] = row
        ids.append(row["type_id"])
        names.append(row["name"])
        lines.append("- `{}`: {} ({})".format(row["type_id"], row["name"], ", ".join(changed) if changed else "no changes"))
    with TAXONOMY.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=columns, lineterminator="\n")
        w.writeheader()
        w.writerows(existing)
    add_type_changelog_entry(names)
    output("\n".join(["Edited {} dictionary entr{} in `data/taxonomy.csv`:".format(len(ids), "y" if len(ids) == 1 else "ies")] + lines))
    return 0, ids


def apply_edits(incoming, columns, existing):
    """Replace existing rows, matched by id, keeping their place in the file."""
    index = {r["id"]: i for i, r in enumerate(existing)}
    missing = [r.get("id") or "(no id)" for r in incoming if (r.get("id") or "").strip() not in index]
    if missing:
        output("These ids aren't in `data/catalog.csv`, so nothing was changed: {}.".format(", ".join(missing)))
        return 1
    lines, edited = [], []
    for r in incoming:
        row = {c: (r.get(c) or "").strip() for c in columns}
        row["status"] = row["status"] or "published"
        i = index[row["id"]]
        before = existing[i]
        changed = [c for c in columns if (before.get(c) or "") != row[c]]
        existing[i] = row
        edited.append(row)
        lines.append("- `{}`: {} ({})".format(row["id"], row["title"], ", ".join(changed) if changed else "no changes"))

    with CATALOG.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=columns, lineterminator="\n")
        w.writeheader()
        w.writerows(existing)

    add_changelog_entry(edited, edit=True)
    output("\n".join(["Edited {} example(s) in `data/catalog.csv`:".format(len(edited))] + lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
