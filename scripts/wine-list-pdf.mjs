#!/usr/bin/env node
/* The wine list as a printable PDF — wine, winery, vintage, price — for the
   office (Filho, 2026-12-14). By the glass first, then by the bottle, in the
   list's own order and headings, Croatian.

     node scripts/wine-list-pdf.mjs          # what guests see tonight (86'd left out)
     node scripts/wine-list-pdf.mjs --all    # every listing, 86'd ones marked
     node scripts/wine-list-pdf.mjs --hidden # only the 86'd ones

   Writes exports/karta-<date>[-sve|-sakrivena].html and .pdf (gitignored; the prices are
   public anyway, but a dated printout is not a source file). The PDF is
   printed by the local Chrome; CHROME=<path> overrides where it lives. */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { ROOT, joinList } from "./lib/list.mjs";

const ALL = process.argv.includes("--all");
/* --hidden: only what is 86'd right now, glass and bottle (Filho, 2026-12-14) */
const HID = process.argv.includes("--hidden");
const { list } = joinList();
const hidden = JSON.parse(fs.readFileSync(path.join(ROOT, "data/unavailable.json"), "utf8")).hidden || [];

const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "js/i18n.js"), "utf8") + "\nthis.I = I18N;", ctx);
const hr = ctx.I.hr;

const isGlass = (sec) => sec.id === "glass";
const isHidden = (w, sec) => hidden.some((h) => h.producer === w.producer && h.name === w.name &&
  (!h.where || (h.where === "glass") === isGlass(sec)));

/* "Chardonnay 2024" -> ["Chardonnay", "2024"]; no year -> a dash */
function split(name) {
  const m = [...name.matchAll(/(?:^|\s)((?:19|20)\d{2})(?=\s|$|\))/g)].pop();
  if (!m) return [name, "—"];   /* no year on the list: NV for most bubbles, unknown for a few, so no claim */
  const rest = (name.slice(0, m.index) + name.slice(m.index + m[0].length)).replace(/\s{2,}/g, " ").replace(/\s+([,)])/g, "$1").trim();
  return [rest || name, m[1]];
}
const eur = (n) => n.toLocaleString("hr-HR", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) + " €";
const vol = (v) => v.toLocaleString("hr-HR") + " l";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

let rows = 0, left = 0;
const body = [];
for (const sec of list.sections) {
  if (!(isGlass(sec) || sec.id.startsWith("bottle-"))) continue;
  const secTitle = isGlass(sec) ? "Vina na čašu" : (hr.sections[sec.id] || sec.id);
  const parts = [];
  for (const cat of sec.categories) {
    const trs = [];
    for (const g of cat.groups) {
      const items = g.items.filter((w) => { const h = isHidden(w, sec); if (HID) return h; if (h && !ALL) left++; return ALL || !h; });
      if (!items.length) continue;
      if (g.country) trs.push(`<tr class="ctry"><td colspan="4">${esc(hr.countries[g.country] || g.country)}</td></tr>`);
      for (const w of items) {
        const [nm, yr] = split(w.name);
        const size = w.vol && w.vol !== 0.75 ? ` <span class="vol">${vol(w.vol)}</span>` : "";
        const off = ALL && isHidden(w, sec) ? ` <span class="off">(trenutno nema)</span>` : "";
        trs.push(`<tr><td>${esc(nm)}${size}${off}</td><td>${esc(w.producer)}</td><td class="yr">${yr}</td><td class="pr">${eur(w.price)}</td></tr>`);
        rows++;
      }
    }
    if (trs.length) parts.push(`<h3>${esc((hr.categories && hr.categories[cat.id]) || cat.id)}</h3>
<table><thead><tr><th>Vino</th><th>Vinarija</th><th class="yr">Berba</th><th class="pr">Cijena</th></tr></thead><tbody>${trs.join("")}</tbody></table>`);
  }
  if (parts.length) body.push(`<section><h2>${esc(secTitle)}</h2>${parts.join("")}</section>`);
}

const today = new Date().toISOString().slice(0, 10);
const [y, mo, d] = today.split("-");
const html = `<!DOCTYPE html><html lang="hr"><head><meta charset="utf-8"><title>Theatrium — vinska karta ${d}.${mo}.${y}.</title>
<style>
@page { size: A4; margin: 14mm 12mm 16mm; }
body { font: 9.5pt/1.3 "Helvetica Neue", Arial, sans-serif; color: #1a1814; }
h1 { font: 600 18pt Georgia, serif; margin: 0 0 2mm; }
.sub { color: #666; margin: 0 0 6mm; }
h2 { font: 600 14pt Georgia, serif; margin: 7mm 0 2mm; border-bottom: 1.5pt solid #b08d4a; padding-bottom: 1mm; break-after: avoid; }
section + section { break-before: page; }
h3 { font-size: 10.5pt; margin: 4mm 0 1mm; text-transform: uppercase; letter-spacing: .04em; color: #7a5d22; break-after: avoid; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
th { text-align: left; font-weight: 600; font-size: 8pt; color: #666; border-bottom: .5pt solid #999; padding: 1mm 1.5mm; }
td { padding: .9mm 1.5mm; border-bottom: .3pt solid #e2ddd2; vertical-align: top; }
tr { break-inside: avoid; }
td:nth-child(1) { width: 44%; } td:nth-child(2) { width: 34%; }
.yr { width: 9%; text-align: center; white-space: nowrap; } .pr { width: 13%; text-align: right; white-space: nowrap; }
tr.ctry td { font-weight: 600; background: #f3efe6; padding-top: 1.3mm; }
.vol, .off { color: #777; font-size: 8pt; }
</style></head><body>
<h1>Theatrium by Filho — ${HID ? "vina kojih trenutno nema" : "vinska karta"}</h1>
<p class="sub">Stanje ${d}.${mo}.${y}. · ${rows} stavki${HID ? " · sakrivena s karte (čaša i boca)" : ALL ? " · uključena i vina kojih trenutno nema" : left ? ` · bez ${left} vina kojih trenutno nema` : ""} · boce 0,75 l osim ako piše drukčije · „—” = berba nije navedena na karti</p>
${body.join("\n")}
</body></html>`;

const out = path.join(ROOT, "exports");
fs.mkdirSync(out, { recursive: true });
const base = path.join(out, `karta-${today}${HID ? "-sakrivena" : ALL ? "-sve" : ""}`);
fs.writeFileSync(base + ".html", html);
const chrome = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
execFileSync(chrome, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer",
  `--print-to-pdf=${base}.pdf`, "file://" + base + ".html"], { stdio: "ignore" });
console.log(`${base}.pdf — ${rows} rows${left ? `, ${left} 86'd left out` : ""}`);
