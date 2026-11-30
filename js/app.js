import { parseFile, guessChapters, guessStart, FRONT_MATTER } from './parse.js';
import * as store from './store.js';
import { SAMPLE } from './sample.js';

// ---------- tuning ----------
const MIN_WPM = 100;
const MAX_WPM = 1200;
const DEFAULT_WPM = 350;
const HOLD_MS = 170;        // press this long without moving = start reading
const MOVE_TOL = 12;        // px of movement before the hold that turns it into a scroll
const WPM_PER_PX = 2;       // thumb travel -> speed (100 px up = +200 wpm)
const RAMP_MS = 1400;       // the "arc": ease from RAMP_FLOOR x speed up to full speed
const RAMP_FLOOR = 0.55;
const TRAIL_CHARS = 30;     // context line length per side
const RECALL_MIN_WORDS = 250;      // only ask for a recall after a real stretch of reading
const REST_AFTER_MS = 10 * 60e3;   // continuous RSVP reduces blinking; nudge a break

const $ = (s) => document.querySelector(s);
const el = {
  library: $('#library'), reader: $('#reader'), file: $('#file'), dropzone: $('#dropzone'),
  libStatus: $('#lib-status'), books: $('#books'), cont: $('#continue'), stats: $('#stats'),
  back: $('#back'), title: $('#title'), chapter: $('#chapter'),
  slower: $('#slower'), faster: $('#faster'), wpmLabel: $('#wpm-label'),
  context: $('#context'), ctxText: $('#ctx-text'),
  stage: $('#stage'), word: $('#word'), hud: $('#hud'), hudWpm: $('#hud-wpm'), hudZone: $('#hud-zone'), trail: $('#trail'),
  chapProg: $('#chap-progress > div'),
  rail: $('#rail'), railFill: $('#rail-fill'),
  seek: $('#seek'), ticks: $('#ticks'), posLabel: $('#pos-label'), leftLabel: $('#left-label'),
  progressFill: $('#progress-fill'), toast: $('#toast'),
  tocBtn: $('#toc-btn'), toc: $('#toc'), tocList: $('#toc-list'), tocClose: $('#toc-close'),
  settingsBtn: $('#settings-btn'), settings: $('#settings'), settingsClose: $('#settings-close'),
  recall: $('#recall'), recallText: $('#recall-text'), recallEyebrow: $('#recall-eyebrow'),
  coach: $('#coach'),
};
const [preEl, pivEl, postEl] = el.word.children;
const [trailBefore, trailNow, trailAfter] = el.trail.children;

// ---------- settings & stats (per device) ----------
const ls = {
  get(k, d) { try { const v = localStorage.getItem('qr:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('qr:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const settings = Object.assign(
  { theme: 'light', font: 'serif', size: 19, trail: true, ramp: true, recall: true, rest: true },
  ls.get('settings', {}),
);
const THEME_BG = { light: '#fbfaf7', sepia: '#f5eddb', dark: '#121316' };

function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.dataset.font = settings.font;
  root.style.setProperty('--book-size', settings.size + 'px');
  document.querySelector('meta[name="theme-color"]').content = THEME_BG[settings.theme];
  document.body.classList.toggle('no-trail', !settings.trail);
  for (const b of document.querySelectorAll('#seg-theme button')) b.classList.toggle('on', b.dataset.v === settings.theme);
  for (const b of document.querySelectorAll('#seg-font button')) b.classList.toggle('on', b.dataset.v === settings.font);
  $('#size').value = settings.size;
  $('#opt-trail').checked = settings.trail;
  $('#opt-ramp').checked = settings.ramp;
  $('#opt-recall').checked = settings.recall;
  $('#opt-rest').checked = settings.rest;
  const icon = settings.theme === 'dark' ? '#i-moon' : '#i-sun';
  document.querySelectorAll('.theme-cycle use').forEach((u) => u.setAttribute('href', icon));
}
function setSetting(k, v) {
  settings[k] = v;
  ls.set('settings', settings);
  applySettings();
  if (k === 'size' || k === 'font') requestAnimationFrame(() => scrollToCurrent());
}
document.querySelectorAll('#seg-theme button').forEach((b) => { b.onclick = () => setSetting('theme', b.dataset.v); });
document.querySelectorAll('#seg-font button').forEach((b) => { b.onclick = () => setSetting('font', b.dataset.v); });
$('#size').oninput = (e) => setSetting('size', +e.target.value);
$('#size-down').onclick = () => setSetting('size', Math.max(15, settings.size - 1));
$('#size-up').onclick = () => setSetting('size', Math.min(26, settings.size + 1));
for (const k of ['trail', 'ramp', 'recall', 'rest']) $('#opt-' + k).onchange = (e) => setSetting(k, e.target.checked);
document.querySelectorAll('.theme-cycle').forEach((b) => {
  b.onclick = () => setSetting('theme', { light: 'sepia', sepia: 'dark', dark: 'light' }[settings.theme]);
});
applySettings();

const today = () => new Date().toLocaleDateString('en-CA');
function logReading(words, secs) {
  const s = ls.get('stats', {});
  const d = (s[today()] ||= { w: 0, s: 0 });
  d.w += words; d.s += secs;
  ls.set('stats', s);
}

// ---------- state ----------
let book = null;          // { id, title, paragraphs, chapters, startPara, html?, css? }
let meta = null;          // { id, pos, wpm, updated, notes[] }
let words = [];           // flat word list
let wordPara = null;      // paragraph index of each word
let paraStart = [];       // first word index of each paragraph
let paraEls = [];         // element per paragraph
let chapters = [];        // [{ title, para, depth }] sorted by para
let cur = 0;              // the word you are on (shown now / resumes here)
let wpm = DEFAULT_WPM;
let reading = false;
let timer = 0, nextAt = 0, rampStart = 0;
let run = null;           // { t0, i0 }
let markedK = -1;         // paragraph currently expanded into word spans
let chapterRead = 0;      // words read by RSVP in the current chapter (for the recall check)
let readMsSinceRest = 0;
let pendingRecall = null; // chapter object just finished

// ---------- toast ----------
let toastTimer = 0;
function toast(msg, ms = 3200) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), ms);
}

// ---------- library ----------
const hueOf = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function coverHtml(b) {
  return `<div class="cover" style="--h:${hueOf(b.title)}"><div class="ct">${esc(b.title)}</div>` +
    `<div class="ca">${esc(b.author || '')}</div><span class="cm"></span></div>`;
}
const pctOf = (b, m) => (m ? Math.round((m.pos / Math.max(1, b.wordCount - 1)) * 100) : 0);

async function refreshLibrary() {
  const [books, metas] = await Promise.all([store.allBooks(), store.allMeta()]);
  const metaById = Object.fromEntries(metas.map((m) => [m.id, m]));
  const when = (b) => metaById[b.id]?.updated || b.added;
  books.sort((a, b) => when(b) - when(a));

  // Continue card: most recently read book that isn't finished.
  const recent = books.find((b) => metaById[b.id] && pctOf(b, metaById[b.id]) < 100);
  if (recent) {
    const m = metaById[recent.id];
    const pct = pctOf(recent, m);
    const left = fmtMins(((recent.wordCount - m.pos) / ((m.wpm || DEFAULT_WPM) * 0.8)));
    el.cont.innerHTML = `${coverHtml(recent)}<div><div class="eyebrow">Continue reading</div>
      <h3></h3><div class="where">${pct}% · ${left} left at ${m.wpm || DEFAULT_WPM} wpm</div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="row"><button class="btn primary" type="button">Continue</button></div></div>`;
    el.cont.querySelector('h3').textContent = recent.title;
    el.cont.querySelector('.btn').onclick = () => openBook(recent.id);
    el.cont.querySelector('.cover').onclick = () => openBook(recent.id);
    el.cont.hidden = false;
  } else el.cont.hidden = true;

  // Stats
  const s = ls.get('stats', {});
  const days = Object.entries(s).sort(([a], [b]) => (a < b ? 1 : -1));
  const week = days.filter(([d]) => (Date.now() - new Date(d)) / 864e5 < 7);
  const wk = week.reduce((a, [, v]) => ({ w: a.w + v.w, s: a.s + v.s }), { w: 0, s: 0 });
  if (wk.w > 0) {
    const t = s[today()] || { w: 0, s: 0 };
    el.stats.innerHTML =
      `<div class="stat"><b>${t.w.toLocaleString()}</b><span>words today</span></div>` +
      `<div class="stat"><b>${wk.w.toLocaleString()}</b><span>this week</span></div>` +
      `<div class="stat"><b>${Math.round(wk.w / Math.max(1 / 60, wk.s / 60))}</b><span>avg wpm, actual</span></div>`;
    el.stats.hidden = false;
  } else el.stats.hidden = true;

  // Shelf
  el.books.innerHTML = '';
  if (!books.length) {
    el.books.innerHTML = `<li class="empty"><div class="empty-state"><h3>Your shelf is empty</h3>
      <p>Add an EPUB or a PDF with real text. Free classics: Standard Ebooks or Project Gutenberg.</p>
      <div class="row"><label class="btn primary" for="file">Add a book</label>
      <button class="btn" type="button" id="try-sample">Try a sample</button></div></div></li>`;
    $('#try-sample').onclick = openSample;
    return;
  }
  for (const b of books) {
    const m = metaById[b.id];
    const pct = pctOf(b, m);
    const li = document.createElement('li');
    li.className = 'book';
    li.innerHTML = `<button class="open" type="button">${coverHtml(b)}<div class="meta"><div class="t"></div>
      <div class="sub">${m ? (pct >= 100 ? 'Finished' : pct + '%') : 'New'} · ${fmtMins(b.wordCount / DEFAULT_WPM)}</div>
      <div class="bar"><i style="width:${pct}%"></i></div></div></button>
      <button class="more" type="button" aria-label="More"><svg><use href="#i-more" /></svg></button>`;
    li.querySelector('.t').textContent = b.title;
    li.querySelector('.open').onclick = () => openBook(b.id);
    li.querySelector('.more').onclick = (e) => bookMenu(e.currentTarget, b);
    el.books.appendChild(li);
  }
  const sample = document.createElement('li');
  sample.className = 'add-tile';
  sample.innerHTML = '<button class="btn ghost" type="button">Try the built-in sample</button>';
  sample.querySelector('button').onclick = openSample;
  el.books.appendChild(sample);
}

function bookMenu(anchor, b) {
  document.querySelector('.menu')?.remove();
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = '<button type="button" data-a="restart">Start from the beginning</button><button type="button" class="danger" data-a="del">Remove from library</button>';
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8) + 'px';
  m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
  m.onclick = async (e) => {
    const a = e.target.dataset.a;
    m.remove();
    if (a === 'del' && confirm(`Remove “${b.title}”?`)) { await store.deleteBook(b.id); refreshLibrary(); }
    if (a === 'restart') { const old = (await store.getMeta(b.id)) || {}; await store.putMeta({ ...old, id: b.id, pos: 0, wpm: old.wpm || DEFAULT_WPM, updated: Date.now(), fresh: true }); openBook(b.id); }
  };
  setTimeout(() => document.addEventListener('pointerdown', function off(ev) {
    if (!m.contains(ev.target)) { m.remove(); document.removeEventListener('pointerdown', off); }
  }), 0);
}

async function addFile(file) {
  status('Reading ' + file.name + '…');
  try {
    const parsed = await parseFile(file, status);
    const id = `${file.name}|${file.size}|${file.lastModified || 0}`;
    await saveBook(id, parsed);
    status('');
    openBook(id);
  } catch (e) {
    console.error(e);
    status(e.message || String(e), true);
  }
}

async function saveBook(id, parsed) {
  const wordCount = parsed.paragraphs.reduce((n, p) => n + p.split(' ').length, 0);
  await store.putBook({ id, ...parsed, wordCount, added: Date.now() });
}
async function openSample() {
  await saveBook('sample', { ...SAMPLE, heads: [], chapters: [], startPara: 0, v: 2 });
  openBook('sample');
}

function status(msg, err = false) {
  el.libStatus.textContent = msg;
  el.libStatus.classList.toggle('err', err);
}

el.file.onchange = () => { if (el.file.files[0]) addFile(el.file.files[0]); el.file.value = ''; };
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (!el.library.hidden && e.dataTransfer?.types?.includes('Files')) { dragDepth++; el.dropzone.hidden = false; } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; el.dropzone.hidden = true; } });
window.addEventListener('dragover', (e) => { if (!el.library.hidden) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (el.library.hidden) return;
  e.preventDefault(); dragDepth = 0; el.dropzone.hidden = true;
  if (e.dataTransfer.files[0]) addFile(e.dataTransfer.files[0]);
});

// ---------- open / save position ----------
async function openBook(id) {
  const b = await store.getBook(id);
  if (!b) return;
  book = b;
  words = [];
  paraStart = [];
  const paraOf = [];
  b.paragraphs.forEach((p, k) => {
    paraStart.push(words.length);
    for (const w of p.split(' ')) { if (w) { words.push(w); paraOf.push(k); } }
  });
  wordPara = Int32Array.from(paraOf);

  // Books saved before contents support get chapters guessed from their text.
  chapters = (b.chapters?.length ? b.chapters : guessChapters(b.paragraphs, b.heads || []))
    .filter((c) => c.para < b.paragraphs.length)
    .sort((x, y) => x.para - y.para);
  const startPara = b.startPara ?? guessStart(chapters);

  const m = await store.getMeta(id);
  meta = m || { id, pos: 0, wpm, notes: [] };
  meta.notes ||= [];
  wpm = meta.wpm || wpm;
  let msg = '';
  if (m && !m.fresh) {
    cur = Math.min(m.pos || 0, words.length - 1);
    if (!b.v && id !== 'sample') msg = 'Remove and re-add this book to get its real layout and contents.';
  } else {
    cur = startPara > 0 && !m?.fresh ? paraStart[startPara] : 0;
    const ch = chapterAt(cur);
    if (cur > 0 && ch) msg = `Skipped the front matter. Starting at “${ch.title}”.`;
  }
  chapterRead = 0;
  readMsSinceRest = 0;

  el.title.textContent = b.title;
  el.seek.max = String(words.length - 1);
  el.tocBtn.hidden = chapters.length < 2;
  renderBook();
  renderTicks();
  el.library.hidden = true;
  el.reader.hidden = false;
  history.pushState({ reader: true }, '');
  showPaused({ pulse: true });
  const due = meta.notes.filter((n) => !n.reviewed && Date.now() - n.at > 20 * 3600e3).pop();
  if (!ls.get('coached', false)) el.coach.hidden = false;
  else if (due) openReview(due);
  else if (msg) toast(msg, 4500);
}

function savePos() {
  if (!book) return;
  Object.assign(meta, { pos: cur, wpm, updated: Date.now() });
  delete meta.fresh;
  store.putMeta(meta).catch(() => {});
}

function closeBook() {
  stopReading();
  savePos();
  closeOverlays();
  book = null;
  el.ctxText.replaceChildren();
  paraEls = [];
  el.reader.hidden = true;
  el.library.hidden = false;
  refreshLibrary();
}
el.back.onclick = () => history.back();
window.addEventListener('popstate', () => { if (book) closeBook(); });

function chapterIndexAt(i) {
  const k = wordPara[i];
  let found = -1;
  for (let j = 0; j < chapters.length; j++) { if (chapters[j].para <= k) found = j; else break; }
  return found;
}
const chapterAt = (i) => chapters[chapterIndexAt(i)] || null;

// ---------- the flashing word ----------
// Optimal Recognition Point: the letter just left of center that the eye locks onto.
function orpIndex(len) {
  if (len <= 1) return 0;
  if (len <= 5) return 1;
  if (len <= 9) return 2;
  if (len <= 13) return 3;
  return 4;
}

function showWord(i) {
  const w = words[i] || '';
  const lead = (w.match(/^[^\p{L}\p{N}]*/u) || [''])[0].length;  // skip opening quotes etc.
  const core = w.slice(lead).replace(/[^\p{L}\p{N}]+$/u, '');
  const p = Math.min(w.length - 1, lead + orpIndex(core.length || w.length));
  preEl.textContent = w.slice(0, p);
  pivEl.textContent = w[p] || '';
  postEl.textContent = w.slice(p + 1);

  // Shrink long words so they never overflow either half of the screen.
  const side = Math.max(p, w.length - p - 1) + 0.5;
  const half = el.stage.clientWidth / 2 - 16;
  const base = Math.min(64, Math.max(34, el.stage.clientWidth * 0.07));
  el.word.style.fontSize = Math.min(base, half / (side * 0.6)) + 'px';

  if (settings.trail) showTrailAt(i);
}

// Faint words before and after, staying inside the current paragraph.
function showTrailAt(i) {
  const k = wordPara[i];
  const first = paraStart[k];
  const last = (k + 1 < paraStart.length ? paraStart[k + 1] : words.length) - 1;
  let before = '';
  for (let j = i - 1; j >= first && before.length < TRAIL_CHARS; j--) before = words[j] + ' ' + before;
  let after = '';
  for (let j = i + 1; j <= last && after.length < TRAIL_CHARS; j++) after += ' ' + words[j];
  trailBefore.textContent = before.trimEnd();
  trailNow.textContent = words[i];
  trailAfter.textContent = after.trimStart();
}

// How long a word stays up, relative to the base 60000/wpm. Readers naturally dwell
// longer on long and rare words (Rayner 1998); very common words get a slightly shorter slot.
const COMMON = new Set(('the a an of and to in is it that was he she for on with as his her at by i you be had but not ' +
  'are from or they we this have were which all their said one so there been its no if out my me would up what ' +
  'into them who will him more when then than do did can could just our your over also').split(' '));
function weight(i) {
  const w = words[i];
  const core = w.replace(/[^\p{L}\p{N}']/gu, '');
  const len = core.length;
  let m = 1;
  if (COMMON.has(core.toLowerCase())) m -= 0.12;
  else if (/^\p{Lu}/u.test(core) && i > 0 && !endsSentence(i - 1)) m += 0.2; // names mid-sentence
  if (len > 7) m += (len - 7) * 0.07;            // long words take longer to recognise
  if (/\d/.test(w)) m += 0.3;                      // numbers
  if (/[.!?…]["'”’)\]]*$/.test(w)) m += 1.0;       // sentence end: a real beat
  else if (/[,;:—–-]["'”’)\]]*$/.test(w)) m += 0.45; // clause break
  const nextIsNewPara = i + 1 < words.length && wordPara[i + 1] !== wordPara[i];
  if (nextIsNewPara) m += 0.8;
  return m;
}

function effectiveWpm(now) {
  if (!settings.ramp) return wpm;
  const t = Math.min(1, (now - rampStart) / RAMP_MS);
  const ease = 1 - (1 - t) * (1 - t) * (1 - t);   // ease-out cubic
  return wpm * (RAMP_FLOOR + (1 - RAMP_FLOOR) * ease);
}

function tick() {
  if (!reading) return;
  showWord(cur);
  updateProgress();
  const now = performance.now();
  let delay = (60000 / effectiveWpm(now)) * weight(cur);
  // Floors: at high speed, sentences still need a real beat to settle (Masson 1983; Potter 1984).
  const nextNewPara = cur + 1 < words.length && wordPara[cur + 1] !== wordPara[cur];
  if (nextNewPara) delay = Math.max(delay, 450);
  else if (endsSentence(cur)) delay = Math.max(delay, 320);
  nextAt = Math.max(nextAt + delay, now + delay * 0.5); // absorb timer drift without bunching
  timer = setTimeout(() => {
    if (cur >= words.length - 1) { stopReading(); toast('The end. Nicely done.'); return; }
    const chBefore = chapterIndexAt(cur);
    cur++;
    chapterRead++;
    const chAfter = chapterIndexAt(cur);
    if (chAfter !== chBefore) {
      // Crossed into a new chapter: a natural moment to check recall.
      const done = chapters[chBefore];
      const enough = chapterRead >= RECALL_MIN_WORDS;
      chapterRead = 0;
      if (settings.recall && done && enough) { pendingRecall = done; stopReading(); return; }
    }
    tick();
  }, nextAt - now);
}

function startReading() {
  if (reading || !book || overlayOpen()) return;
  reading = true;
  document.body.classList.add('reading');
  el.toast.classList.remove('show');
  rampStart = performance.now();
  nextAt = rampStart;
  run = { t0: rampStart, i0: cur };
  updateHud();
  tick();
}

function stopReading() {
  if (!reading) return;
  reading = false;
  clearTimeout(timer);
  let msg = '';
  if (run) {
    const n = cur - run.i0 + 1;
    const ms = performance.now() - run.t0;
    if (n > 3 && ms > 1000) {
      logReading(n, ms / 1000);
      readMsSinceRest += ms;
      msg = `${n} words · ${Math.round(n / (ms / 60000))} wpm actual`;
    }
    run = null;
  }
  savePos();
  // Lay the page out under the (still visible) word first, then fade the page in.
  showPaused({ pulse: true });
  requestAnimationFrame(() => document.body.classList.remove('reading'));
  if (pendingRecall) { openRecall(pendingRecall); pendingRecall = null; return; }
  if (settings.rest && readMsSinceRest > REST_AFTER_MS) {
    readMsSinceRest = 0;
    toast('10 minutes of flashing words. Look at something far away and blink for 20 seconds.', 6500);
  } else if (msg) toast(msg, 2200);
}

function setWpm(v) {
  wpm = Math.round(Math.max(MIN_WPM, Math.min(MAX_WPM, v)) / 5) * 5;
  updateHud();
}

let hudTimer = 0;
function flashHud() {
  el.hud.classList.add('changing');
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => el.hud.classList.remove('changing'), 650);
}

// Comfort: no measurable comprehension loss vs normal reading up to ~350 wpm.
// Stretch: significant loss at 400-450 (Di Nocera et al. 2018). Skim: 600+ (Rayner et al. 2016).
const zoneOf = (v) => (v <= 360 ? 'comfort' : v <= 500 ? 'stretch' : 'skim');
const ZONE_LABEL = { comfort: 'comfortable', stretch: 'some comprehension loss', skim: 'skimming' };
function updateHud() {
  const z = zoneOf(wpm);
  el.hud.dataset.zone = z;
  el.hudZone.textContent = ZONE_LABEL[z];
  document.querySelector('.speed-pill').dataset.zone = z;
  el.hudWpm.textContent = wpm;
  el.wpmLabel.textContent = wpm;
  el.railFill.style.height = ((wpm - MIN_WPM) / (MAX_WPM - MIN_WPM)) * 100 + '%';
}

function updateProgress() {
  const pct = words.length > 1 ? (cur / (words.length - 1)) * 100 : 0;
  el.progressFill.style.width = pct + '%';
  const ci = chapterIndexAt(cur);
  if (ci >= 0) {
    const a = paraStart[chapters[ci].para];
    const b = ci + 1 < chapters.length ? paraStart[chapters[ci + 1].para] : words.length;
    el.chapProg.style.width = Math.min(100, ((cur - a) / Math.max(1, b - a)) * 100) + '%';
  } else el.chapProg.style.width = pct + '%';
}

// ---------- paused view: the whole book, laid out like the book ----------
let bookCss = null;
function renderBook() {
  if (!bookCss) { bookCss = document.createElement('style'); document.head.appendChild(bookCss); }
  bookCss.textContent = book.css || '';
  el.ctxText.className = 'ctx-text' + (book.html ? ' qr-book' : ' qr-plain');
  paraEls = new Array(book.paragraphs.length);

  if (book.html) {
    // The book's own chapters and markup (sanitized at import), one section per chapter.
    el.ctxText.innerHTML = book.html.map((h) => `<section class="qr-ch">${h}</section>`).join('');
    for (const e of el.ctxText.querySelectorAll('[data-k]')) paraEls[+e.dataset.k] = e;
  } else {
    // PDFs, text files and older saved books: plain paragraphs, book typography.
    const heads = new Set(book.heads || []);
    const chapterParas = new Set(chapters.map((c) => c.para));
    const frag = document.createDocumentFragment();
    let section = null;
    book.paragraphs.forEach((text, k) => {
      const isHead = heads.has(k) || (chapterParas.has(k) && text.split(' ').length <= 12);
      if (!section || (isHead && chapterParas.has(k)) || section.childElementCount >= 60) {
        section = document.createElement('section');
        section.className = 'qr-ch';
        frag.appendChild(section);
      }
      const p = document.createElement(isHead ? 'h2' : 'p');
      p.dataset.k = k;
      p.textContent = text;
      section.appendChild(p);
      paraEls[k] = p;
    });
    el.ctxText.replaceChildren(frag);
  }
  for (let k = 0; k < paraEls.length; k++) {
    if (!paraEls[k]) {
      const p = document.createElement('p');
      p.dataset.k = k;
      p.textContent = book.paragraphs[k];
      el.ctxText.appendChild(p);
      paraEls[k] = p;
    }
  }
  markedK = -1;
}

function renderTicks() {
  const total = Math.max(1, words.length - 1);
  const top = chapters.filter((c) => c.depth === 0);
  const list = (top.length >= 2 ? top : chapters).slice(0, 80);
  el.ticks.replaceChildren(...list.filter((c) => c.para > 0).map((c) => {
    const i = document.createElement('i');
    i.style.left = (paraStart[c.para] / total) * 100 + '%';
    return i;
  }));
}

// Wrap each word of paragraph k in <span data-i> (once), keeping the book's inline
// formatting. A word split by markup (e.g. <i>word</i>,) gets several spans with one index.
function expand(k) {
  const p = paraEls[k];
  if (!p || p.dataset.x) return p;
  const first = paraStart[k];
  const count = (k + 1 < paraStart.length ? paraStart[k + 1] : words.length) - first;
  const plan = (root) => {
    const texts = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) texts.push(w.currentNode);
    let t = -1, inWord = false;
    const out = [];
    for (const node of texts) {
      const parts = [];
      for (const part of node.data.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { inWord = false; parts.push([part, -1]); }
        else { if (!inWord) { t++; inWord = true; } parts.push([part, t]); }
      }
      out.push([node, parts]);
    }
    return { out, n: t + 1 };
  };
  let { out, n } = plan(p);
  if (n !== count) { p.textContent = book.paragraphs[k]; ({ out, n } = plan(p)); }
  for (const [node, parts] of out) {
    const frag = document.createDocumentFragment();
    for (const [text, t] of parts) {
      if (t < 0) { frag.appendChild(document.createTextNode(text)); continue; }
      const s = document.createElement('span');
      s.dataset.i = first + t;
      s.textContent = text;
      frag.appendChild(s);
    }
    node.replaceWith(frag);
  }
  p.dataset.x = '1';
  return p;
}

// Highlight the current word, grey out everything before it.
function markCurrent(pulse) {
  const k = wordPara[cur];
  if (markedK !== -1 && markedK !== k && paraEls[markedK]) {
    for (const s of paraEls[markedK].querySelectorAll('span[data-i]')) s.classList.remove('qr-read', 'qr-cur', 'qr-arrive');
  }
  const lo = markedK === -1 ? 0 : Math.min(markedK, k);
  const hi = markedK === -1 ? paraEls.length - 1 : Math.max(markedK, k);
  for (let j = lo; j <= hi; j++) paraEls[j].classList.toggle('qr-read', j < k);
  paraEls[k].classList.remove('qr-read');

  const p = expand(k);
  let firstCur = null;
  for (const s of p.querySelectorAll('span[data-i]')) {
    const i = +s.dataset.i;
    s.classList.toggle('qr-read', i < cur);
    s.classList.toggle('qr-cur', i === cur);
    s.classList.remove('qr-arrive');
    if (i === cur) {
      if (!firstCur) firstCur = s;
      if (pulse) { void s.offsetWidth; s.classList.add('qr-arrive'); }
    }
  }
  markedK = k;
  return firstCur;
}

function scrollToCurrent() {
  el.ctxText.querySelector('.qr-cur')?.scrollIntoView({ block: 'center' });
}

function showPaused({ pulse = false, scroll = true } = {}) {
  updateHud();
  updateProgress();
  updateLabels();
  const c = markCurrent(pulse);
  if (c && scroll) c.scrollIntoView({ block: 'center' });
}

function updateLabels() {
  const total = Math.max(1, words.length - 1);
  const pct = Math.round((cur / total) * 100);
  el.seek.value = String(cur);
  el.seek.style.setProperty('--p', (cur / total) * 100 + '%');
  const ch = chapterAt(cur);
  el.chapter.textContent = ch ? ch.title : '';
  el.posLabel.textContent = `${pct}%`;
  el.leftLabel.textContent = `${fmtMins((words.length - cur) / (wpm * 0.8))} left`;
}

function fmtMins(m) {
  if (m < 1) return '<1 min';
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${Math.round(m - h * 60)} min`;
}

function moveTo(i, { scroll = false, pulse = true } = {}) {
  cur = Math.max(0, Math.min(words.length - 1, i));
  chapterRead = 0;
  showPaused({ pulse, scroll });
  savePos();
}

// Which word is under a tap? Wrap that paragraph's words, then ask what is under the finger.
// (Safari's caret-from-point returns nothing on unselectable text, so we don't use it.)
function wordAtPoint(x, y, target) {
  if (!(target instanceof Element)) return null;
  let s = target.closest('span[data-i]');
  if (s && el.ctxText.contains(s)) return +s.dataset.i;
  const p = target.closest('[data-k]');
  if (!p || !el.ctxText.contains(p)) return null;
  const k = +p.dataset.k;
  expand(k);
  s = document.elementFromPoint(x, y)?.closest?.('span[data-i]');
  if (s && paraEls[k].contains(s)) return +s.dataset.i;
  let best = null, bestD = Infinity;       // tapped between words: take the nearest one
  for (const sp of paraEls[k].querySelectorAll('span[data-i]')) {
    const r = sp.getBoundingClientRect();
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const d = dx * dx + dy * dy * 4;
    if (d < bestD) { bestD = d; best = sp; }
  }
  return best ? +best.dataset.i : paraStart[k];
}

el.seek.oninput = () => {
  cur = +el.seek.value;
  updateProgress();
  updateLabels();
  toast(chapterAt(cur)?.title || `${Math.round((cur / Math.max(1, words.length - 1)) * 100)}%`, 1200);
};
el.seek.onchange = () => { chapterRead = 0; savePos(); showPaused({ pulse: true }); };
$('#rewind').onclick = () => { moveTo(rewindTarget(), { scroll: true }); toast('Back one sentence', 1200); };
// Back to the start of this sentence, or the previous one if we are already near its start.
function rewindTarget() {
  const s = sentenceStart(cur);
  return cur - s <= 2 ? sentenceStart(s - 1) : s;
}
el.slower.onclick = () => { setWpm(wpm - 25); savePos(); updateLabels(); };
el.faster.onclick = () => { setWpm(wpm + 25); savePos(); updateLabels(); };

// ---------- overlays: contents, settings, recall, coach ----------
const overlays = () => [el.toc, el.settings, el.recall, el.coach, $('#review')];
const overlayOpen = () => overlays().some((o) => !o.hidden);
function closeOverlays() { for (const o of overlays()) o.hidden = true; }

function openToc() {
  const here = chapterAt(cur);
  const total = Math.max(1, words.length - 1);
  const startPara = book.startPara ?? guessStart(chapters);
  el.tocList.replaceChildren(...chapters.map((c) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.style.paddingLeft = 20 + c.depth * 16 + 'px';
    const t = document.createElement('span');
    t.textContent = c.title;
    if (c.para === startPara && startPara > 0) {
      const tag = document.createElement('span');
      tag.className = 'start-tag';
      tag.textContent = 'Start';
      t.appendChild(tag);
    }
    const pct = document.createElement('span');
    pct.className = 'pct';
    pct.textContent = Math.round((paraStart[c.para] / total) * 100) + '%';
    b.append(t, pct);
    if (c === here) b.classList.add('here');
    if (FRONT_MATTER.test(c.title.trim())) b.classList.add('front');
    b.onclick = () => { el.toc.hidden = true; moveTo(paraStart[c.para], { scroll: true }); };
    li.appendChild(b);
    return li;
  }));
  el.toc.hidden = false;
  el.tocList.querySelector('.here')?.scrollIntoView({ block: 'center' });
}
el.tocBtn.onclick = openToc;
el.tocClose.onclick = () => { el.toc.hidden = true; };
el.settingsBtn.onclick = () => { el.settings.hidden = false; };
el.settingsClose.onclick = () => { el.settings.hidden = true; };
for (const o of [el.toc, el.settings]) o.addEventListener('click', (e) => { if (e.target === o) o.hidden = true; });

let recallFor = null;
function openRecall(ch) {
  recallFor = ch;
  el.recallEyebrow.textContent = `End of “${ch.title}”`;
  el.recallText.value = '';
  el.recall.hidden = false;
  setTimeout(() => el.recallText.focus(), 50);
}
$('#recall-skip').onclick = () => { el.recall.hidden = true; };
$('#recall-save').onclick = () => {
  const text = el.recallText.value.trim();
  if (text && recallFor) {
    meta.notes.push({ ch: recallFor.title, text, at: Date.now() });
    savePos();
    toast('Saved. That bit of effort is what makes it stick.');
  }
  el.recall.hidden = true;
};
// Seeing your own recall again a day or two later is spaced retrieval (Cepeda et al. 2008).
let reviewNote = null;
function openReview(n) {
  reviewNote = n;
  $('#review-ch').textContent = `You wrote after “${n.ch}”`;
  $('#review-text').textContent = n.text;
  $('#review').hidden = false;
}
$('#review-ok').onclick = () => {
  if (reviewNote) { reviewNote.reviewed = Date.now(); savePos(); }
  $('#review').hidden = true;
};
$('#coach-ok').onclick = () => { ls.set('coached', true); el.coach.hidden = true; };

// ---------- gestures ----------
// Hold still ~170 ms anywhere = read. Slide up/down while holding = speed.
// Move before the hold kicks in = normal scrolling. Quick tap on any word = start from there.
let press = null; // { x0, y0, anchorY, anchorWpm, mode: 'pending'|'reading'|'scroll', timer, target }

const isControl = (t) => t instanceof Element &&
  !!t.closest('button, input, textarea, a, label, .overlay, .topbar, .bottombar, .toast');

function pressStart(x, y, target) {
  if (!book || isControl(target) || overlayOpen()) return false;
  press = { x0: x, y0: y, anchorX: x, anchorY: y, anchorWpm: wpm, mode: 'pending', target };
  press.timer = setTimeout(() => {
    if (press && press.mode === 'pending') {
      press.mode = 'reading';
      press.anchorY = press.lastY ?? y;
      press.anchorX = press.lastX ?? x;
      press.anchorWpm = wpm;
      startReading();
    }
  }, HOLD_MS);
  return true;
}

function pressMove(x, y) {
  if (!press) return false;
  press.lastY = y;
  press.lastX = x;
  if (press.mode === 'reading') {
    // Swipe left while holding = jump back a sentence and keep reading.
    if (x - press.anchorX < -70) {
      press.anchorX = x;
      clearTimeout(timer);
      cur = rewindTarget();
      chapterRead = 0;
      nextAt = performance.now();
      toast('↶ sentence', 800);
      tick();
      return true;
    }
    if (x - press.anchorX > 20) press.anchorX = x - 20;  // don't bank rightward travel
    const before = wpm;
    setWpm(press.anchorWpm + (press.anchorY - y) * WPM_PER_PX);
    if (wpm !== before) flashHud();
    // Re-anchor at the limits so reversing direction responds immediately.
    if (wpm === MIN_WPM || wpm === MAX_WPM) { press.anchorY = y; press.anchorWpm = wpm; }
    return true; // caller should block scrolling
  }
  if (press.mode === 'pending' && Math.hypot(x - press.x0, y - press.y0) > MOVE_TOL) {
    press.mode = 'scroll';
    clearTimeout(press.timer);
  }
  return false;
}

function pressEnd() {
  if (!press) return false;
  const p = press;
  press = null;
  clearTimeout(p.timer);
  if (p.mode === 'reading') { stopReading(); return true; }
  if (p.mode === 'pending') {
    const i = wordAtPoint(p.x0, p.y0, p.target);
    if (i != null) { moveTo(i); toast(`Starts at “${words[i]}”. Hold anywhere to read.`, 2200); }
  }
  return false;
}

// Touch (phones). touchmove must be non-passive so we can stop scrolling while reading.
let lastTouch = 0;
el.reader.addEventListener('touchstart', (e) => {
  lastTouch = Date.now();
  if (e.touches.length > 1) { if (press) pressEnd(); return; }
  const t = e.touches[0];
  pressStart(t.clientX, t.clientY, e.target);
}, { passive: true });
el.reader.addEventListener('touchmove', (e) => {
  const t = e.touches[0];
  if (pressMove(t.clientX, t.clientY)) e.preventDefault();
}, { passive: false });
el.reader.addEventListener('touchend', (e) => { if (pressEnd()) e.preventDefault(); });
el.reader.addEventListener('touchcancel', () => pressEnd());
el.reader.addEventListener('contextmenu', (e) => e.preventDefault());

// Mouse (desktop). Phones fire fake mouse events after a tap; ignore those.
const fromTouch = () => Date.now() - lastTouch < 1000;
el.reader.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || fromTouch()) return;
  if (pressStart(e.clientX, e.clientY, e.target)) e.preventDefault();
});
window.addEventListener('mousemove', (e) => { if (press && !fromTouch()) pressMove(e.clientX, e.clientY); });
window.addEventListener('mouseup', () => { if (!fromTouch()) pressEnd(); });

// Keyboard: hold Space to read, ↑/↓ speed, ←/→ sentence back/forward, C contents.
window.addEventListener('keydown', (e) => {
  if (!book) return;
  if (e.code === 'Escape') { closeOverlays(); return; }
  if (overlayOpen()) return;
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) startReading(); }
  else if (e.code === 'ArrowUp') { e.preventDefault(); setWpm(wpm + 25); if (reading) flashHud(); else updateLabels(); }
  else if (e.code === 'ArrowDown') { e.preventDefault(); setWpm(wpm - 25); if (reading) flashHud(); else updateLabels(); }
  else if (!reading && e.code === 'ArrowLeft') { e.preventDefault(); moveTo(rewindTarget(), { scroll: true }); }
  else if (!reading && e.code === 'ArrowRight') { e.preventDefault(); moveTo(sentenceEnd(cur) + 1, { scroll: true }); }
  else if (!reading && e.code === 'KeyC' && chapters.length > 1) openToc();
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') stopReading(); });

const endsSentence = (i) => /[.!?…]["'”’)\]]*$/.test(words[i] || '');
function sentenceStart(i) { i = Math.max(0, i); while (i > 0 && !endsSentence(i - 1)) i--; return i; }
function sentenceEnd(i) { while (i < words.length - 1 && !endsSentence(i)) i++; return i; }

// Never keep flashing if the app goes to the background.
document.addEventListener('visibilitychange', () => { if (document.hidden) { press = null; stopReading(); } });
window.addEventListener('blur', () => { press = null; stopReading(); });
window.addEventListener('resize', () => { if (reading) showWord(cur); });

refreshLibrary();
