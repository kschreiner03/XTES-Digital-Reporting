#!/usr/bin/env node
// Builds a local photo review page for checking the flagging engine by hand.
//
//   npm run flags:review -- <file-or-folder> [...more] [--out <folder>] [--unflagged 45]
//
// For every DFR / SaskPower DFR / photo log (project files and PDFs) it takes each
// photo's own description, runs the classifier, and writes ONE self-contained page:
// photo + description + what the app decided + Correct / Wrong buttons. Answers are
// kept in the browser and exported to a file. Everything stays on this computer.
// Output (default ./flags-compare-report/review.html) is git-ignored.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const outDir = path.resolve(opt('--out', 'flags-compare-report'));
const unflaggedSample = +opt('--unflagged', '45');
const inputs = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!inputs.length) { console.error('usage: npm run flags:review -- <file-or-folder> [...] [--out <folder>] [--unflagged 45]'); process.exit(1); }

const bundle = path.join(os.tmpdir(), `flags-review-${process.pid}.mjs`);
await build({ entryPoints: [path.join(here, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'error' });
const m = await import(pathToFileURL(bundle).href);
const require = createRequire(import.meta.url);
const pdfjs = await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const files = [];
const walk = p => {
    const st = statSync(p);
    if (st.isDirectory()) readdirSync(p).forEach(f => walk(path.join(p, f)));
    else if (/\.(dfr|spdfr|plog|clog|json|pdf)$/i.test(p)) files.push(p);
};
inputs.forEach(p => existsSync(p) ? walk(p) : console.warn('not found:', p));

const THUMB = 520;
const toThumb = async (img) => {
    const scale = Math.min(1, THUMB / Math.max(img.width, img.height));
    const c = createCanvas(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale)));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return 'data:image/jpeg;base64,' + (await c.encode('jpeg', 72)).toString('base64');
};

const labelsFor = (description, location) => {
    const l = m.labelUnit([{ field: 'description', text: description || '' }, { field: 'location', text: location || '', subjectsOnly: true }]);
    const uniq = a => [...new Set(a)];
    return {
        alerts: l.alerts.map(a => ({ category: a.category, status: a.status, why: m.explain(a) })),
        review: l.review.map(a => ({ category: a.category, why: m.explain(a) })),
        shows: uniq(l.subjects.map(s => s.subject + (s.relation !== 'documented' ? ` (${s.relation})` : '') + (s.nestStatus && s.nestStatus !== 'unknown' ? ` · ${s.nestStatus}` : ''))),
        nearby: uniq(l.nearby.map(s => `${s.subject} (${s.relation})`)),
        notFlagged: l.notFlagged.filter(x => x.kind === 'finding').map(x => m.explain(x)),
        tags: l.topics.filter(t => ['wetland', 'watercourse', 'fish', 'controls', 'dewatering', 'blasting', 'slashing'].includes(t)),
    };
};

// 1. collect photos (description + where to get the image)
const photos = [];
for (const f of files) {
    const name = path.basename(f);
    try {
        if (/\.pdf$/i.test(f)) {
            const data = new Uint8Array(readFileSync(f));
            const doc = await pdfjs.getDocument({ data: data.slice(), isEvalSupported: false, verbosity: 0 }).promise;
            const r = m.parseReportLayout(await m.extractPageLayouts(doc, pdfjs.OPS));
            r.photos.forEach((p, i) => photos.push({ file: name, path: f, photo: p.photoNumber || String(i + 1), description: p.description, location: p.location, pdf: { page: p.page, rect: p.rect } }));
            doc.destroy();
        } else {
            const rep = m.buildSourceReport(JSON.parse(readFileSync(f, 'utf8')), name, 0);
            rep?.photos.forEach((p, i) => photos.push({ file: name, path: f, photo: p.photoNumber || String(i + 1), description: p.description, location: p.location, dataUrl: p.imageUrl }));
        }
    } catch (e) { console.warn('could not read', name, '-', e.message); }
}

// 2. choose what to review: every photo the app flagged or tagged, plus an even sample of the rest
const seen = new Set();
const unique = photos.filter(p => { const k = (p.description || '').trim().toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; });
unique.forEach(p => { p.labels = labelsFor(p.description, p.location); });
const interesting = p => p.labels.alerts.length || p.labels.review.length || p.labels.shows.some(s => /wetland|watercourse|nest/.test(s)) || p.labels.nearby.length;
const flagged = unique.filter(interesting);
const rest = unique.filter(p => !interesting(p));
const step = Math.max(1, Math.floor(rest.length / Math.max(1, unflaggedSample)));
const chosen = [...flagged, ...rest.filter((_, i) => i % step === 0).slice(0, unflaggedSample)];
console.log(`${photos.length} photos, ${unique.length} unique descriptions → reviewing ${chosen.length} (${flagged.length} flagged/tagged + ${chosen.length - flagged.length} sample of unflagged)`);

// 3. images
const docs = new Map();
const pageCache = new Map();
for (const [i, p] of chosen.entries()) {
    try {
        if (p.dataUrl) {
            const b64 = p.dataUrl.slice(p.dataUrl.indexOf(',') + 1);
            p.thumb = await toThumb(await loadImage(Buffer.from(b64, 'base64')));
        } else if (p.pdf) {
            if (!docs.has(p.path)) docs.set(p.path, await pdfjs.getDocument({ data: new Uint8Array(readFileSync(p.path)), isEvalSupported: false, verbosity: 0 }).promise);
            const key = p.path + '#' + p.pdf.page;
            let rendered = pageCache.get(key);
            if (!rendered) {
                const page = await docs.get(p.path).getPage(p.pdf.page + 1);
                const scale = 2;
                const vp = page.getViewport({ scale });
                const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
                await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, canvas }).promise;
                rendered = { canvas, scale };
                pageCache.clear(); pageCache.set(key, rendered);
            }
            const { canvas, scale } = rendered, r = p.pdf.rect;
            const crop = createCanvas(Math.max(1, Math.round(r.w * scale)), Math.max(1, Math.round(r.h * scale)));
            crop.getContext('2d').drawImage(canvas, r.x * scale, r.y * scale, r.w * scale, r.h * scale, 0, 0, crop.width, crop.height);
            p.thumb = await toThumb(crop);
        }
    } catch (e) { console.warn('no image for', p.file, p.photo, '-', e.message, p.pdf ? `(page ${p.pdf.page + 1} of ${docs.get(p.path)?.numPages})` : ''); }
    if ((i + 1) % 20 === 0) console.log(`  images ${i + 1}/${chosen.length}`);
}
for (const d of docs.values()) d.destroy();

// 4. page
const items = chosen.map((p, i) => ({ id: i + 1, file: p.file, photo: p.photo, description: p.description, location: p.location, thumb: p.thumb ?? null, ...p.labels }));
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Flag review</title>
<style>
:root{--teal:#007D8C}*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f7f8;color:#1f2937}
header{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e5e7eb;padding:12px 24px;display:flex;flex-wrap:wrap;gap:12px;align-items:center}
h1{font-size:17px;margin:0 16px 0 0}.bar{flex:1;min-width:160px;height:8px;background:#e5e7eb;border-radius:99px;overflow:hidden}.bar i{display:block;height:100%;background:var(--teal)}
button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid #d1d5db;background:#fff;padding:6px 12px}button.on{background:#1f2937;color:#fff;border-color:#1f2937}
.primary{background:var(--teal);border-color:var(--teal);color:#fff;font-weight:600}
main{max-width:1100px;margin:0 auto;padding:20px 24px 80px}.intro{color:#4b5563;margin:0 0 18px}
.card{display:grid;grid-template-columns:300px 1fr;gap:18px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:14px;margin-bottom:14px}
.card.ok{border-color:#16a34a;box-shadow:inset 4px 0 0 #16a34a}.card.bad{border-color:#dc2626;box-shadow:inset 4px 0 0 #dc2626}
.card img{width:300px;border-radius:8px;background:#e5e7eb;display:block;cursor:zoom-in}.noimg{width:300px;height:200px;border-radius:8px;background:#e5e7eb;display:flex;align-items:center;justify-content:center;color:#6b7280}
.meta{font-size:12px;color:#6b7280}.desc{font-size:15px;margin:4px 0 10px;white-space:pre-line}
.dec{background:#f9fafb;border-radius:8px;padding:8px 10px;margin-bottom:10px}.dec b{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280}
.tag{display:inline-block;border-radius:6px;padding:1px 7px;margin:2px 4px 2px 0;font-size:12px;font-weight:600}
.alert{background:#fee2e2;color:#991b1b}.corr{background:#ffedd5;color:#9a3412}.rev{background:#fef3c7;color:#92400e;outline:1px dashed #f59e0b}.shows{background:#e5e7eb;color:#374151;font-weight:500}.none{color:#6b7280;font-style:italic}
.why{font-size:12px;color:#6b7280;margin:2px 0 0}details summary{cursor:pointer;font-size:12px;color:#6b7280}
.answer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.answer textarea{flex:1;min-width:240px;min-height:36px;border:1px solid #d1d5db;border-radius:8px;padding:6px 8px;font:inherit}
.yes.on{background:#16a34a;border-color:#16a34a}.no.on{background:#dc2626;border-color:#dc2626}
dialog{border:none;border-radius:10px;padding:0;max-width:92vw}dialog img{max-width:92vw;max-height:88vh;display:block}
</style></head><body>
<header><h1>Flag review</h1><span id="count"></span><div class="bar"><i id="prog"></i></div>
<span>Show:</span><button data-f="all" class="on">All</button><button data-f="todo">Not answered</button><button data-f="flagged">Flagged by app</button><button data-f="unflagged">Not flagged</button><button data-f="bad">Marked wrong</button>
<button class="primary" id="export">Export answers</button></header>
<main><p class="intro">For each photo: is the app's decision right <b>for this description</b>? The app reads only the text, not the image — the photo is here to help you judge.
Click <b>Correct</b> or <b>Wrong</b>, and for wrong ones write what it should be. Answers are saved in this browser as you go; click <b>Export answers</b> when done and send the file.</p><div id="list"></div></main>
<dialog id="zoom"><img id="zoomImg" alt=""></dialog>
<script>
const ITEMS=${JSON.stringify(items)};
const KEY='flag-review-'+${JSON.stringify(new Date().toISOString().slice(0, 10))}+'-'+ITEMS.length;
let ans=JSON.parse(localStorage.getItem(KEY)||'{}');let filter='all';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const label={wildlife:'Wildlife / Nests',sar:'Species at Risk',spill:'Spill / Leak',equipment:'Equipment Issue',safety:'Safety / Incident',erosion:'Erosion / Sediment',water:'Water / Wetland Issue',heritage:'Heritage / Cultural',compliance:'Compliance Issue',stoppage:'Work Stoppage / Delay'};
const flagged=it=>it.alerts.length||it.review.length;
function decision(it){
  let h='';
  if(it.alerts.length)h+=it.alerts.map(a=>'<span class="tag '+(a.status==='corrective'?'corr':'alert')+'">'+esc(label[a.category]||a.category)+(a.status==='corrective'?' · corrective action':'')+'</span><p class="why">'+esc(a.why)+'</p>').join('');
  if(it.review.length)h+=it.review.map(a=>'<span class="tag rev">Needs review · '+esc(label[a.category]||a.category)+'</span><p class="why">'+esc(a.why)+'</p>').join('');
  if(!h)h='<span class="none">No event flagged</span>';
  const TL={wetland:'Wetland',watercourse:'Watercourse / Waterbody',fish:'Fish / Fish Salvage',controls:'Erosion & Sediment Controls',dewatering:'Dewatering / Pumping',blasting:'Blasting',slashing:'Slashing / Hand Clearing'};
  if(it.tags&&it.tags.length)h+='<div style="margin-top:6px"><b>Tagged</b> '+it.tags.map(t=>'<span class="tag shows">'+esc(TL[t]||t)+'</span>').join('')+'</div>';
  if(it.shows.length)h+='<div style="margin-top:6px"><b>Photo shows</b> '+it.shows.map(s=>'<span class="tag shows">'+esc(s)+'</span>').join('')+'</div>';
  if(it.nearby.length)h+='<div><b>Nearby only (not tagged)</b> '+it.nearby.map(s=>'<span class="tag shows">'+esc(s)+'</span>').join('')+'</div>';
  if(it.notFlagged.length)h+='<details><summary>Recognised but not flagged ('+it.notFlagged.length+')</summary>'+it.notFlagged.map(w=>'<p class="why">'+esc(w)+'</p>').join('')+'</details>';
  return h;
}
function render(){
  const list=document.getElementById('list');
  const show=ITEMS.filter(it=>filter==='all'||(filter==='todo'&&!ans[it.id]?.v)||(filter==='flagged'&&flagged(it))||(filter==='unflagged'&&!flagged(it))||(filter==='bad'&&ans[it.id]?.v==='wrong'));
  list.innerHTML=show.map(it=>{const a=ans[it.id]||{};return '<div class="card '+(a.v==='correct'?'ok':a.v==='wrong'?'bad':'')+'" id="c'+it.id+'">'+
   (it.thumb?'<img src="'+it.thumb+'" alt="photo" data-zoom="'+it.id+'">':'<div class="noimg">No image</div>')+
   '<div><div class="meta">#'+it.id+' · '+esc(it.file)+' · Photo '+esc(it.photo)+(it.location?' · '+esc(it.location):'')+'</div>'+
   '<p class="desc">'+esc(it.description)+'</p><div class="dec"><b>App decided</b><br>'+decision(it)+'</div>'+
   '<div class="answer"><button class="yes '+(a.v==='correct'?'on':'')+'" data-id="'+it.id+'" data-v="correct">✓ Correct</button><button class="no '+(a.v==='wrong'?'on':'')+'" data-id="'+it.id+'" data-v="wrong">✗ Wrong</button>'+
   '<textarea data-note="'+it.id+'" placeholder="If wrong: what should it be? (e.g. not a leak — just an inspection)">'+esc(a.note||'')+'</textarea></div></div></div>';}).join('')||'<p class="none">Nothing to show.</p>';
  const done=ITEMS.filter(it=>ans[it.id]?.v).length;
  document.getElementById('count').textContent=done+' of '+ITEMS.length+' answered · '+ITEMS.filter(it=>ans[it.id]?.v==='wrong').length+' wrong';
  document.getElementById('prog').style.width=(100*done/ITEMS.length)+'%';
}
const save=()=>localStorage.setItem(KEY,JSON.stringify(ans));
document.addEventListener('click',e=>{
  const b=e.target.closest('button[data-v]');if(b){const id=b.dataset.id;ans[id]={...(ans[id]||{}),v:ans[id]?.v===b.dataset.v?undefined:b.dataset.v};save();const y=window.scrollY;render();window.scrollTo(0,y);return;}
  const f=e.target.closest('button[data-f]');if(f){filter=f.dataset.f;document.querySelectorAll('button[data-f]').forEach(x=>x.classList.toggle('on',x===f));render();return;}
  const z=e.target.closest('img[data-zoom]');if(z){document.getElementById('zoomImg').src=z.src;document.getElementById('zoom').showModal();return;}
  if(e.target.id==='zoom')e.target.close();
});
document.addEventListener('input',e=>{const id=e.target.dataset.note;if(id){ans[id]={...(ans[id]||{}),note:e.target.value};save();}});
document.getElementById('export').onclick=()=>{
  const rows=ITEMS.map(it=>({id:it.id,file:it.file,photo:it.photo,description:it.description,app_alerts:it.alerts.map(a=>a.category+':'+a.status).join(' '),app_review:it.review.map(a=>a.category).join(' '),app_shows:it.shows.join('; '),app_tags:(it.tags||[]).join(' '),answer:ans[it.id]?.v||'',note:ans[it.id]?.note||''}));
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({exported:new Date().toISOString(),rows},null,1)],{type:'application/json'}));a.download='flag-review-answers.json';a.click();
};
render();
</script></body></html>`;
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'review.html');
writeFileSync(outFile, html);
console.log(`Review page: ${outFile} (${Math.round(html.length / 1024)} KB, ${items.filter(i => i.thumb).length}/${items.length} with photos)`);
