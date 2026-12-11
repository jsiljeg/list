# -*- coding: utf-8 -*-
"""Put one Dodaj vino card onto today's main when `git merge --squash` cannot.

    python3 .github/wine-intake/replay.py <ref> <branch>

Run in a clean checkout of main with <branch> fetched. Called by
publish-wine.yml only after the textual merge has conflicted.

Why it exists (2026-10-21, before Filho's first batch of 20+ bottles): every
card is written on a branch cut from main *at the time of its run*, and
add.py appends a new wine at the end of library/wines.json and a new house at
the end of data/producers.json. Two cards waiting on the preview at once
therefore both edit the same last lines, and the second "Objavi" conflicts —
for ever, since tapping it again re-runs the same merge. One wine at a time
never showed it.

So the card is re-applied as data, not as text: what the branch changed
against its own merge-base is computed per file and laid onto main.

- library/wines.json, data/producers.json: keys the branch added or changed.
  A wine main already has under the same ref is refused — the same bottle was
  sent twice and published first from the other card. A *house* main already
  has is kept as main has it: two bottles of one new estate both write its
  story, and the first one published wins.
- lists/theatrium.json: the branch's listings of <ref> that its base did not
  have, placed in the same section/category/group beside the same neighbour.
- data/unavailable.json: hide rules the branch added or removed.
- js/i18n.js, js/zh-terms.js, js/spirits.js: a three-way `git merge-file`; a
  clash is merged entry by entry (never --union, which broke i18n.js). Both files are one entry per line with trailing commas, so
  two cards adding a term each keep both lines.

Files round-trip with json.dumps(ensure_ascii=False, indent=1) + "\\n", LF.
"""
import json
import subprocess
import re
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

JSON_FILES = ["library/wines.json", "data/producers.json", "lists/theatrium.json", "data/unavailable.json"]
JS_FILES = ["js/i18n.js", "js/zh-terms.js", "js/spirits.js"]   # spirits.js: 2026-11-25, Jameson lost its class word on a replay


def git(*args, check=True):
    r = subprocess.run(["git", *args], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        sys.exit("git %s: %s" % (" ".join(args), r.stderr.strip()))
    return r


def show(rev, path):
    r = git("show", "%s:%s" % (rev, path), check=False)
    return r.stdout if r.returncode == 0 else None


def load(text):
    return json.loads(text.replace("\r\n", "\n"))


def dump(path, data):
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(data, ensure_ascii=False, indent=1) + "\n")


def merge_map(name, base, branch, main, refuse_existing):
    """Keys added or changed on the branch, laid onto main."""
    for k, v in branch.items():
        if base.get(k) == v:
            continue
        if main.get(k) == v:
            continue
        if k not in base and k in main:
            if refuse_existing:
                sys.exit("%s: %s je već na karti (objavljeno s druge kartice)" % (name, k))
            print("keep    %s %s as main has it" % (name, k))
            continue
        if k in base and main.get(k) != base[k]:
            print("note    %s %s changed on main too; the card's version wins" % (name, k))
        main[k] = v
        print("set     %s %s" % (name, k))


def listings(doc, ref):
    """Each listing of ref with where it sits: (section, category, group key, prev ref, next ref, item)."""
    out = []
    for sec in doc["sections"]:
        for cat in sec["categories"]:
            for gi, g in enumerate(cat["groups"]):
                items = g["items"]
                for i, it in enumerate(items):
                    if it.get("ref") == ref:
                        prev = items[i - 1].get("ref") if i > 0 else None
                        nxt = items[i + 1].get("ref") if i + 1 < len(items) else None
                        out.append((sec["id"], cat.get("id"), g.get("country"), gi, prev, nxt, it))
    return out


def slot(it):
    return it.get("vol") or 0.75


def merge_list(ref, base, branch, main):
    have = {(s, c, slot(it)) for s, c, _, _, _, _, it in listings(base, ref)}
    mine = {(s, c, slot(it)) for s, c, _, _, _, _, it in listings(main, ref)}
    for s, c, country, gi, prev, nxt, it in listings(branch, ref):
        key = (s, c, slot(it))
        if key in have:
            continue
        if key in mine:
            sys.exit("lista: %s je već u %s/%s (objavljeno s druge kartice)" % (ref, s, c))
        sec = next((x for x in main["sections"] if x["id"] == s), None)
        cat = sec and next((x for x in sec["categories"] if x.get("id") == c), None)
        if not cat:
            sys.exit("lista: na karti više nema %s/%s" % (s, c))
        groups = [g for g in cat["groups"] if g.get("country") == country] or cat["groups"][gi:gi + 1]
        if not groups:
            sys.exit("lista: na karti više nema grupe %s u %s/%s" % (country, s, c))
        g = groups[0]
        refs = [x.get("ref") for x in g["items"]]
        if prev in refs:
            at = refs.index(prev) + 1
        elif nxt in refs:
            at = refs.index(nxt)
        else:
            at = len(refs)
        g["items"].insert(at, it)
        print("listed  %s in %s/%s at %d" % (ref, s, c, at))


def rule_key(r):
    return json.dumps(r, ensure_ascii=False, sort_keys=True)


def merge_hidden(base, branch, main):
    b = {rule_key(r) for r in base["hidden"]}
    n = {rule_key(r) for r in branch["hidden"]}
    gone, added = b - n, [r for r in branch["hidden"] if rule_key(r) not in b]
    main["hidden"] = [r for r in main["hidden"] if rule_key(r) not in gone]
    have = {rule_key(r) for r in main["hidden"]}
    main["hidden"] += [r for r in added if rule_key(r) not in have]


# A plain `key: "text"` pair, as check-card-patch.mjs allows them.
_STR = r'(?:"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\')'
_PAIR = re.compile(r'(%s|[A-Za-z_$][\w$]*)\s*:\s*(%s|-?\d+(?:\.\d+)?)' % (_STR, _STR))


def _pairs(lines):
    out = {}
    for ln in lines:
        for m in _PAIR.finditer(ln):
            out[m.group(1).strip("\"'")] = (m.group(1), m.group(2))
    return out


def _resolve(ours, base, theirs):
    """One conflicting hunk of a dictionary file, merged entry by entry
    (2026-11-25: Shakara added Thailand and the akvavit card Norway to the
    same one-line `countries: {...}`; --union pasted both lines and broke
    i18n.js). Keeps main's lines, takes the card's changed values, and adds
    the card's new entries — into main's line when the hunk is one line,
    as one line each otherwise. Returns None when it is not that shape."""
    po, pb, pt = _pairs(ours), _pairs(base), _pairs(theirs)
    if not pt:
        return None
    lines = list(ours)
    for k, (kt, vt) in pt.items():
        if k in pb and pb[k][1] != vt and k in po and po[k][1] == pb[k][1]:
            for i, ln in enumerate(lines):   # the card changed it, main did not
                lines[i] = re.sub(r'(%s\s*:\s*)%s' % (re.escape(po[k][0]), re.escape(po[k][1])),
                                  lambda m: m.group(1) + vt, ln, count=1)
    # Each new entry goes right after the entry that precedes it in the card's
    # version — in the same line for a one-line dictionary, as its own line
    # where the card wrote one entry per line.
    order = [(m.group(1).strip("\"'"), m.group(1), m.group(2), len(_PAIR.findall(ln)))
             for ln in theirs for m in _PAIR.finditer(ln)]
    for i, (k, kt, vt, per_line) in enumerate(order):
        if k in po or k in pb:
            continue
        prev = order[i - 1][1] if i else None
        if prev is None:
            # The card's first entry in this hunk (2026-12-11: two Miani cards
            # both added "Friuli Colli Orientali"; the second card's Buttrio
            # came before it, with nothing above it in the hunk). Put it on top
            # of main's lines, one per line, where the dictionary is written
            # that way; main keeps its own value for a key both added.
            if per_line != 1 or not lines or len(_PAIR.findall(lines[0])) != 1:
                return None
            indent = re.match(r"\s*", lines[0]).group(0)
            lines.insert(0, "%s%s: %s," % (indent, kt, vt))
            po[k] = (kt, vt)
            continue
        hit = None
        for j, ln in enumerate(lines):
            m = re.search(r'%s\s*:\s*(?:%s|-?\d+(?:\.\d+)?)' % (re.escape(prev), _STR), ln)
            if m:
                hit = (j, m)
        if hit is None:
            return None
        j, m = hit
        ln = lines[j]
        if per_line == 1 and len(_PAIR.findall(ln)) == 1:
            indent = re.match(r"\s*", ln).group(0)
            if ln.rstrip().endswith(","):
                lines.insert(j + 1, "%s%s: %s," % (indent, kt, vt))
            else:
                lines[j] = ln.rstrip() + ","
                lines.insert(j + 1, "%s%s: %s" % (indent, kt, vt))
        else:
            lines[j] = ln[:m.end()] + ", %s: %s" % (kt, vt) + ln[m.end():]
        po[k] = (kt, vt)
    return lines


def merge_js(path, base_rev, branch):
    base, theirs = show(base_rev, path), show(branch, path)
    if base == theirs:
        return
    tmp = {}
    for name, text in (("base", base), ("theirs", theirs)):
        tmp[name] = "%s.%s" % (path, name)
        with open(tmp[name], "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text.replace("\r\n", "\n"))
    r = git("merge-file", "-p", "--diff3", path, tmp["base"], tmp["theirs"], check=False)
    for f in tmp.values():
        subprocess.run(["rm", "-f", f])
    if r.returncode == 0:
        print("merged  %s" % path)
        out = r.stdout
    else:
        out, state, o, b, t, n = [], None, [], [], [], 0
        for ln in r.stdout.split("\n"):
            if ln.startswith("<<<<<<< "):
                state, o, b, t = "o", [], [], []
            elif ln.startswith("||||||| ") and state == "o":
                state = "b"
            elif ln.startswith("=======") and state in ("o", "b"):
                state = "t"
            elif ln.startswith(">>>>>>> ") and state == "t":
                got = _resolve(o, b, t)
                if got is None:
                    sys.exit("%s: a change the card made clashes with today's list and cannot be merged entry by entry" % path)
                out.extend(got); state = None; n += 1
            elif state == "o": o.append(ln)
            elif state == "b": b.append(ln)
            elif state == "t": t.append(ln)
            else: out.append(ln)
        out = "\n".join(out)
        print("entries %s (%d clash%s merged entry by entry)" % (path, n, "" if n == 1 else "es"))
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(out)
    if subprocess.run(["node", "--check", path], capture_output=True).returncode:
        sys.exit("%s: the merged file is not valid JavaScript — nothing published" % path)


def main(ref, branch):
    base_rev = git("merge-base", "HEAD", branch).stdout.strip()
    docs = {}
    for p in JSON_FILES:
        b, n = show(base_rev, p), show(branch, p)
        if b is None or n is None or b == n:
            continue
        with open(p, encoding="utf-8") as fh:
            docs[p] = (load(b), load(n), load(fh.read()))
    if "library/wines.json" in docs:
        b, n, m = docs["library/wines.json"]
        merge_map("knjižnica", b["wines"], n["wines"], m["wines"], True)
    if "data/producers.json" in docs:
        b, n, m = docs["data/producers.json"]
        merge_map("vinarija", b["producers"], n["producers"], m["producers"], False)
    if "lists/theatrium.json" in docs:
        merge_list(ref, *docs["lists/theatrium.json"])
    if "data/unavailable.json" in docs:
        merge_hidden(*docs["data/unavailable.json"])
    for p, (_, _, m) in docs.items():
        dump(p, m)
    for p in JS_FILES:
        merge_js(p, base_rev, branch)
    git("add", *JSON_FILES, *JS_FILES)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
