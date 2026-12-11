/* Many Dodaj vino cards waiting at once (2026-10-21, before Filho's first
   batch of 20+ bottles).

   Caught: every card is cut from main at its own run, and add.py appends the
   wine at the end of library/wines.json and the house at the end of
   data/producers.json. So with two cards on the preview, the second "Objavi"
   conflicted in `git merge --squash` — and failed the same way on every
   retry. One wine at a time never showed it. publish-wine.yml now falls back
   to .github/wine-intake/replay.py, which lays the card on as data.

   Guarded here end to end, in a throwaway clone: three cards from one main —
   two bottles of the same new house, all placed beside the same neighbour,
   each adding a Chinese term at the same line — publish in turn and validate;
   and the same bottle sent twice is refused instead of listed twice. */
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PY = process.platform === "win32" ? "python" : "python3";
const FILES = ["library/wines.json", "lists/theatrium.json", "data/producers.json",
               "data/unavailable.json", "js/zh-terms.js", "js/i18n.js"];

test("cards written side by side all publish, and a duplicate is refused", () => {
  test.setTimeout(180_000);
  const dir = join(mkdtempSync(join(tmpdir(), "batch-")), "repo");
  const env = { ...process.env, PYTHONIOENCODING: "utf-8", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
                GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const run = (cmd, args, ok = true) => {
    try { return execFileSync(cmd, args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" }); }
    catch (e) { if (ok) throw new Error(`${cmd} ${args.join(" ")}: ${e.stderr || e}`); return null; }
  };
  const git = (...a) => run("git", a);
  execFileSync("git", ["clone", "-q", "--no-hardlinks", "-c", "core.autocrlf=false", process.cwd(), dir]);
  /* the working tree's replay.py, not the committed one */
  writeFileSync(join(dir, ".github/wine-intake/replay.py"), readFileSync(".github/wine-intake/replay.py"));
  git("add", "-A"); git("commit", "-qm", "base", "--allow-empty");
  const base = git("rev-parse", "HEAD").trim();

  const card = (branch, from, name, producer, term) => {
    git("checkout", "-q", "-B", branch, from);
    const lib = JSON.parse(readFileSync(join(dir, "library/wines.json"), "utf8")).wines;
    const lst = JSON.parse(readFileSync(join(dir, "lists/theatrium.json"), "utf8"));
    const anchor = lst.sections[1].categories[0].groups[0].items[0].ref;
    const P = JSON.parse(readFileSync(join(dir, "data/producers.json"), "utf8")).producers;
    const any = Object.values(P)[0];
    const wine = { ...lib[anchor], name, producer }; delete wine.nameI18n;
    writeFileSync(join(dir, "draft.json"), JSON.stringify({ wine, listings: [{ after: anchor, price: 77 }],
      producer: { name: producer, region: any.region || "", blurb: any.blurb } }));
    const zh = join(dir, "js/zh-terms.js");
    const s = readFileSync(zh, "utf8").replace(/\r\n/g, "\n");
    const line = s.split("\n").find((l) => /^    "[^"]+": "[^"]+",$/.test(l));
    writeFileSync(zh, s.replace(line + "\n", `${line}\n    "${term}": "测试",\n`));
    run(PY, [".claude/skills/add-wine/add.py", "draft.json"]);
    run(PY, ["-c", "import os; os.remove('draft.json')"]);
    git("add", "-A"); git("commit", "-qm", branch);
  };
  card("wA", base, "Testno A 2024", "Probna Kuća", "TermA");
  card("wB", base, "Testno B 2024", "Probna Kuća", "TermB");
  card("wC", base, "Testno C 2024", "Druga Kuća", "TermC");
  card("wD", base, "Testno A 2024", "Probna Kuća", "TermA");   /* A, sent twice */

  /* exactly what publish-wine.yml does */
  const publish = (branch, ref) => {
    if (run("git", ["merge", "--squash", branch], false) === null) {
      git("reset", "-q", "--hard", "HEAD");
      if (run(PY, [".github/wine-intake/replay.py", ref, branch], false) === null) return false;
    }
    git("commit", "-qm", `publish ${branch}`);
    return true;
  };
  git("checkout", "-q", "--detach", base);
  expect(publish("wA", "probna-kuca--testno-a-2024")).toBe(true);
  expect(publish("wB", "probna-kuca--testno-b-2024")).toBe(true);
  expect(publish("wC", "druga-kuca--testno-c-2024")).toBe(true);
  expect(publish("wD", "probna-kuca--testno-a-2024")).toBe(false);
  git("reset", "-q", "--hard", "HEAD");

  const lib = JSON.parse(readFileSync(join(dir, "library/wines.json"), "utf8")).wines;
  for (const r of ["probna-kuca--testno-a-2024", "probna-kuca--testno-b-2024", "druga-kuca--testno-c-2024"])
    expect(lib[r], r).toBeTruthy();
  const listed = JSON.stringify(JSON.parse(readFileSync(join(dir, "lists/theatrium.json"), "utf8")));
  expect(listed.match(/probna-kuca--testno-a-2024/g)).toHaveLength(1);
  const P = JSON.parse(readFileSync(join(dir, "data/producers.json"), "utf8")).producers;
  expect(Object.keys(P)).toEqual(expect.arrayContaining(["Probna Kuća", "Druga Kuća"]));
  const zh = readFileSync(join(dir, "js/zh-terms.js"), "utf8");
  for (const t of ["TermA", "TermB", "TermC"]) expect(zh).toContain(`"${t}"`);
  expect(zh).not.toMatch(/^(<<<<<<<|>>>>>>>)/m);
  run(process.execPath, ["--check", "js/zh-terms.js"]);
  run(process.execPath, ["scripts/validate.mjs"]);
  for (const f of FILES) expect(readFileSync(join(dir, f), "utf8")).not.toContain("\r");
});

test("the publish workflow replays a card whose squash merge conflicts", () => {
  const wf = readFileSync(".github/workflows/publish-wine.yml", "utf8");
  expect(wf).toMatch(/if ! git merge --squash "origin\/wine\/\$ID"; then[\s\S]*replay\.py "\$REF"/);
});

/* 2026-11-25: Jameson's publish failed twice. A card may write js/spirits.js
   (check-card-patch ALLOWED), but replay.py did not carry it, so a card that
   conflicted with another lost its new class word and validate stopped it.
   Every JS file a card may write must be one replay.py merges. */
test("replay.py carries every JS file a card may write", async () => {
  const { ALLOWED } = await import("../scripts/check-card-patch.mjs");
  const src = (await import("node:fs")).readFileSync(new URL("../.github/wine-intake/replay.py", import.meta.url), "utf8");
  const js = JSON.parse(src.match(/^JS_FILES = (\[.*?\])/m)[1]);
  for (const f of ALLOWED.filter((f) => f.endsWith(".js"))) expect(js, f).toContain(f);
});

/* 2026-11-25: six "Objavi" taps, four cancelled by GitHub before a step ran —
   a concurrency group keeps one pending run. Publishes queue themselves. */
test("publish-wine.yml queues itself instead of a concurrency group", () => {
  const y = readFileSync(new URL("../.github/workflows/publish-wine.yml", import.meta.url), "utf8");
  expect(y).not.toMatch(/^concurrency:/m);
  expect(y).toMatch(/Wait for the publishes started before this one/);
  /* and a push race retries from a clean tree ("cannot rebase: You have unstaged changes") */
  expect(y).toMatch(/git reset -q --hard HEAD[^
]*
\s+git fetch -q origin main && git rebase/);
});

/* 2026-11-25: Shakara added Thailand and the akvavit card Norway to the same
   one-line countries dictionary. --union pasted both lines, i18n.js stopped
   parsing, and Filho was told his price was wrong. The clash is now merged
   entry by entry, and a crash in the placement check exits 2, not 1. */
test("replay.py merges a one-line dictionary clash entry by entry", () => {
  const py = `import sys; sys.path.insert(0, ".github/wine-intake"); import replay, json
b = ['  countries: { HR: "Kroatien", SK: "Slowakei" },']
o = ['  countries: { HR: "Kroatien", SK: "Slowakei", TH: "Thailand" },']
t = ['  countries: { HR: "Kroatien", SK: "Slowakei", NO: "Norwegen" },']
b2 = ['    "SK": "Eslovaquia"']; o2 = ['    "SK": "Eslovaquia",', '    "TH": "Tailandia"']; t2 = ['    "SK": "Eslovaquia",', '    "NO": "Noruega"']
print(json.dumps([replay._resolve(o, b, t), replay._resolve(o2, b2, t2)]))`;
  const [one, many] = JSON.parse(execFileSync("python3", ["-c", py], { encoding: "utf8" }));
  expect(one).toEqual(['  countries: { HR: "Kroatien", SK: "Slowakei", NO: "Norwegen", TH: "Thailand" },']);
  expect(many).toEqual(['    "SK": "Eslovaquia",', '    "NO": "Noruega",', '    "TH": "Tailandia"']);
  expect(readFileSync(".github/wine-intake/replay.py", "utf8")).not.toMatch(/"--union"/);
  expect(readFileSync("scripts/card-placement.mjs", "utf8")).toMatch(/rc = 2/);
});

// 2026-12-11: the Miani Merlot and Chardonnay cards both added "Friuli Colli
// Orientali" to zh-terms.js with different spellings, and the Chardonnay's
// Buttrio was first in the hunk with nothing above it, so the publish gave up.
// The new entry goes on top; main keeps its own value for the shared key.
test("replay: a card's first entry in a hunk goes on top, main's value wins", () => {
  const py = String.raw`
import json, sys
sys.path.insert(0, ".github/wine-intake")
import replay
o = ['    "Friuli Colli Orientali": "东弗留利山丘",']
t = ['    "Buttrio": "布特里奥",', '    "Friuli Colli Orientali": "弗留利东部山丘",']
print(json.dumps(replay._resolve(o, [], t), ensure_ascii=False))`;
  const got = JSON.parse(execFileSync("python3", ["-c", py], { encoding: "utf8" }));
  expect(got).toEqual(['    "Buttrio": "布特里奥",', '    "Friuli Colli Orientali": "东弗留利山丘",']);
});

// 2026-12-11: five "already on the list" cards from 24.11. still sat on the
// board as "Nije uspjelo" with "pokušaj ponovno". They read "Već na karti",
// offer only "makni", and leave after 3 days.
test("Dodaj vino: an already-listed card is not shown as a failure", () => {
  const src = readFileSync("js/admin-wines.js", "utf8");
  expect(src).toMatch(/const alreadyListed = \(it\) => it\.status === "failed" && \/\^Ovo vino je već na karti\//);
  expect(src).toMatch(/!\(alreadyListed\(it\) && old\(it\.updated_at\)\)/);
  expect(src).toMatch(/alreadyListed\(it\) \? \["Već na karti", ""\]/);
  // the run's message must still start with the words the board looks for
  expect(readFileSync(".github/workflows/add-wine.yml", "utf8")).toMatch(/"Ovo vino je već na karti — ništa nije dodano\."/);
});

// 2026-12-11: "da, objavi" gave no sign of life until the server answered.
// The tapped row turns into one disabled, pulsing "Pokrećem objavu…" button.
test("Dodaj vino: a tapped action shows it is working", () => {
  const src = readFileSync("js/admin-wines.js", "utf8");
  expect(src).toMatch(/objavi: "Pokrećem objavu…"/);
  expect(src).toMatch(/if \(busy\[id\]\) return `<div class="ch-acts"><button class="nema ok" disabled aria-busy="true">/);
  expect(src).toMatch(/if \(BUSY\[action\]\) \{ busy\[id\] = BUSY\[action\]; renderNovo\(\); \}/);
  expect(readFileSync("admin.html", "utf8")).toMatch(/\.nema\[aria-busy="true"\]/);
});
