/* Data invariants — the conventions written down in CLAUDE.md, checked instead
   of trusted. These need no browser and run in a second.

   Guards: 1ddedd7 (the style line's casing), the region rule that produced
   "France, Francuska" by putting the country in insight.region, the format rule
   (a bottle size is `vol` on the listing, never part of the wine's name), the
   blend notation (name first, descending share), the critic-name list, and
   87dffea (a producer's region contradicting the wine's). */
import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { allItems, producers, library } from "./helpers.mjs";
import { joinList as joinRaw } from "../scripts/lib/list.mjs";
import { parseRs } from "../scripts/lib/rs.mjs";
import { rankPairings, STYLE_ORDER } from "../scripts/lib/pairing-rank.mjs";
import { CRITICS, criticRank, rankRatings } from "../scripts/lib/critics.mjs";

/* import.meta.dirname needs Node 20.11; this works everywhere. */
const HERE = dirname(fileURLToPath(import.meta.url));

const ROOT = resolve(HERE, "..");
const menu = JSON.parse(readFileSync(resolve(HERE, "../data/menu.json"), "utf8"));
const items = allItems();
const i18n = readFileSync(resolve(ROOT, "js/i18n.js"), "utf8");

/* js/i18n.js is a classic script, so it is evaluated rather than imported —
   the same way scripts/validate.mjs reads it. */
const I18N = (() => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(i18n + "\nthis.I = I18N;", ctx);
  return ctx.I;
})();

test("the list is not empty and every wine has a name", () => {
  expect(items.length).toBeGreaterThan(300);
  expect(items.filter((i) => !i.name).map((i) => JSON.stringify(i).slice(0, 80))).toEqual([]);
});

test("insight.region never repeats the country", () => {
  /* The app appends the localized country itself, so a country in the ladder
     rendered as "France, Francuska". */
  const COUNTRIES = /(^|,\s*)(France|Francuska|Italy|Italija|Italia|Croatia|Hrvatska|Germany|Njemačka|Deutschland|Spain|Španjolska|España|Slovenia|Slovenija|USA|United States|SAD|China|Kina|Austria|Austrija)\s*$/i;
  const bad = items
    .filter((i) => COUNTRIES.test(i.insight.region || ""))
    .map((i) => `${i.name}: ${i.insight.region}`);
  expect(bad, "country inside the region ladder").toEqual([]);
});

test("blends are written name first, descending share", () => {
  /* zhTokens strips a *trailing* percentage, so "80% Sangiovese" breaks the
     Chinese view silently. */
  const bad = [];
  for (const it of items) {
    for (const tok of String(it.insight.grape || "").split(",")) {
      const t = tok.trim();
      if (!t) continue;
      if (/^\d/.test(t)) bad.push(`${it.name}: "${t}" leads with a number`);
    }
    const shares = [...String(it.insight.grape || "").matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((m) => parseFloat(m[1].replace(",", ".")));
    for (let i = 1; i < shares.length; i++) {
      if (shares[i] > shares[i - 1] + 0.001) bad.push(`${it.name}: shares out of order (${shares.join(", ")})`);
    }
  }
  expect(bad).toEqual([]);
});

test("a bottle format lives on the listing, never in the wine's name", () => {
  /* Owner, 2026-08-13. Formats used to be written into the name — "Prošek Ruža
     Dalmatinska – 0,375 l" — which made one wine two library entries, each
     carrying its own copy of the same research (the large-format twin rule
     existed only to keep those copies in step) and two different strings to
     every comparison in the app: the glass/bottle match, the sommelier's
     "already suggested" check, the 86 board. `vol` on the list item says the
     size instead, and one wine is one entry no matter how many sizes we pour. */
  const FORMAT = /\d\s*(l|ml|cl)\s*$/i;
  const named = Object.entries(library)
    .filter(([, w]) => FORMAT.test(String(w.name)))
    .map(([ref, w]) => `${ref}: ${w.name}`);
  expect(named, "library names carrying a bottle format").toEqual([]);

  /* And the *localized* names, which the 2026-08-13 migration missed: it
     stripped `name` and left `nameI18n`, so two Römerquelles printed the size
     twice — "Römerquelle gazirana 0,75 l 0,75 l" — in six languages for three
     weeks. Nothing failed; it was found by looking at the list (2026-09-04). */
  const alsoNamed = [];
  for (const [ref, w] of Object.entries(library))
    for (const [lc, v] of Object.entries(w.nameI18n || {}))
      if (FORMAT.test(String(v))) alsoNamed.push(`${ref}/${lc}: ${v}`);
  expect(alsoNamed, "a localized name carrying a bottle format").toEqual([]);

  const bad = [];
  for (const it of items) {
    if (it.vol === undefined) continue;
    if (typeof it.vol !== "number" || !(it.vol > 0) || it.vol > 30)
      bad.push(`${it.producer} — ${it.name}: vol ${JSON.stringify(it.vol)} is not a size in litres`);
  }
  expect(bad, "vol must be litres as a number (0,375 — not \"0,375 l\")").toEqual([]);
});

test("a wine listed by the glass and by the bottle carries identical data", () => {
  /* Owner, 2026-07-30. The same wine appears twice — once on the by-the-glass
     list, once by the bottle — and only the price and the pour differ. Every
     research batch so far edited one listing and left the other seeded from the
     first import, so Meneghetti White had two different aroma sets, Rausch
     Kabinett had its critic scores on one side only, and CL98 wore its vintage
     badge on the bottle but not the glass.

     `price` is the only field allowed to differ. */
  const groups = new Map();
  for (const it of items) {
    const key = `${String(it.name || "").trim().toLowerCase()}|${String(it.producer || "").trim().toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const WINE_FIELDS = ["terroir", "ratings", "tags", "note", "noteSig", "notePlain", "recommended", "new"];
  const bad = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const [first, ...rest] = list;
    for (const other of rest) {
      for (const k of new Set([...Object.keys(first.insight), ...Object.keys(other.insight)])) {
        if (JSON.stringify(first.insight[k]) !== JSON.stringify(other.insight[k]))
          bad.push(`${first.name}: insight.${k} differs between listings (${JSON.stringify(first.insight[k])} vs ${JSON.stringify(other.insight[k])})`);
      }
      for (const k of WINE_FIELDS) {
        if (JSON.stringify(first[k]) !== JSON.stringify(other[k]))
          bad.push(`${first.name}: ${k} differs between listings`);
      }
    }
  }
  expect(bad).toEqual([]);
});

test("every critic name resolves to one from the agreed list", () => {
  /* "Wine Advocate" for "Robert Parker" is the one that keeps recurring, and
     the owner would rather paste what the merchant wrote than remember the
     house spelling — so CRITIC_ALIAS in app.js normalises it on the way to the
     screen. This test therefore checks what a *guest* ends up reading, not
     what is typed: an alias is fine, an unknown name is not, because it would
     reach the screen unchanged. */
  const ALIAS = {};
  for (const m of readFileSync(resolve(ROOT, "js/app.js"), "utf8")
    .split("const CRITIC_ALIAS = {")[1].split("};")[0]
    .matchAll(/"([^"]+)":\s*"([^"]+)"/g)) ALIAS[m[1]] = m[2];

  /* The list used to be retyped here. It is now the ranking table's own key
     set, because a critic we allow but cannot rank sorts nowhere. */
  const KNOWN = new Set(Object.keys(CRITICS.rank));
  const canonical = (c) => ALIAS[String(c || "").trim().toLowerCase()] || c;

  const bad = [];
  for (const it of items) for (const r of it.ratings || []) {
    const c = canonical(r.critic);
    if (!KNOWN.has(c)) bad.push(`${it.name}: "${r.critic}" resolves to "${c}", which is not on the list`);
    if (c === "Jancis Robinson" && !/\/20/.test(String(r.score))) bad.push(`${it.name}: Jancis Robinson not out of 20 (${r.score})`);
  }
  expect(bad).toEqual([]);

  /* Every alias must land on a name we actually allow, or the map quietly
     rewrites one unknown critic into another. */
  expect(Object.values(ALIAS).filter((v) => !KNOWN.has(v))).toEqual([]);
});

test("sweetness and body descriptors are lowercase in every language", () => {
  /* 1ddedd7: the style line is sentence case across the whole compound, so only
     the first segment is capitalised. `sweetness` was the outlier. */
  const bad = [];
  for (const m of i18n.matchAll(/"?(sweetness|bodies)"?:\s*\{([^}]*)\}/g)) {
    for (const v of m[2].matchAll(/:\s*"([^"]+)"/g)) {
      const first = v[1][0];
      if (first && first === first.toUpperCase() && first !== first.toLowerCase())
        bad.push(`${m[1]}: "${v[1]}"`);
    }
  }
  expect(bad, "a descriptor is capitalised mid-line").toEqual([]);
});

test("every glass override names a glass we draw", () => {
  const KNOWN = ["champagne", "riesling", "chardonnay", "winewingsBordeaux", "winewingsBurgundy", "burgundy", "dessert"];
  const bad = items
    .filter((i) => i.insight.glass && !KNOWN.includes(i.insight.glass))
    .map((i) => `${i.name}: ${i.insight.glass}`);
  expect(bad).toEqual([]);
});

test("no producer record points at a wine that is gone", () => {
  /* producers.json is keyed by a *short* form — "Togni", "Damijan", "Lageder" —
     and producerInfo() matches by longest containing substring, so a record key
     is reachable when some wine's producer name contains it. Comparing keys
     exactly says forty-seven records are orphaned when none is.

     Only this direction is an invariant. The other way round is not: blurbs are
     written estate by estate and most wines still have none, which is a backlog
     rather than a bug. */
  const named = items.map((i) => String(i.producer || "").toLowerCase()).filter(Boolean);
  const orphans = Object.keys(producers)
    .filter((k) => k.charAt(0) !== "_")
    .filter((k) => !named.some((n) => n.includes(k.toLowerCase())));
  expect(orphans, "producer records no wine can reach").toEqual([]);
});

test("no producer record is shadowed by a longer one", () => {
  /* producerInfo() takes the longest matching key, so adding "Chartron" beside
     "Domaine Jean Chartron" silently hides the shorter blurb for those wines.
     Worth knowing about, since the shorter key usually predates the longer. */
  const keys = Object.keys(producers).filter((k) => k.charAt(0) !== "_");
  const shadowed = [];
  for (const short of keys) {
    for (const long of keys) {
      if (long !== short && long.toLowerCase().includes(short.toLowerCase())) {
        const reachable = items.some((i) => {
          const n = String(i.producer || "").toLowerCase();
          return n.includes(short.toLowerCase()) && !n.includes(long.toLowerCase());
        });
        if (!reachable) shadowed.push(`"${short}" is never used — "${long}" always wins`);
      }
    }
  }
  expect([...new Set(shadowed)]).toEqual([]);
});

test("a producer record and its wines agree on the country", () => {
  /* Deliberately only the country. A record saying "Reims" while the wine says
     "Champagne" is the documented convention — the village belongs to the
     producer, the appellation to the wine — so anything finer would assert the
     opposite of the rule. What this does catch is the Ivanic case: a record
     placing an estate in a different country from everything it makes. */
  const HOME = {
    HR: /hrvat|istra|dalmac|dalmatin|ple[s\u0161]ivica|moslavina|zagorje|me[d\u0111]imurje|primorje|pag\b|kor[c\u010d]ula|pelje[s\u0161]ac|skradin|krapina|neretva|primo[s\u0161]ten|buje|kutina/i,
    FR: /france|champagne|bourgogne|bordeaux|reims|a[y\u00ff]\b|loire|jura|alsace|rh[o\u00f4]ne|beaujolais|chablis|mesnil|avize|cramant|oger|mareuil|aube|marne/i
  };
  const bad = [];
  for (const [name, rec] of Object.entries(producers)) {
    const home = String(rec.region || "");
    if (!home) continue;
    const mine = items.filter((i) => i.producer === name);
    if (!mine.length) continue;
    for (const [code, re] of Object.entries(HOME)) {
      if (!re.test(home)) continue;
      if (!mine.some((i) => i.insight.country === code))
        bad.push(`${name}: record "${home}" reads as ${code}, its wines are ${mine[0].insight.country}`);
    }
  }
  expect(bad).toEqual([]);
});

test("prices are numbers and plausible", () => {
  const bad = items
    .filter((i) => i.price != null && (typeof i.price !== "number" || i.price <= 0 || i.price > 20000))
    .map((i) => `${i.name}: ${i.price}`);
  expect(bad).toEqual([]);
});

for (const f of ["library/wines.json", "lists/theatrium.json", "data/producers.json"])
  test(`${f} round-trips byte for byte`, () => {
    /* CLAUDE.md: the data files must survive json.dumps(indent=1) + CRLF, so a
       structural edit never rewrites the whole file. A diff of 5000 lines hides
       the one line that mattered. */
    const raw = readFileSync(resolve(ROOT, f), "utf8");
    const round = JSON.stringify(JSON.parse(raw), null, 1) + "\n";
    expect(raw.replace(/\r\n/g, "\n"), "file is not in canonical form").toBe(round);
  });

test("every listing points at a wine in the library", () => {
  /* The silent failure the split introduces: a bad ref drops the wine off the
     list entirely — priced, on the shelf, invisible. validate.mjs blocks the
     deploy on it; this says so in the suite too. */
  const { missing, orphans } = joinRaw();
  expect(missing, "listings whose ref is not in library/wines.json").toEqual([]);
  /* Orphans are legal once a second venue exists — a wine this list stopped
     pouring stays in the library. Today there is one list, so an orphan means
     a listing lost its wine. */
  expect(orphans, "library wines no list references").toEqual([]);
});

test("green pepper only goes on wines with Cabernet in them", () => {
  /* Pyrazines are a Cabernet Franc and cool-Cabernet marker. Added by hand to
     six wines on 2026-07-31; the risk is a later bulk edit spraying them across
     the Cabernet shelf, including the ripe warm ones — Sassicaia, Ornellaia,
     Solaia, Ao Yun — where they would simply be wrong, and a guest would taste
     that we were wrong.

     Corrected 2026-08-02: this covered `tomato_leaf` too and had been failing
     ever since, on four Sangiovese — Conti Costanti's Brunello, both Chiara
     Condellos and Montevertine. The data was right and the test was wrong.
     Tomato leaf is a textbook Sangiovese descriptor, not a pyrazine claim; it
     is *capsicum*, green pepper, that belongs to the Cabernet family alone.
     A test that fails on correct data teaches everyone to ignore the suite. */
  const bad = items
    .filter((i) => (i.insight.aromas || []).includes("capsicum"))
    .filter((i) => !/cabernet|carménère|carmenere/i.test(i.insight.grape || ""))
    .map((i) => `${i.producer} — ${i.name}: ${i.insight.grape}`);
  expect(bad, "green pepper on a wine with no Cabernet in it").toEqual([]);
});

test("tomato leaf stays on Cabernet and Sangiovese", () => {
  /* The other half of the rule above. Tomato leaf is honest on both families
     and on very little else, so it is still worth guarding — just not as a
     pyrazine. */
  const bad = items
    .filter((i) => (i.insight.aromas || []).includes("tomato_leaf"))
    .filter((i) => !/cabernet|carménère|carmenere|sangiovese/i.test(i.insight.grape || ""))
    .map((i) => `${i.producer} — ${i.name}: ${i.insight.grape}`);
  expect(bad, "tomato leaf somewhere it does not belong").toEqual([]);
});

test("no wine stores a bare Malvasia or Malvazija", () => {
  /* Caroline Gilby MW, April 2026: ~290 varieties share the name Malvasia and
     most are unrelated to one another — Croatia alone grows three. The bare
     word identifies nothing, so it must always carry its qualifier. */
  const bad = items
    .filter((i) => String(i.insight.grape || "").split(",")
      .some((t) => /^\s*malvas(ia|ija)\s*$|^\s*malvazija\s*$/i.test(t)))
    .map((i) => `${i.producer} — ${i.name}: ${i.insight.grape}`);
  expect(bad).toEqual([]);
});

test("no wine stores a bare Muscat", () => {
  /* Same argument as the Malvasia test above, and the same gap CLAUDE.md had
     left open: "Muscat" alone is blanc à petits grains, Ottonel or Alexandria,
     three different grapes. Geržinić's was bare until the owner settled it as
     Moscato Giallo on 2026-08-03, off the estate's own "Muškat žuti".

     The other half of this — that a German guest reads Goldmuskateller and a
     Slovenian Rumeni muškat — needs the running app, so it lives in
     localization.spec.mjs. */
  const bare = items
    .filter((i) => String(i.insight.grape || "").split(",")
      .some((t) => /^\s*mus[ck]at\s*$|^\s*muškat\s*$/i.test(t)))
    .map((i) => `${i.producer} — ${i.name}: ${i.insight.grape}`);
  expect(bare, "wines storing an unqualified Muscat").toEqual([]);
  expect(items.filter((i) => (i.insight.grape || "").includes("Moscato Giallo")).length,
    "no wine carries Moscato Giallo any more — was it renamed?").toBeGreaterThan(0);
});

test("guest-facing text spells the lost name Tokaj, never Tocai", () => {
  /* Owner, 2026-08-01. The notes told the Friulano story with the Friulian
     spelling "Tocai" and then said Jakot was "Tokaj backwards" — two spellings
     of one name in the same paragraph, and the anagram, which is the whole
     point of Prinčič's label, did not land. One spelling now: Tokaj. "Tocai"
     survives only in SEARCH_ALIAS, where no guest reads it. */
  const bad = [];
  for (const it of items) {
    for (const [lc, text] of Object.entries(it.note || {}))
      if (/tocai/i.test(text)) bad.push(`${it.producer} — ${it.name} (${lc})`);
  }
  for (const [name, rec] of Object.entries(producers))
    for (const [lc, text] of Object.entries((rec && rec.blurb) || {}))
      if (/tocai/i.test(text)) bad.push(`producer ${name} (${lc})`);
  expect(bad, 'guest text still says "Tocai"').toEqual([]);
});

test("the Jakot note spells the reversal out", () => {
  /* The relation is the reason the wine is called that, so it must be readable
     without knowing the story already: every language has to name both JAKOT
     and TOKAJ. */
  const jakot = items.find((i) => /jakot/i.test(i.name));
  expect(jakot, "Prinčič Jakot is on the list").toBeTruthy();
  const missing = Object.entries(jakot.note || {})
    .filter(([, text]) => !(/jakot/i.test(text) && /tokaj/i.test(text)))
    .map(([lc]) => lc);
  expect(missing, "a language that does not connect Jakot to Tokaj").toEqual([]);
});

test("every Friuli wine carries the same region ladder", () => {
  /* Owner, 2026-08-01: "friuli, furlanija" were used inconsistently. The stored
     ladder ends in the one token "Friuli" — never a bare appellation, never an
     exonym — and js/i18n.js renders Furlanija / Frioul / Friaul per language.
     A Croatian card used to read "Friuli" in the region line and "Furlanija"
     in the note two lines above it. */
  const bad = [];
  for (const it of items) {
    const region = String(it.insight.region || "");
    if (!/friuli|furlanij|frioul|friaul/i.test(region) && !/friulano/i.test(it.insight.grape || "")) continue;
    if (it.insight.country !== "IT") continue;
    const rungs = region.split(",").map((s) => s.trim());
    if (rungs[rungs.length - 1] !== "Friuli")
      bad.push(`${it.producer} — ${it.name}: "${region}" does not end in Friuli`);
    if (/furlanij|frioul|friaul/i.test(region))
      bad.push(`${it.producer} — ${it.name}: "${region}" stores an exonym`);
  }
  expect(bad).toEqual([]);
});

/* ---------------------------------------------------------------- spirits
   The spirits shelf got insight cards on 2026-08-01. Its vocabulary lives in
   js/spirits.js rather than js/i18n.js, so none of the invariants above see
   it; these are the equivalent guards. */

const spiritCtx = (() => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(
    readFileSync(resolve(ROOT, "js/spirits.js"), "utf8") +
      "\nthis.S = SPIRIT_I18N; this.V = SPIRIT_VESSELS; this.BY = VESSEL_BY_CLASS;",
    ctx
  );
  return ctx;
})();
const spirits = items.filter((i) => i.insight.kind === "spirit");

test("every language in js/spirits.js has the same keys", () => {
  /* The failure this catches is silent and per-language: a key added to `en`
     and forgotten in `sl` renders the raw key — "ex_bourbon" — to a Slovenian
     guest, and only to them. */
  const { S } = spiritCtx;
  const DICTS = ["ui", "classes", "bases", "stills", "casks", "serves", "aromas", "pairings"];
  const bad = [];
  for (const lc of Object.keys(S)) {
    for (const d of DICTS) {
      const ref = Object.keys(S.en[d]), got = Object.keys(S[lc][d]);
      for (const k of ref) if (!got.includes(k)) bad.push(`${lc}.${d}: missing "${k}"`);
      for (const k of got) if (!ref.includes(k)) bad.push(`${lc}.${d}: has "${k}", en does not`);
    }
  }
  expect(bad).toEqual([]);
  expect(Object.keys(S).sort()).toEqual(["de", "en", "es", "fr", "hr", "it", "sl", "zh"]);
});

test("every spirit key resolves in every language", () => {
  const { S } = spiritCtx;
  const bad = [];
  for (const it of spirits) {
    const ins = it.insight, at = `${it.producer} — ${it.name}`;
    for (const lc of Object.keys(S)) {
      const s = S[lc], t = I18N[lc];
      if (!s.classes[ins.class]) bad.push(`${at}: class "${ins.class}" (${lc})`);
      for (const [d, keys] of [["bases", ins.base], ["stills", ins.still], ["casks", ins.cask], ["serves", ins.serve]])
        for (const k of keys || []) if (!s[d][k]) bad.push(`${at}: ${d} "${k}" (${lc})`);
      /* Aromas and pairings may live in either dictionary. */
      for (const a of ins.aromas || []) if (!s.aromas[a] && !t.aromas[a]) bad.push(`${at}: aroma "${a}" (${lc})`);
      for (const p of ins.pairings || []) if (!s.pairings[p] && !t.pairings[p]) bad.push(`${at}: pairing "${p}" (${lc})`);
      if (ins.country && !t.countries[ins.country]) bad.push(`${at}: country "${ins.country}" (${lc})`);
    }
  }
  expect(bad).toEqual([]);
});

test("every spirit class has a glass, and every glass exists", () => {
  const { S, V, BY } = spiritCtx;
  expect(Object.keys(S.en.classes).filter((c) => !BY[c]), "class with no vessel").toEqual([]);
  expect(Object.values(BY).filter((v) => !V[v]), "vessel that is not drawn").toEqual([]);
  expect(spirits.filter((i) => i.insight.vessel && !V[i.insight.vessel]).map((i) => i.name)).toEqual([]);
});

test("a spirit does not carry wine-only fields", () => {
  /* `grape`, `style` and `body` are never read on the spirit branch of
     openDetail(), so anything stored in them is invisible — and a style would
     additionally send it through glassFor() if the branch were ever removed. */
  const bad = spirits
    .filter((i) => i.insight.grape || i.insight.style || i.insight.body || i.insight.glass)
    .map((i) => `${i.producer} — ${i.name}`);
  expect(bad).toEqual([]);
});

test("no two bottles share a note", () => {
  /* Six house stories were originally pasted onto every bottle the house made,
     so a guest tapping three Mulassanos read the same paragraph three times.
     The house story belongs in producers.json; the note is per bottle.
     Vintages of one wine and large-format twins are the legitimate exceptions. */
  const byNote = new Map();
  for (const it of items) {
    const en = it.note && it.note.en;
    if (!en) continue;
    if (!byNote.has(en)) byNote.set(en, []);
    byNote.get(en).push(it);
  }
  const bad = [];
  for (const [, group] of byNote) {
    if (group.length < 2) continue;
    /* Same producer + same name (a twin or a second listing) is fine, and so
       are two vintages of one wine — strip a trailing year and compare. */
    const stem = (i) => `${i.producer}|${String(i.name).replace(/\s*(–\s*\d+([.,]\d+)?\s*l|\b(19|20)\d{2}\b)\s*/gi, "").trim()}`;
    if (new Set(group.map(stem)).size > 1)
      bad.push(group.map((i) => `${i.producer} — ${i.name}`).join(" / "));
  }
  expect(bad, "different bottles sharing one note").toEqual([]);
});

test("guest text in a Latin-script language contains no Cyrillic", () => {
  /* Two Croatian notes shipped with "ком" inside a Latin word — invisible when
     you read it, and a search for the word would never match. */
  const CYR = /[Ѐ-ӿ]/;
  const bad = [];
  for (const it of items)
    for (const [lc, text] of Object.entries(it.note || {}))
      if (lc !== "zh" && CYR.test(text)) bad.push(`${it.producer} — ${it.name} (${lc})`);
  for (const [name, rec] of Object.entries(producers))
    for (const [lc, text] of Object.entries((rec && rec.blurb) || {}))
      if (lc !== "zh" && CYR.test(text)) bad.push(`producer ${name} (${lc})`);
  expect(bad).toEqual([]);
});

test("Croatian says 47%, sherry and Schwarzwald", () => {
  /* Owner, 2026-08-13, correcting four cards at once. Three spellings, one rule
     each: a percentage is a figure and a glyph ("47% alkohola", never "četrdeset
     sedam posto" and never "47 posto" — the figures rule applies to the unit as
     well as the number); the wine is *sherry* in Croatian and Slovene, never the
     transliterated "šeri", because that is what the cask line on the card
     already says; and the Black Forest is *Schwarzwald*, never the calque
     "crnošumski" — the same reasoning as Friuli over Furlanija, what a Croatian
     speaker actually says. */
  const bad = [];
  const check = (where, lc, text) => {
    if (lc !== "hr" && lc !== "sl") return;
    if (/\d\s*posto\b/i.test(text)) bad.push(`${where} (${lc}): a percentage spelled "posto"`);
    if (/\b(četrdeset|pedeset|šezdeset|sedamdeset|osamdeset|devedeset|dvadeset|trideset)\s+\w*\s*posto/i.test(text))
      bad.push(`${where} (${lc}): a percentage spelled out in words`);
    if (/šeri/i.test(text)) bad.push(`${where} (${lc}): "šeri" — write sherry`);
    if (/crnošum/i.test(text)) bad.push(`${where} (${lc}): "crnošumski" — write Schwarzwald`);
  };
  for (const it of items) for (const [lc, text] of Object.entries(it.note || {}))
    check(`${it.producer} — ${it.name}`, lc, text);
  for (const [name, rec] of Object.entries(producers))
    for (const [lc, text] of Object.entries((rec && rec.blurb) || {})) check(`producer ${name}`, lc, text);
  expect(bad).toEqual([]);
});

test("a spirit does not inherit a winery's blurb", () => {
  /* producerInfo() matches by longest containing substring, so "Clairin"
     picked up Giorgio Clai's winery blurb until a Clairin record was added.
     Any spirit whose blurb comes from a record shorter than its own producer
     name is suspect; the assertion here is the narrow one that broke. */
  const keys = Object.keys(producers).filter((k) => k.charAt(0) !== "_");
  const resolve_ = (n) => {
    const p = String(n || "").toLowerCase();
    let best = null;
    for (const k of keys) if (p.includes(k.toLowerCase()) && (!best || k.length > best.length)) best = k;
    return best;
  };
  expect(resolve_("Clairin")).toBe("Clairin");
  const bad = spirits
    .map((i) => [i.producer, resolve_(i.producer)])
    .filter(([p, k]) => k && !String(p).toLowerCase().startsWith(k.toLowerCase()))
    .map(([p, k]) => `${p} resolves to "${k}"`);
  expect(bad).toEqual([]);
});

test("the Saints Hills blurb tells the Rolland story in every language", () => {
  /* Added 2026-08-02 at the owner's request: the blurb said "a top consultant"
     and never named him. Michel Rolland consulted here from 2006 — his only
     Croatian project — and the family called him a friend and a teacher before
     an oenologist. Every language has to carry the name and the Frenchie label
     it is told through, or a guest reading in that language gets the old,
     anonymous version of the sentence. */
  const rec = producers["Saints Hills"];
  expect(rec, "Saints Hills has a producer record").toBeTruthy();
  const missing = Object.entries(rec.blurb)
    /* Chinese writes him 米歇尔·罗兰, so the name is matched in either script. */
    .filter(([, text]) => !((/rolland/i.test(text) || /罗兰/.test(text)) && /frenchie/i.test(text) && /2006/.test(text)))
    .map(([lc]) => lc);
  expect(missing, "languages missing the Rolland story").toEqual([]);
});

test("the rewritten Croatian house stories survive in every language", () => {
  /* Added 2026-08-03 at the owner's request: five blurbs were one flat line
     each ("shallow and pathetic", in their words) and were rewritten around
     the fact that actually makes each house worth reading about. The risk is a
     later tidy-up or a re-translation quietly flattening them back, in one
     language only — which nobody would notice, because the Croatian would
     still read fine.

     Each entry names the load-bearing facts, matched as proper nouns so they
     survive translation. Chinese transliterates them, so every pattern carries
     its Chinese form as an alternative.

     Match the **stem**, never the nominative: Croatian and Slovenian decline
     proper nouns like everything else, so the first draft of this test failed
     on six true sentences — "iz Nape", "na kamenitu Deforu", "enologiju
     Agrolagune" — and Slovenian spells the grape plavec. */
  /* 2026-09-04, the first full run in a while. The bare-year patterns are gone:
     they were written on 2026-08-03 and superseded two days later by the "one
     story, one date" rule, which deliberately cut the founding dates out of
     twenty blurbs. A test that fails because the house style changed is telling
     you about the test.

     Four more "losses" were the test's own regexes, and all four broke the rule
     written six lines above them — match the stem. Croatian declines solera to
     "soleru", English says "Portuguese" and not "Portugal", and our Chinese
     writes Ambonnay 安博内 where the pattern guessed 昂博内.

     It did find one real thing, which is why it stays: Anselme Selosse was
     写作 塞洛斯 on two cards and 瑟洛斯 on two others — the same man spelled two
     ways in the Chinese view, invisible to everyone who reads this repo. */
  const STORIES = {
    /* Zinfandel is Tribidrag: he carried the grape home from Napa, and
       without both names the sentence is just an American buying vines. */
    "Benmosche Family": [/\bnap[ae]\b|纳帕/i, /tribidrag|特里比德拉格/i],
    /* Three generations by name — grandfather's plot, father's second job,
       and the range that now carries the father's name. */
    "Benvenuti": [/pietro|彼得罗/i, /livio|利维奥/i],
    /* Grk has functionally female flowers and cannot set fruit without a
       Plavac planted to pollinate it — which DNA then shows is its own
       relative, through Tribidrag. Defora is the site Frano Milina replanted
       after phylloxera. Lose any of the three and it is a boring grape. */
    "Bire": [/plav[ae]c|普拉瓦茨/i, /tribidrag|特里比德拉格/i, /defor|德福拉/i],
    /* He saved Gegić from extinction; the Michelin star came after. */
    "Boškinac": [/gegi|格吉奇/i, /michelin|米其林/i],
    /* Twelve years making Agrolaguna's wine before his own label, OMO. */
    /* Third batch, 2026-08-03. */
    "Markus": [/fetivi/i],
    "Matošević": [/grimald|格里马尔达/i, /vinistr/i],
    "Meneghetti": [/relais/i],
    "Miloš": [/ponik|波尼克韦/i, /garmaz|加尔马兹/i],
    "Mrgudić": [/moskar/i, /postup/i],
    "Niko Bura": [/ruža dalmatinska|ruza dalmatinska/i],
    "Rizman": [/komarn|科马尔纳/i, /vianna|维亚纳/i],
    "Skaramuča": [/dingač|dingac|丁加奇/i],
    "Šember": [/pavlovčani|pavlovcani|帕夫洛夫恰尼/i, /plavec|普拉韦茨/i],
    "Tomaz": [/barbarossa|巴巴罗萨/i],
    /* Fourth batch and the owner's corrections, 2026-08-03. Krajančić must
       credit both authors of Wine Grapes by name, and Budinski's DipWSET is
       the qualification behind everything else the blurb claims. */
    "Krajančić": [/jancis|简希斯/i, /vouillamoz|武亚莫兹/i],
    /* The Erdoro cross-reference runs both ways as of 2026-08-05; Erdoro's
       card had named Budinski all along, and his named nothing back. */
    "Budinski": [/agrolagun|阿格罗拉古纳/i, /\bomo\b/i, /dipwset/i, /erdoro/i],
    "Clai": [/trst|trieste|triest|的里雅斯特/i, /gravner|格拉夫纳/i],
    "Tomac": [/seloss|塞洛斯/i, /decanter/i],
    "Wise Grus": [/daruvar|达鲁瓦尔/i],
    "Aura": [/karbun/i],
    /* The German shelf, 2026-08-03. Dates carry through every language and
       are the spine of each of these stories. */
    "Egon Müller": [/scharzhof|沙兹/i, /molitor|莫利托/i, /lubentiushof/i],
    "Prüm": [/jodocus|约多库斯/i],
    "Zilliken": [/geltz|盖尔茨/i, /fud/i],
    /* Eva Clüsserath is married to Philipp Wittmann, which is why two German
       estates on this list are one family — the point of the blurb. */
    "Clüsserath": [/wittmann|维特曼/i, /rheinhess|莱茵黑森/i],
    "Heymann-Löwenstein": [/terrassenmosel/i],
    /* Trimmed 2026-08-05: the owner found the association politics killed the
       mood between the father's death and the Röttgen. Molitor and Lubentiushof
       now appear only on Egon Müller's card, where the walkout is the story
       rather than a detour — the guard there still requires both names. */
    "Knebel": [/m[üu]ller|穆勒/i, /röttgen/i],
    "Wittmann": [/cl[üu]sserath|克吕塞拉特/i],
    /* Shortened 2026-08-05 at the owner's request — the founding date and the
       Biodyvin line went with it, so the guard now names what the card is
       actually about: the 1828 tax survey and the 1994 self-classification. */
    "Bürklin-Wolf": [/gaisböhl|盖斯波尔/i],
    "Christmann": [/\bvdp\b/i, /sophie|索菲/i],
    /* German spirits and Italy, first round (Piedmont), 2026-08-03. Note the
       stems again: Italian calls the saint Uberto, and Croatian declines
       Teresa to "Teresom". */
    "Jägermeister": [/hubert|uberto|休伯特/i],
    "Monkey 47": [/collins|柯林斯/i],
    "Brick Gin": [/weimar|魏玛/i],
    "Roagna": [/asili|阿西利/i],
    /* Darmagi is the whole anecdote: what Angelo's father muttered every time
       he walked past the Nebbiolo his son had replaced with Cabernet. */
    "Crissante Alessandria": [/teres|特蕾莎/i],
    "Lalù": [/pollenz|波伦佐/i],
    "Le Piane": [/cerri|切里/i],
    /* Tuscany, 2026-08-03. French calls the city Lucques, so the stem has to
       allow both spellings — the same declension trap in a different guise. */
    "Isole e Olena": [/cepparello|切帕雷洛/i],
    "Conti Costanti": [/matrichese/i],
    "Poggio Scalette": [/carbonaione/i],
    "Chiara Condello": [/spungone/i],
    "Magliano": [/luc[cq]|卢卡/i],
    /* Italy round three, the Northeast, 2026-08-03. */
    "Radikon": [/kante|坎特/i],
    "Vodopivec": [/gravner|格拉夫纳/i],
    /* 1998 dropped 2026-08-05 when the card was reordered to open on the line
       that matters: he did not change the wine, he changed the appellation. */
    "Damijan": [/gravner|格拉夫纳/i, /colli/i, /calvari/i],
    "Prinčič": [/oslav|奥斯拉维亚/i],
    "Vie di Romans": [/gianfranco|詹弗兰科/i],
    /* Veneto, Alto Adige, Sicily and the coast, 2026-08-03. */
    "Dal Forno": [/quintarelli|昆塔雷利/i],
    "Ca' La Bionda": [/castellani|卡斯泰拉尼/i],
    "Benanti": [/pietramarina/i],
    "Donnafugata": [/ben ry|风之子/i],
    "Lageder": [/löwengang/i],
    "Dipoli": [/voglar/i],
    "Duemani": [/demet/i],
    /* Austria, 2026-08-04. */
    /* 1715 dropped 2026-08-05: the card opened on two founding dates and
       buried the 25 clones and the Smaragd lizard behind them. */
    "Prager": [/\b25\b/, /smaragd/i, /federspiel/i],
    "Muster": [/opok/i, /tscheppe|切佩/i],
    /* The American shelf, 2026-08-04. */
    "Ridge": [/18/],
    "Heitz": [/tchelistcheff|切利斯切夫/i, /montelena|蒙特兰那/i],
    "Mayacamas": [/fisher|费舍尔/i],
    "Cakebread": [/adams|亚当斯/i, /2\.500|2 500|\$2,500/],
    "Togni": [/peynaud|佩诺/i, /lascombes|拉斯康/i],
    /* 2026-08-05: the card opened with four numbers stacked up. 1859 and 2013
       became "154 years, and then this one — in Oregon", which is the same
       fact told as a surprise instead of as a pair of dates. */
    "Résonance": [/154/, /lardi[eè]re|拉尔迪耶/i],
    "Walter Scott": [/twa|环球航空/i],
    "Tyler": [/sanford/i, /mae estate/i],
    "Domaine Eden": [/martin ray|马丁·雷/i, /mudd|马德/i],
    /* Owner's flesh pass, 2026-08-04. Each of these is the fact the blurb was
       rewritten around; losing it puts the card back where it started. */
    "Boschis": [/altare|阿尔塔雷/i],
    "Montevertine": [/trebbiano|特雷比亚诺/i, /manfredi|曼弗雷迪/i],
    "Soldera": [/sangiovese|桑娇维塞/i, /graziella|格拉齐耶拉/i],
    "Giuseppe Quintarelli": [/rosso del bepi/i],
    /* Darmagi is not our bottle; the Barbaresco is. The story is the 17 years
       when this was the only wine of theirs allowed to carry the name. */
    "Ornellaia": [/antinori|安蒂诺里/i, /abramovi|阿布拉莫维奇/i],
    "Antinori": [/tignanello|天娜/i, /albiera|阿尔比耶拉/i, /alessia|阿莱西娅/i],
    "Poggio di Sotto": [/gambelli|甘贝利/i, /decanter/i],
    "Tenuta San Guido": [/tachis|塔基斯/i, /sass/i],
    /* France, 2026-08-04. The Chablis pair must keep pointing at each other:
       Raveneau married a Dauvissat, and losing that in one language loses the
       reason both cards exist. */
    "Domaine Armand Rousseau": [/baudoin|博杜安/i],
    "Raveneau": [/dauvissat|多维萨/i],
    "Dauvissat": [/raveneau|拉沃诺/i],
    "Hubert Lamy": [/30[ .,]000/],
    "Jules Desjourneys": [/chauvet|肖韦/i],
    "Lignier": [/romain|罗曼/i],
    "Piuze": [/qu[eé]bec|魁北克/i],
    "Bernard-Bonin": [/michelot|米什洛/i],
    "Rémi Jobard": [/stockinger|施托金格/i],
    /* "Beaune" declines to "Beauna" in Slovenian, so match the stem. */
    "David Moret": [/beaun|博讷/i],
    "Moret-Nominé": [/moret|莫雷/i],
    "Machard de Gramont": [/axelle|阿克塞尔/i],
    "Chartron": [/dupard|迪帕尔/i],
    "Mikulski": [/boillot|布瓦洛/i],
    "Pascal Cotat": [/damn/i, /fran[cç]ois|弗朗索瓦/i],
    "Crochet": [/caillottes/i],
    "l'Écu": [/bossard|博萨尔/i],
    /* Champagne, 2026-08-04. Four of these carry a cross-reference to another
       card, and a cross-reference is exactly what a lazy translation drops. */
    "Roederer": [/car|tsar|zar|沙皇|aleksand|alexand/i, /pez/i],
    "Krug": [/1[.,]84/, /clos du mesnil/i],
    /* Without Delamotte the point of declaring fewer than 45 vintages is lost:
       the fruit does not disappear, it becomes the sister house's wine. */
    "Salon": [/\b45\b/, /delamotte/i],
    "Delamotte": [/salon/i, /mesnil|勒梅尼/i],
    /* The solera came from López de Heredia and Jerez, and Heredia is on this
       list. Croatian and Slovenian decline the surname — match the stem. */
    "Jacques Selosse": [/heredi/i, /soler|索莱拉/i],
    "Moët": [/pérignon|perignon|培里侬/i, /hautviller|奥维莱/i, /p2/i],
    "Billecart-Salmon": [/elisabeth|伊丽莎白/i],
    "Deutz": [/geldermann|热尔德曼/i, /aÿ|艾伊/i],
    "Henri Giraud": [/argon|阿尔贡/i, /\b12\b/],
    "Egly-Ouriet": [/ambonnay|安博内/i],
    "De Sousa": [/portug|portog|葡萄牙/i],
    /* Gautherot trained at Selosse, and the horse is the line a guest repeats.
       Every language declines or compounds it: konj- / cheva- / cavall- /
       caball- / Pferd / horse / 马. */
    "Vouette": [/seloss|塞洛斯/i, /konj|horse|cheva|cavall|pferd|caball|马/i],
    "Ruppert-Leroy": [/essoyes|埃索瓦/i, /demet/i],
    "Pertois-Moriset": [/cécile|cecile|塞西尔/i],
    "L'Hoste": [/bassuet|巴叙埃/i, /vitry|维特里/i],
  };
  const bad = [];
  for (const [name, patterns] of Object.entries(STORIES)) {
    const rec = producers[name];
    if (!rec || !rec.blurb) { bad.push(`${name}: no producer record`); continue; }
    for (const lc of ["hr", "en", "it", "fr", "de", "zh", "sl", "es"]) {
      const text = rec.blurb[lc];
      if (!text) { bad.push(`${name}/${lc}: missing`); continue; }
      const lost = patterns.filter((p) => !p.test(text)).map(String);
      if (lost.length) bad.push(`${name}/${lc}: lost ${lost.join(" ")}`);
    }
  }
  /* The Santa Elisabetta note is the same request in the wine's own record:
     the guest asked what the cuvée actually is, and 330 m is the fact the
     whole selection story hangs off. A bare number travels through every
     language, including Chinese. */
  const se = library["benvenuti--santa-elizabeta-2021"];
  if (!se || !se.note) bad.push("Santa Elizabeta 2021: no note");
  else for (const lc of ["hr", "en", "it", "fr", "de", "zh", "sl", "es"])
    if (!/330/.test(se.note[lc] || "")) bad.push(`Santa Elizabeta/${lc}: note lost the 330 m site`);

  /* The error the owner caught twice: a blurb selling a wine we do not pour.
     Ivanić's advertised his Škrlet "Pukli kamen" when we list only his Pinot,
     and Niko Bura's opened on Dingač when the only Bura on the list is the
     prošek. Both are fixed; this pins the second, because the family really
     has farmed Dingač since 1410 and it is the tempting thing to lead with.
     A guest who reads Dingač here and cannot order it has been sold a wine
     twice — once by the card and once by the waiter saying no. */
  for (const [lc, text] of Object.entries(producers["Niko Bura"].blurb))
    if (/dingač|dingac|丁加奇/i.test(text))
      bad.push(`Niko Bura/${lc}: names Dingač, which we do not pour from them`);

  /* One caron, the whole meaning: "opraši" is pollinates, "oprasi" is farrows.
     The Grk blurb turns on Plavac pollinating it, so this typo made the
     sentence comic in the one language most guests read it in. */
  if (/\boprasi\b/i.test(producers["Bire"].blurb.hr))
    bad.push('Bire/hr: "oprasi" (farrows) — it is "opraši"');

  /* A Bordeaux producer must be a château, never an appellation. Five of them
     were appellations until 2026-08-04, so the "about the winemaker" block
     could only ever describe a place — and one key, "Saint-Émilion Grand Cru",
     was doing duty for two different châteaux at once, which no single blurb
     can do honestly. */
  const APPELLATION = /^(Saint-Est[eè]phe|Saint-[EÉ]milion.*|Pomerol|Saint-Julien|Sauternes|Margaux|Pauillac|Graves)$/i;
  for (const it of items) {
    if (it.insight.country === "FR" && APPELLATION.test(String(it.producer || "").trim()))
      bad.push(`${it.name}: producer "${it.producer}" is an appellation, not a house`);
  }

  /* Reinhard Löwenstein announced the sale of the estate in November 2025 and
     his daughter Sarah did not take it on; the blurb said she ran it, which
     was true when it was written and stopped being true two months later.
     A living fact needs a guard, because nothing else will notice. */
  for (const [lc, text] of Object.entries(producers["Heymann-Löwenstein"].blurb))
    if (/sarah/i.test(text)) bad.push(`Heymann-Löwenstein/${lc}: still says Sarah runs it`);
  expect(bad, "house stories that lost their point").toEqual([]);
});

test("no nail ornament converges on a single point", () => {
  /* Added 2026-08-02: the water/juice ornament's citrus was drawn as spokes
     radiating from one shared centre, which reads as a starburst rather than
     as segments — the owner could not tell it was fruit. The whole set is
     built of nails that never touch, so three strokes meeting at one point is
     the tell, whichever ornament it happens in. */
  const src = readFileSync(resolve(HERE, "../js/app.js"), "utf8");
  const icons = /const ICONS = \{([\s\S]*?)\n\};/.exec(src);
  expect(icons, "ICONS block not found").toBeTruthy();
  const bad = [];
  for (const m of icons[1].matchAll(/^\s*(\w+): '(<svg[^']*)'/gm)) {
    const [, name, svg] = m;
    if (!/stroke-linecap/.test(svg)) continue;           // the nail motifs only
    const seen = new Map();
    for (const d of svg.matchAll(/M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)/g))
      for (const pt of [`${d[1]},${d[2]}`, `${d[3]},${d[4]}`])
        seen.set(pt, (seen.get(pt) || 0) + 1);
    for (const [pt, n] of seen) if (n > 2) bad.push(`${name}: ${n} strokes meet at ${pt}`);
  }
  expect(bad, "an ornament radiates from a point").toEqual([]);
});

test("the pairing vocabulary is shared, not one wine's private list", () => {
  /* Added 2026-08-02: three bottles carried pairings pasted verbatim from their
     producer's own notes — `salmon_zucchini_tart`, `goat_cheese_veg_tiramisu`,
     `scallops_basil_mustard`, `istrian_fuzi`, `green_tomato_sorbet` and a dozen
     more, each on exactly one wine. On the card they read as a shopping list;
     in the sommelier they matched nothing, because no dish speaks a vocabulary
     invented for one bottle. A pairing has to be a food, not a recipe. */
  const count = new Map();
  for (const it of items)
    for (const p of (it.insight || {}).pairings || []) count.set(p, (count.get(p) || 0) + 1);
  const singletons = [...count].filter(([, n]) => n === 1).map(([p]) => p);
  /* Two exemptions, both foods rather than recipes. `pasticada` is on the
     kitchen's menu, which is the whole point of a specific key. `smoked_fish`
     is on one peated Islay because peat and smoked salmon is the pairing —
     rare here only because we pour one Islay. */
  const menuKeys = new Set(menu.dishes.flatMap((d) => d.pairings || []));
  const allowed = new Set([...menuKeys, "smoked_fish"]);
  const orphaned = singletons.filter((p) => !allowed.has(p));
  expect(orphaned, "pairings on exactly one wine and no dish").toEqual([]);

  /* And no two keys for one food. */
  for (const [a, b] of [["chocolate", "dark_chocolate"], ["sushi_sashimi", "sushi"],
                        ["fish", "white_fish"], ["red_meat", "beef"], ["game_birds", "game"]])
    expect(count.has(a), `"${a}" is a second name for "${b}"`).toBe(false);
});

test("every dish pairing and style can actually be poured", () => {
  /* The Tiramisu asked for `coffee`, which was in no dictionary and on no
     wine, so it scored zero silently. validate.mjs now fails the deploy on
     that; this says the same thing where a developer will read it. */
  const winePairings = new Set(items.flatMap((i) => (i.insight || {}).pairings || []));
  const wineStyles = new Set(items.map((i) => (i.insight || {}).style).filter(Boolean));
  const bad = [];
  for (const d of menu.dishes) {
    for (const p of d.pairings || []) if (!winePairings.has(p)) bad.push(`${d.name.en}: pairing ${p}`);
    for (const s of d.styles || []) if (!wineStyles.has(s)) bad.push(`${d.name.en}: style ${s}`);
  }
  expect(bad, "menu asking for something no wine carries").toEqual([]);
});

test("no wine claims a food it clashes with", () => {
  /* Added 2026-08-02 (owner: "I don't want non-compatible wine-food
     pairings... quality before quantity"). All 964 pairing tags were read
     against five rules; four wines failed and were corrected:

       Pertois-Moriset rosé      `desserts`       → light_starters
       Henri Giraud Hommage      `dark_chocolate` → removed
       Dom Pérignon P2           `game`           → poultry
       Jacques Selosse Rosé      `game`           → charcuterie

     The last two were an error I made merging the vocabulary: Moët's own note
     says *pigeon*, and `pigeon` → `game` turned a game bird into venison on
     the card.

     These are genuine clashes, not house style. Anything a sommelier would
     defend is left alone — the same rules run in validate.mjs so a bad tag
     fails the deploy rather than reaching a guest. */
  const DESSERT = ["desserts", "fruit_desserts", "dark_chocolate"];
  const RED_MEAT = ["beef", "steak", "lamb", "game", "bbq", "stews", "pasticada"];
  const DELICATE = ["oysters", "caviar", "sushi", "white_fish", "grilled_fish", "shellfish"];
  const bad = [];
  for (const it of items) {
    const ins = it.insight || {};
    if (ins.kind === "spirit" || !ins.style) continue;
    const bubbles = /^(sparkling|champagne)/.test(ins.style);
    for (const p of ins.pairings || []) {
      const at = `${it.producer} — ${it.name} (${ins.style}): ${p}`;
      const sweetish = ins.sweetness === "sweet" || ins.sweetness === "semi_sweet";
      /* A Brut rosé sparkling with a red-fruit dessert is the one allowed
         crossing, and a real pairing — the kitchen's strawberry dish asks for
         champagne_rose itself. */
      const roseBerries = bubbles && /rose$/.test(ins.style) && p === "fruit_desserts";
      if (!sweetish && DESSERT.includes(p) && !roseBerries) bad.push(`${at} — dry wine, sweet dish`);
      if (ins.style === "sweet" && [...RED_MEAT, ...DELICATE, "poultry", "veal", "pork",
          "white_meat", "pasta", "risotto", "pizza"].includes(p)) bad.push(`${at} — sweet wine, savoury main`);
      if (/^(red_full|red_mature)$/.test(ins.style) && DELICATE.includes(p)) bad.push(`${at} — tannin and iodine`);
      if ((bubbles || /^white/.test(ins.style)) && RED_MEAT.includes(p)) bad.push(`${at} — no weight for red meat`);
      if (bubbles && p === "dark_chocolate") bad.push(`${at} — chocolate strips a dry sparkler`);
    }
  }
  expect(bad, "incompatible wine and food").toEqual([]);
});

test("pairings are stored best food first", () => {
  /* Added 2026-08-02 (owner: "rank the best pairing for each wine and match
     them accordingly"). The order is not decoration: the card prints it as
     stored, and `dishScore()` weights the wine's first food at 4 points, its
     second at 3, its third at 2 and the rest at 1. So an order that drifts —
     a new tag appended at the end, say — quietly changes both what a guest
     reads and which wine the sommelier reaches for.

     The table is scripts/lib/pairing-rank.mjs: the style's own order, with a
     short list of grapes whose classic dish outranks it (Nebbiolo takes
     truffles before steak, Riesling takes the spice, Pinot Noir the bird). */
  const bad = [];
  for (const it of items) {
    const ins = it.insight || {};
    if (ins.kind === "spirit" || !ins.pairings) continue;
    const want = rankPairings(ins).join(",");
    const have = ins.pairings.join(",");
    if (want !== have) bad.push(`${it.producer} — ${it.name}: ${have} should be ${want}`);
  }
  expect(bad, "pairings not in ranked order").toEqual([]);
});

test("the ranking table covers every food actually used", () => {
  /* A tag missing from its style's order sorts to the end regardless of how
     good the pairing is — silently. Better to notice. */
  const missing = new Set();
  for (const it of items) {
    const ins = it.insight || {};
    if (ins.kind === "spirit" || !ins.pairings) continue;
    const order = STYLE_ORDER[ins.style] || [];
    for (const p of ins.pairings) if (!order.includes(p)) missing.add(`${ins.style}: ${p}`);
  }
  expect([...missing], "foods with no place in their style's order").toEqual([]);
});

test("a fried dish does not ask for a rich, sweet-edged white", () => {
  /* Added 2026-08-02 (owner: "what was the reasoning for PG Albert Mann with
     residual sugar for wiener schnitzel?"). There wasn't a good one. The dish
     listed `white_rich` among its target styles, so Albert Mann's Hengst —
     off-dry, 14.5%, honey and pineapple — scored three points for being
     exactly what the dish asked for. Breaded and fried wants acidity to cut
     the crumb, which is why Austria drinks Grüner and dry Riesling with it.

     The wine's own `white_meat` tag is fine and stays: an Alsace Grand Cru
     Pinot Gris with roast pork or guinea fowl is classic. It was the dish that
     was wrong. */
  const fried = menu.dishes.filter((d) => /Schnitzel|tempura|Fritto/i.test(d.name.en));
  expect(fried.length, "no fried dishes found — did the menu change?").toBeGreaterThan(1);
  const bad = fried
    .filter((d) => (d.styles || []).includes("white_rich"))
    .map((d) => d.name.en);
  expect(bad, "a fried dish asking for a rich white").toEqual([]);
});

test("the same wine is one library entry, not two that differ only by name", () => {
  /* Added 2026-08-03 (owner spotted it): "Cifra 2021 (Demeter biodinamika)" was
     the by-the-glass listing and "Cifra 2021" the bottle — two library entries,
     byte-identical apart from the parenthetical. The library split collapsed 24
     such duplicates in July by matching on name; this one slipped through
     because the names were not the same.

     A duplicate is not cosmetic. The two drift apart the first time anyone
     edits one of them, and the guest reads different tasting notes for the same
     wine depending on whether they tapped the glass list or the bottle list. */
  const norm = (s) => String(s).toLowerCase().replace(/[()]/g, "").replace(/\s+/g, " ").trim();
  const bad = [];
  const byProducer = new Map();
  for (const [ref, w] of Object.entries(library)) {
    /* Only things with an insight: Coca-Cola and Coca-Cola Zero are two
       products that share a producer and carry no facts to compare. */
    if (!w.insight) continue;
    if (!byProducer.has(w.producer)) byProducer.set(w.producer, []);
    byProducer.get(w.producer).push({ ref, w });
  }
  for (const [, group] of byProducer) {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j];
        const na = norm(a.w.name), nb = norm(b.w.name);
        if (na !== nb && !na.startsWith(nb) && !nb.startsWith(na)) continue;
        const strip = (x) => JSON.stringify({ ...x.w, name: undefined });
        if (strip(a) === strip(b))
          bad.push(`${a.ref} and ${b.ref} are the same wine under two names`);
      }
  }
  expect(bad, "duplicate library entries").toEqual([]);
});

test("residual sugar is g/l without the unit, and only on wines that have any", () => {
  /* Added 2026-08-03 (owner asked for RS on the 23 non-dry still wines). It
     sits under the same rule as alcohol: the producer's own sheet, or a
     listing quoting the analysis for that exact wine and vintage. A
     neighbouring vintage is not a source — Zilliken's Rausch Kabinett measured
     48.6 g/l in 2023 and 60 in 2019, so borrowing across years invents a
     number.

     Stored as a string so a producer who publishes a range keeps it: widened
     2026-08-03 for Ca' La Bionda's Recioto, which is 120-140 g/l on their own
     page and nothing narrower. See scripts/lib/rs.mjs.

     Populated on nine wines, because nine is how many I could source. See
     CLAUDE.md before spending another day on it: RS is far less published than
     alcohol, and most of the German Prädikat producers publish nothing. */
  const bad = [];
  for (const it of items) {
    const ins = it.insight || {};
    if (ins.rs == null) continue;
    const rs = parseRs(ins.rs);
    if (!rs) { bad.push(`${it.name}: rs is ${JSON.stringify(ins.rs)}, want g/l with no unit`); continue; }
    if (ins.sweetness === "dry") bad.push(`${it.name}: tagged dry but carries a residual-sugar figure`);
    /* A number this size is a dessert wine, whatever the sweetness field says.
       Judged on the bottom of a range: if even that is over the line, so is the
       wine. */
    if (rs.lo > 45 && ins.sweetness !== "sweet") bad.push(`${it.name}: ${ins.rs} g/l is sweet by any definition, but tagged ${ins.sweetness}`);
  }
  expect(bad, "residual-sugar problems").toEqual([]);
  expect(items.filter((i) => (i.insight || {}).rs != null).length,
    "no wine carries a residual-sugar figure any more — was the data lost?").toBeGreaterThan(0);
});
test("no source file contains a stray control character", () => {
  /* 2026-08-04, and this one was invisible for weeks. Writing a regex through
     a shell heredoc collapsed the escape, so `\b` reached the file as a raw
     0x08 byte: `/grk\b/` became `/grk<BS>/`, which is a valid regex that can
     never match, because no text contains a backspace. Three regexes died
     silently that way — the Grk and the Sauvignon rules in pairing-rank.mjs,
     which left both Grks and both Sancerres out of the grape ranking and put
     the wrong food first on four cards, and the leaked-key detector in
     i18n.spec.mjs, which had been matching nothing at all.

     Nothing else caught it: the files parse, the tests pass, and a diff shows
     the byte as an invisible column. So the guard is at the byte level. Tab,
     newline and carriage return are the only control characters this repo has
     any business containing. */
  const ALLOWED = new Set([9, 10, 13]);
  const roots = ["js", "css", "scripts", "tests", "data", "library", "lists"];
  const bad = [];
  const walk = (dir) => {
    for (const e of readdirSync(resolve(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(rel); continue; }
      if (!/\.(mjs|js|json|css|html)$/.test(e.name)) continue;
      const buf = readFileSync(resolve(ROOT, rel));
      for (let i = 0; i < buf.length; i++) {
        const c = buf[i];
        if (c < 32 && !ALLOWED.has(c)) {
          const line = buf.subarray(0, i).filter((b) => b === 10).length + 1;
          bad.push(`${rel}:${line}: control byte 0x${c.toString(16).padStart(2, "0")}`);
          break;   /* one report per file is enough to send someone looking */
        }
      }
    }
  };
  roots.forEach(walk);
  expect(bad, "stray control bytes — almost certainly a mangled regex escape").toEqual([]);
});
test("VDP is explained on every card that uses it", () => {
  /* Owner, 2026-08-05: "not sure if people understand what VDP means. we have
     explanation in christmann, but we use it in other places as well." It was
     on four cards and glossed on exactly one. A guest reads one card, not
     four, so the gloss has to travel with the term — the same reason a house
     story lives in producers.json rather than on one bottle's note.

     Checked per language, because a gloss is precisely the clause that
     survives translation into six languages and quietly vanishes in the other
     two. */
  const GLOSS = {
    hr: /udru/i, en: /association/i, it: /associazione/i, fr: /association/i,
    de: /verband/i, zh: /联合会|协会/, sl: /združenj/i, es: /asociaci/i,
  };
  const bad = [];
  let mentions = 0;
  for (const [name, rec] of Object.entries(producers)) {
    if (!rec || !rec.blurb) continue;
    for (const [lc, text] of Object.entries(rec.blurb)) {
      if (!/VDP/.test(text) || !GLOSS[lc]) continue;
      mentions++;
      if (!GLOSS[lc].test(text)) bad.push(`${name}/${lc}: says VDP without saying what it is`);
    }
  }
  expect(bad, "VDP used with no explanation of what it is").toEqual([]);
  /* Otherwise dropping the term everywhere would make this pass vacuously. */
  expect(mentions, "no card mentions the VDP any more — was the guard left behind?").toBeGreaterThan(8);
});
test("no story guard is silently overridden by a duplicate key", () => {
  /* 2026-08-05. STORIES is a JS object literal, so a key written twice is not
     an error — the later entry simply wins and the earlier one never runs.
     Nine keys had drifted into being written twice, and four of them tested
     something the winner did not: Ornellaia's cross-reference to Antinori,
     Montevertine's trebbiano, Soldera's sangiovese, Antinori's Tignanello.
     All four passed once merged, so nothing was actually broken — which is
     exactly why nobody noticed for weeks.

     It has to be checked in the source text; by the time the object exists,
     the duplicate is gone. Same reason as the stray-control-byte guard. */
  const src = readFileSync(resolve(HERE, "data.spec.mjs"), "utf8");
  const s = src.indexOf("const STORIES = {");
  const e = src.indexOf("\n  };", s);
  expect(s, "STORIES block not found — did it get renamed?").toBeGreaterThan(-1);
  const keys = [...src.slice(s, e).matchAll(/^    "([^"]+)":/gm)].map((m) => m[1]);
  const seen = new Set(), dup = [];
  for (const k of keys) { if (seen.has(k)) dup.push(k); seen.add(k); }
  expect(dup, "keys written twice — the earlier guard never runs").toEqual([]);
  expect(keys.length, "STORIES looks empty — did the regex stop matching?").toBeGreaterThan(50);
});

test("a percentage is never separated from its number", async () => {
  /* Guards 2026-08-12 (owner: "15 %" should be "15%", "check all and put it
     always together — without blanks"). The house rule is one glyph, on every
     card and in every language, which also means the narrow and non-breaking
     spaces French and German typography would otherwise insert.

     Covers the blurbs, the library (notes and insight strings), the UI
     dictionaries and the spirits vocabulary — the alcohol line is built in
     app.js as `${alcohol}% vol.`, so a stray space there would appear on 300
     cards at once. */
  const files = ["js/app.js", "js/i18n.js", "js/spirits.js",
                 "data/producers.json", "library/wines.json", "data/menu.json"];
  const spaced = /(\d)[\s\u00a0\u202f]+%/g;
  const bad = [];
  for (const f of files) {
    const text = readFileSync(resolve(HERE, "..", f), "utf8");
    for (const m of text.matchAll(spaced))
      bad.push(`${f}: …${text.slice(Math.max(0, m.index - 30), m.index + 6)}…`);
  }
  expect(bad, "a space between a number and its % sign").toEqual([]);
});

test("a parked dish keeps everything it will need next season", () => {
  /* Owner, 2026-09-04: the kitchen's card is seasonal, so a dish that comes off
     it in September is usually back next spring. Deleting it would throw away
     eight names and a hand-checked pairing set and make us re-invent them every
     year, so it is parked with `"off": true` instead. Parked dishes are held to
     exactly the same standard as live ones — that is the whole point of keeping
     them — and the app must not offer wine for one. */
  const menu = JSON.parse(readFileSync(resolve(ROOT, "data/menu.json"), "utf8"));
  const bad = [];
  for (const d of menu.dishes) {
    if (!d.off) continue;
    if (d.off !== true) bad.push(`${d.name.hr}: "off" must be true or absent`);
    if (!(d.pairings || []).length) bad.push(`${d.name.hr}: parked without its pairings`);
    if (!(d.styles || []).length) bad.push(`${d.name.hr}: parked without its styles`);
    for (const lc of ["hr", "en", "it", "fr", "de", "sl", "es", "zh"])
      if (!d.name[lc]) bad.push(`${d.name.hr}: parked without its ${lc} name`);
  }
  expect(bad, "a parked dish is missing what it was parked for").toEqual([]);
  expect(menu.dishes.filter((d) => d.off).length,
    "nothing is parked — did a seasonal change delete dishes instead?").toBeGreaterThan(0);
});

test("every spirit's region is where it is distilled, not where the fruit grew", () => {
  /* Owner, 2026-09-04: "I want what makes the most sense and have it unanimous."
     Cimarrón read "Los Altos, Jalisco" — where its agave grows — while it is
     distilled at Tequileña in the town of Tequila, and the three older Inga
     grappas said "Piemonte" where their fourth said the town. The rule is the
     one every other spirit already followed: the region line is the still's
     address. Where the fruit came from is the note's job — which is exactly
     what Cimarrón's note and the Amarone grappa's note now do. */
  /* "Clairin" is a Velier label over three separate Haitian distilleries —
     Sajous at Saint-Michel-de-l'Attalaye, Casimir at Barradères, Vaval at
     Cavaillon. Three addresses under one name is the truth there, not a drift.
     Any other producer giving two addresses is one distillery contradicting
     itself, which is what this catches. */
  const BOTTLER_LABELS = new Set(["Clairin"]);
  const spirits = items.filter((i) => (i.insight || {}).kind === "spirit");
  const byProducer = new Map();
  for (const s of spirits) {
    if (!s.producer || BOTTLER_LABELS.has(s.producer)) continue;
    if (!byProducer.has(s.producer)) byProducer.set(s.producer, new Set());
    byProducer.get(s.producer).add(s.insight.region || "");
  }
  const split = [...byProducer].filter(([, r]) => r.size > 1)
    .map(([p, r]) => `${p}: ${[...r].map((x) => `"${x}"`).join(" vs ")}`);
  expect(split, "one distillery giving two different addresses").toEqual([]);
});

test("a name does not repeat the heading it sits under", () => {
  /* Owner, 2026-09-04: four rows reading "Grappa Bianca, Grappa Barrique,
     Grappa Riserva…" under a heading that already says GRAPPA. The eye skips
     seven characters on every row before it reaches the word that tells them
     apart — the same cost that moved the bottle format out of the name.

     Only where the word is *pure* repetition. It is deliberately not applied to
     gin or rum, where the leading words are a claim rather than an echo:
     Hampden's "Pure Single Jamaican Rum 8Y" is the strictest designation in rum
     and the whole point of its note, and "American Single Malt" says which kind
     of whisky Westward makes. Search is unaffected either way — itemHay pushes
     every language's class string, so "grappa", "vermut" and "vermouth" still
     reach these bottles through "Grappa · mlada" and "Vermut di Torino". */
  const { list } = joinRaw();
  const ECHO = { grappa: /^grappa\b/i, vermouth: /^vermouth\b/i };
  const bad = [];
  for (const s of list.sections) for (const c of s.categories) {
    const re = ECHO[c.id];
    if (!re) continue;
    for (const g of c.groups) for (const i of g.items)
      if (re.test(i.name)) bad.push(`${c.id}: "${i.name}" repeats its own heading`);
  }
  /* and the one that said it backwards */
  for (const s of list.sections) for (const c of s.categories)
    if (c.id === "tequila")
      for (const g of c.groups) for (const i of g.items)
        if (/\btequila\b/i.test(i.name)) bad.push(`tequila: "${i.name}" repeats its own heading`);
  expect(bad).toEqual([]);
});

test("ratings are stored in critic order, not score order", () => {
  /* Added with the ranking (owner, 2026-09-06): the order on a card is how
     much the opinion is worth, so a Parker 95 stands above a Suckling 97.
     Before this, ratings were sorted by score and 89 wines led with the
     loudest number rather than the most authoritative one. */
  const bad = [];
  for (const it of items) {
    if (!it.ratings || it.ratings.length < 2) continue;
    const want = rankRatings(it.ratings, it).map((r) => r.critic).join(" · ");
    const have = it.ratings.map((r) => r.critic).join(" · ");
    if (want !== have) bad.push(`${it.name}: ${have} — should be ${want}`);
  }
  expect(bad).toEqual([]);
});

test("a specialist outranks a generalist inside their own region only", () => {
  /* The rule that makes the ranking defensible: Jasper Morris is the Burgundy
     reference and must not sit under Wine Spectator on a Gevrey, but he has no
     claim on a Napa Cabernet. A flat global list gets one of those two wrong. */
  const burgundy = { insight: { country: "FR", region: "Gevrey-Chambertin, Côte de Nuits, Bourgogne" } };
  const napa = { insight: { country: "US", region: "Napa Valley, California" } };
  expect(criticRank("Jasper Morris", burgundy)).toBeLessThan(criticRank("Wine Spectator", burgundy));
  expect(criticRank("Jasper Morris", napa)).toBeGreaterThan(criticRank("Wine Spectator", napa));
  /* Promotion stops short of the three global references. */
  expect(criticRank("Jasper Morris", burgundy)).toBeGreaterThan(criticRank("Vinous", burgundy));
  /* And every specialist region is spelled the way the data spells it, or the
     promotion silently never fires. */
  const rungs = new Set();
  for (const it of items) {
    const ins = it.insight || {};
    for (const r of String(ins.region || "").split(",")) rungs.add(r.trim());
    if (ins.country) rungs.add(ins.country);
  }
  const dead = [];
  for (const [critic, where] of Object.entries(CRITICS.specialists))
    for (const w of where) if (!rungs.has(w)) dead.push(`${critic}: "${w}" matches no wine on the list`);
  expect(dead).toEqual([]);
});

test("every Robert Parker score has been checked against the source", () => {
  /* Added 2026-09-06, when the last of the 76 was read off robertparker.com.
     Eleven of them had been wrong, so the point of `checked` is that an
     unverified Parker score is now visible instead of indistinguishable. This
     fails when one is pasted in without being looked up — deliberately: it is
     a test, not a validate.mjs error, so it never blocks a deploy. */
  const bad = [];
  for (const it of items) for (const r of it.ratings || [])
    if (r.critic === "Robert Parker" && !/^\d{4}-\d{2}-\d{2}$/.test(r.checked || ""))
      bad.push(`${it.producer} ${it.name}: Parker ${r.score} has no "checked" date`);
  expect(bad).toEqual([]);
});

test("a release is recorded wherever the score needs one to mean anything", () => {
  /* Parker scores a non-vintage wine per release, and the spread is not small:
     Krug Grande Cuvée runs 92 to 98 across the éditions he has reviewed. So a
     bare number on an NV is a number attached to no bottle. Where the source
     names the release we store it and the card prints it. */
  const withRelease = [];
  for (const it of items) for (const r of it.ratings || []) if (r.release) {
    withRelease.push(r.release);
    expect(typeof r.release).toBe("string");
    expect(r.release.trim()).toBe(r.release);
    expect(r.release.length).toBeGreaterThan(0);
  }
  /* Krug is the case the field exists for; if it loses its édition the field
     has been dropped by an edit and the number is unattached again. */
  const krug = items.find((i) => /Grande Cuv/.test(i.name) && i.producer === "Krug");
  expect(krug.ratings.find((r) => r.critic === "Robert Parker").release).toMatch(/Édition/);
  /* And the card has to actually render it, or storing it is decoration. */
  expect(readFileSync(resolve(ROOT, "js/app.js"), "utf8")).toContain("rating-release");
  expect(withRelease.length).toBeGreaterThan(0);
});

test("the Grimalda on the list is the crna, not the blue-label plava", () => {
  /* Caught by the owner 2026-09-14. Matosevic bottles two reds off the same
     hill: Grimalda crna, the standard Merlot/Teran/Cabernet aged 15 months in
     oak, and Grimalda plava, a 50/50 Merlot/Teran special edition made only in
     climatically unusual years (2012, 2013, then 2021). We had recorded the
     plava's blend and the plava's forest-fruit aromas against the bottle the
     venue actually pours, and the bare name "Grimalda 2021" is what let the two
     be confused — the white on the same list already said "bijela". Where a
     producer bottles one estate name more than once, the name has to say which
     one it is. */
  const g = items.filter((i) => /^Grimalda/.test(i.name) && /Mato/.test(i.producer));
  expect(g.map((i) => i.name).sort()).toEqual(["Grimalda bijela 2022", "Grimalda crna 2021"]);
  const crna = g.find((i) => /crna/.test(i.name));
  expect(crna.insight.grape).toMatch(/^Merlot 60%, Teran 30%/);
});

/* ---------- the bazna cijena (NN 132/2026) ----------
   Beside every price, the base price of that listing: for food and drink the
   price charged on 2.5.2025., or on the first day an item was offered
   (Pravilnik 1583 čl. 3). Filho decides the figures (owner, 2026-11-17);
   scripts/bazna-cijena.mjs writes them with their day, scripts/lib/bazna.mjs
   says which warrant holds the list. Added 2026-11-17 with the change, not
   run (standing rule) — assertions about data and pure functions, not
   rendered geometry. */

const rawList = JSON.parse(readFileSync(resolve(ROOT, "lists/theatrium.json"), "utf8"));
const listings = [];
for (const sec of rawList.sections)
  for (const cat of sec.categories)
    for (const g of cat.groups)
      for (const it of g.items) listings.push({ sec: sec.id, cat: cat.id, ...it });

test("every listing's base price agrees with the warrant in force", async () => {
  const { loadWarrant, checkListing } = await import("../scripts/lib/bazna.mjs");
  const w = loadWarrant(ROOT);
  const bad = listings.flatMap((it) => checkListing(w, it.sec, it));
  expect(bad).toEqual([]);
});

test("a base price is a number and its day an ISO date", () => {
  /* Same trap as `vol` before it: a "45 €" would print a currency twice and
     sort as a string; a "2.5.2025." would not parse in seven of eight locales. */
  const wrong = listings.filter((it) =>
    (it.anchor !== undefined && typeof it.anchor !== "number") ||
    (it.anchorDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(it.anchorDate)));
  expect(wrong.map((i) => i.ref)).toEqual([]);
});

test("the base price is rendered with its own day, and named in all eight languages", () => {
  /* The row carries the date *and* the figure, stacked under the price —
     Filho's call on 2026-09-21. Since the bazna cijena each row has its own
     day (`anchorDate`): 2.5.2025., or the day an item was first offered. */
  const app = readFileSync(resolve(ROOT, "js/app.js"), "utf8");
  expect(app).toContain("item-anchor");
  expect(app).toContain("const anchorText");
  expect(app).toContain("const anchorDay");
  expect(app).toContain("item.anchorDate");
  expect(app).toContain("detail-anchor");
  expect(app).toContain("anchorNote");
  const css = readFileSync(resolve(ROOT, "css/style.css"), "utf8");
  expect(css).toContain(".item-anchor");
  expect(css).toContain(".detail-anchor");

  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(readFileSync(resolve(ROOT, "js/i18n.js"), "utf8") + "\nthis.I18N = I18N; this.LANGS = LANGS;", ctx);
  for (const { code } of ctx.LANGS) {
    const ui = ctx.I18N[code].ui;
    for (const k of ["anchorDate", "anchorLabel", "anchorNote"])
      expect(`${code}.${k}: ${ui[k] || ""}`).toMatch(/: .+/);
    /* the note names the day the law names; a translation that moved it is
       the one error a guest could not catch and an inspector could */
    expect(`${code}: ${ui.anchorNote}`).toMatch(/2026/);
    expect(`${code}: ${ui.anchorLabel}`).not.toMatch(/sidren|reference|riferimento|référence|Referenz|参考|referenč/i);
  }
});

test("every row keeps a chevron cell, so the prices line up", () => {
  /* Found while trying the column layout (2026-09-21): the chevron was
     emitted only on rows that open a card, so the water shelf — which opens
     none — printed its prices a chevron's width right of every wine's. It was
     invisible until the price grew a second line under it. The cell is now
     always there, empty when the row is not clickable, at a fixed width. */
  const app = readFileSync(resolve(ROOT, "js/app.js"), "utf8");
  expect(app).toContain('<span class="item-chevron">${clickable ?');
  const css = readFileSync(resolve(ROOT, "css/style.css"), "utf8");
  expect(css.slice(css.indexOf(".item-chevron {"), css.indexOf(".item-chevron {") + 240)).toContain("width:");
});

const CJENIK_SWITCH = JSON.parse(readFileSync(resolve(ROOT, "scripts/lib/cjenik-publish.json"), "utf8"));

test("the cjenik and the base price on the card go live together", () => {
  /* One obligation, two surfaces: a cjenik with base prices the card does not
     show, or the reverse, is the half-switched state this stops. */
  expect(typeof CJENIK_SWITCH.publish).toBe("boolean");
  for (const f of ["scripts/site-files.sh", "scripts/check-site.mjs"])
    expect(readFileSync(resolve(ROOT, f), "utf8"), f).toContain("cjenik-publish.json");
  const show = /const SHOW_ANCHOR = true;/.test(readFileSync(resolve(ROOT, "js/app.js"), "utf8"));
  expect(show, "SHOW_ANCHOR and cjenik-publish.json disagree").toBe(CJENIK_SWITCH.publish);
});

test("the cjenik file follows Pravilnik 1584: columns, separator, encoding, name", async () => {
  const m = await import("../scripts/make-cjenik.mjs");
  /* čl. 3 st. 2, in this order */
  expect(m.COLUMNS).toEqual(["naziv", "sifra", "marka", "neto_kolicina", "jedinica_mjere",
    "maloprodajna_cijena", "cijena_za_jedinicu_mjere", "barkod", "ean_barkod", "bazna_cijena"]);
  const r = m.rows();
  const csv = m.csv(r);
  expect(csv.charCodeAt(0)).not.toBe(0xfeff);              /* plain UTF-8, čl. 6 st. 6 */
  const lines = csv.trimEnd().split("\r\n");
  expect(lines[0].split(";")).toEqual(m.COLUMNS);           /* ";" between columns, čl. 6 st. 7 */
  expect(lines.length - 1).toBe(r.length);
  /* OIB _ sales point _ goods _ number _ GGGGMMDD_SSMM, in Zagreb time (čl. 6 st. 3) */
  const base = m.fileBase(7, m.stampOf(new Date("2026-11-17T09:05:00Z")));
  expect(base).toBe("30290222993_RESTORAN_TESLINA_7_ZAGREB_P3_ROBA_7_20261117_1005");
  /* only a base price Filho decided, i.e. one that carries its day */
  expect(r.filter((x) => x.bazna_cijena != null && !x.bazna_datum)).toEqual([]);
});

test("the cjenik leaves out what is 86'd tonight", async () => {
  const m = await import("../scripts/make-cjenik.mjs");
  const all = m.rows({ unavailable: { hidden: [] } });
  const first = all[0];
  const name = first.naziv.replace(/ \(čaša\)$/, "").slice(first.marka.length + 1);
  const hid = m.rows({ unavailable: { hidden: [{ producer: first.marka, name }] } });
  expect(hid.length).toBeLessThan(all.length);
  expect(hid.some((x) => x.sifra === first.sifra)).toBe(false);
});

test("a replaced cjenik stays published 15 days, and an unchanged list publishes nothing new", async () => {
  const { nextManifest } = await import("../scripts/make-cjenik.mjs");
  const a = nextManifest(null, "d1", new Date("2026-11-17T10:00:00Z"), 3);
  expect(a.changed).toBe(true);
  expect(nextManifest(a.manifest, "d1", new Date("2026-11-17T11:00:00Z"), 3).changed).toBe(false);
  const c = nextManifest(a.manifest, "d2", new Date("2026-11-18T08:00:00Z"), 3);
  expect(c.manifest.files.map((f) => !!f.replaced)).toEqual([false, true]);
  expect(c.manifest.seq).toBe(2);
  const day14 = nextManifest(c.manifest, "d2", new Date("2026-12-02T07:59:00Z"), 3);
  expect(day14.manifest.files).toHaveLength(2);             /* still owed */
  const day16 = nextManifest(c.manifest, "d2", new Date("2026-12-04T08:01:00Z"), 3);
  expect(day16.manifest.files).toHaveLength(1);             /* retention over */
});

test("Filho's decisions become base prices, and nothing undecided gets one", async () => {
  const { decide, applyToList, listingId } = await import("../scripts/bazna-cijena.mjs");
  const { isoDay } = await import("../scripts/lib/bazna.mjs");
  const list = { sections: [{ id: "glass", categories: [{ id: "c", groups: [{ items: [
    { ref: "a--x", price: 10, anchor: 8 }, { ref: "b--y", price: 12 }, { ref: "c--z", price: 20 }, { ref: "d--w", price: 5 }] }] }] }] };
  const proposal = { prices: [{ id: listingId("glass", "a--x"), price: 7, date: "2025-05-02" }] };
  const res = decide(list, proposal, {
    [listingId("glass", "a--x")]: { s: "ok" },
    [listingId("glass", "b--y")]: { s: "fix", cijena: "9,50", datum: "3.7.2025." },
    [listingId("glass", "c--z")]: { s: "fix", cijena: "18", datum: "" },
  });
  expect(res.problems).toEqual([]);
  expect(res.pending).toEqual([listingId("glass", "d--w")]);
  expect(res.rows.map((r) => [r.ref, r.price, r.date])).toEqual([
    ["a--x", 7, "2025-05-02"], ["b--y", 9.5, "2025-07-03"], ["c--z", 18, "2025-05-02"]]);
  const items = applyToList(list, res.rows).sections[0].categories[0].groups[0].items;
  expect(items[0]).toEqual({ ref: "a--x", price: 10, anchor: 7, anchorDate: "2025-05-02" });
  expect(items[3]).toEqual({ ref: "d--w", price: 5 });      /* undecided: no base price at all */
  expect(decide(list, proposal, { [listingId("glass", "d--w")]: { s: "fix", cijena: "abc" } }).problems).toHaveLength(1);
  expect(isoDay("2.5.2025.")).toBe("2025-05-02");
  expect(isoDay("sutra")).toBe(undefined);
  expect(isoDay("")).toBe(null);
});

test("the till check names an overcharge, an old price, a bottle price on a glass and an old vintage", async () => {
  /* 2026-11-17: 30 prices changed in /admin never reached Remaris. Added with
     scripts/till-check.mjs, not run (standing rule). */
  const { tillProblems } = await import("../scripts/till-check.mjs");
  const list = { sections: [
    { id: "glass", categories: [{ id: "w", groups: [{ items: [{ ref: "g--a", price: 16 }] }] }] },
    { id: "bottle-red", categories: [{ id: "r", groups: [{ items: [
      { ref: "p--over-2020", price: 145 }, { ref: "p--old-2022", price: 90 }, { ref: "p--fine", price: 50 }] }] }] }] };
  const library = { "g--a": { producer: "G", name: "A" }, "p--over-2020": { producer: "P", name: "Over 2020" },
    "p--old-2022": { producer: "P", name: "Old 2022" }, "p--fine": { producer: "P", name: "Fine" } };
  const tillMap = { articles: { "A 0,1": { ref: "g--a", vol: 0.1 }, "OVER 2020": { ref: "p--over-2020", vol: 0.75 },
    "OLD 2019": { ref: "p--old-2022", vol: 0.75 }, "FINE": { ref: "p--fine", vol: 0.75 } } };
  const history = { prices: [
    { name: "A 0,1", price: 120, first: "2026-11-01", last: "2026-11-16" },
    { name: "OVER 2020", price: 155, first: "2026-01-01", last: "2026-11-16" },
    { name: "OLD 2019", price: 63, first: "2026-01-01", last: "2026-11-16" },
    { name: "FINE", price: 50, first: "2026-01-01", last: "2026-11-16" },
    { name: "FINE", price: 40, first: "2025-01-01", last: "2025-12-31" }] };
  const got = tillProblems({ history, tillMap, list, library, since: "2026-11-14" }).map((p) => `${p.kind}:${p.art}`);
  expect(got).toEqual(["PREPLATA:OVER 2020", "VELIČINA:A 0,1", "STARA CIJENA:OLD 2019", "BERBA:OLD 2019"]);
});

test("the staff page tells a visitor nothing about how access works", () => {
  /* Owner, 2026-11-17: "from security perspective I don't want such messages
     public". The gate and key screens used to explain that the PIN guards
     nothing, that a GitHub fine-grained token with Contents write on
     jsiljeg/list opens the board, and what a sommelier key looks like. Added
     with the change, not run (standing rule). */
  const html = readFileSync(resolve(ROOT, "admin.html"), "utf8");
  const visible = (id) => {
    const s = html.indexOf(`id="${id}"`), e = html.indexOf("</section>", s);
    return html.slice(s, e).replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ");
  };
  const placeholders = (html.match(/placeholder="[^"]*"/g) || []).join(" ");
  for (const text of [visible("gate"), visible("setup"), placeholders])
    expect(text).not.toMatch(/github|pat_|somm_|jsiljeg|Contents|token|fine-grained|sprječava/i);
  const js = readFileSync(resolve(ROOT, "js/admin.js"), "utf8");
  const shown = (js.match(/textContent = [^;]+;|new Error\([^)]*\)/g) || []).join(" ");
  expect(shown).not.toMatch(/fine-grained|Contents: Read|jsiljeg\/list/);
});

// Guards the 2026-11-30 deploy that stopped on one 503 from GitHub Pages while
// carrying the cjenik archive over: fetchLive must retry a 5xx and network
// errors, and must not retry a 4xx (a 404 manifest starts a new archive).
test("cjenik: the live archive fetch retries a 5xx, not a 4xx", () => {
  const src = readFileSync(new URL("../scripts/make-cjenik.mjs", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function fetchLive"), src.indexOf("async function site"));
  expect(fn).toMatch(/r\.status < 500/);
  expect(fn).toMatch(/catch \(e\)/);
  expect(fn).toMatch(/tries/);
});

// 2026-12-29: Espresso and Macchiato went into the cjenik with no neto_kolicina.
// Every row the cjenik publishes now carries a quantity.
test("cjenik: every row has a quantity, the coffee included", async () => {
  const m = await import("../scripts/make-cjenik.mjs");
  const rows = m.rows();
  expect(rows.filter((r) => r.neto_kolicina == null).map((r) => r.naziv)).toEqual([]);
  expect(rows.find((r) => r.naziv === "Espresso")?.neto_kolicina).toBe(0.03);
});
