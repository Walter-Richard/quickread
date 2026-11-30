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
const TRAIL_CHARS = 30;     // how much of the surrounding text the context line shows per side

const $ = (s) => document.querySelector(s);
const el = {
  library: $('#library'), reader: $('#reader'), file: $('#file'), drop: $('#drop'),
  libStatus: $('#lib-status'), books: $('#books'), sample: $('#sample'),
  back: $('#back'), title: $('#title'), meta: $('#meta'),
  slower: $('#slower'), faster: $('#faster'), wpmLabel: $('#wpm-label'),
  context: $('#context'), ctxText: $('#ctx-text'),
  stage: $('#stage'), word: $('#word'), hud: $('#hud'), trail: $('#trail'), trailBtn: $('#trail-btn'),
  rail: $('#rail'), railFill: $('#rail-fill'),
  seek: $('#seek'), progressFill: $('#progress-fill'),
  tocBtn: $('#toc-btn'), toc: $('#toc'), tocList: $('#toc-list'), tocClose: $('#toc-close'),
};
const [preEl, pivEl, postEl] = el.word.children;
const [trailBefore, trailNow, trailAfter] = el.trail.children;

// ---------- small prefs (per device) ----------
const pref = {
  get(k, d) { try { const v = localStorage.getItem('qr:' + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('qr:' + k, v); } catch { /* private mode */ } },
};

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]').content = t === 'dark' ? '#111214' : '#fbfaf7';
  pref.set('theme', t);
}
document.querySelectorAll('.theme-btn').forEach((b) => {
  b.onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

let showTrail = pref.get('trail', '1') === '1';
function applyTrail() {
  document.body.classList.toggle('no-trail', !showTrail);
  el.trailBtn.setAttribute('aria-pressed', String(showTrail));
}
el.trailBtn.onclick = () => { showTrail = !showTrail; pref.set('trail', showTrail ? '1' : '0'); applyTrail(); };
applyTrail();

// ---------- state ----------
let book = null;          // { id, title, paragraphs, chapters, startPara }
let words = [];           // flat word list
let wordPara = null;      // paragraph index of each word
let paraStart = [];       // first word index of each paragraph
let paraEls = [];         // <p> per paragraph
let chapters = [];        // [{ title, para, depth }] sorted by para
let cur = 0;              // the word you are on (shown now / resumes here)
let wpm = DEFAULT_WPM;
let reading = false;
let timer = 0, nextAt = 0, rampStart = 0;
let run = null;           // { t0, i0 } for "you just read N words at X wpm"
let note = '';            // one-off message in the top bar
let markedK = -1;         // paragraph currently expanded into word spans

// ---------- library ----------
async function refreshLibrary() {
  const [books, metas] = await Promise.all([store.allBooks(), store.allMeta()]);
  const metaById = Object.fromEntries(metas.map((m) => [m.id, m]));
  books.sort((a, b) => (metaById[b.id]?.updated || b.added) - (metaById[a.id]?.updated || a.added));
  el.books.innerHTML = '';
  if (!books.length) {
    el.books.innerHTML = '<li class="empty">Nothing yet. Add an EPUB or PDF above.</li>';
    return;
  }
  for (const b of books) {
    const m = metaById[b.id];
    const pct = m ? Math.round((m.pos / Math.max(1, b.wordCount - 1)) * 100) : 0;
    const li = document.createElement('li');
    li.innerHTML = `<button class="open" type="button"><span class="t"></span>
      <span class="muted small">${b.wordCount.toLocaleString()} words · ${pct}% · ~${Math.round(b.wordCount / 350)} min at 350 wpm</span></button>
      <button class="del" type="button" aria-label="Delete">✕</button>`;
    li.querySelector('.t').textContent = b.title;
    li.querySelector('.open').onclick = () => openBook(b.id);
    li.querySelector('.del').onclick = async () => {
      if (confirm(`Remove "${b.title}"?`)) { await store.deleteBook(b.id); refreshLibrary(); }
    };
    el.books.appendChild(li);
  }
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

function status(msg, err = false) {
  el.libStatus.textContent = msg;
  el.libStatus.classList.toggle('err', err);
}

el.file.onchange = () => { if (el.file.files[0]) addFile(el.file.files[0]); el.file.value = ''; };
el.drop.addEventListener('dragover', (e) => { e.preventDefault(); el.drop.classList.add('over'); });
el.drop.addEventListener('dragleave', () => el.drop.classList.remove('over'));
el.drop.addEventListener('drop', (e) => {
  e.preventDefault(); el.drop.classList.remove('over');
  if (e.dataTransfer.files[0]) addFile(e.dataTransfer.files[0]);
});
el.sample.onclick = async () => {
  await saveBook('sample', { ...SAMPLE, heads: [], chapters: [], startPara: 0 });
  openBook('sample');
};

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
  wpm = m?.wpm || wpm;
  note = '';
  if (m) {
    cur = Math.min(m.pos || 0, words.length - 1);
    if (!b.v && id !== 'sample') note = 'Added before the formatting update. Remove and re-add it for the book’s real layout and contents.';
  } else {
    cur = startPara > 0 ? paraStart[startPara] : 0;
    const ch = chapterAt(cur);
    if (startPara > 0 && ch) note = `Skipped the front matter. Starting at “${ch.title}”. Tap ☰ for the rest.`;
  }

  el.title.textContent = b.title;
  el.seek.max = String(words.length - 1);
  el.tocBtn.hidden = chapters.length < 2;
  renderBook();
  el.library.hidden = true;
  el.reader.hidden = false;
  history.pushState({ reader: true }, '');
  showPaused({ pulse: true });
}

function savePos() {
  if (book) store.putMeta({ id: book.id, pos: cur, wpm, updated: Date.now() }).catch(() => {});
}

function closeBook() {
  stopReading();
  savePos();
  closeToc();
  book = null;
  el.ctxText.replaceChildren();
  paraEls = [];
  el.reader.hidden = true;
  el.library.hidden = false;
  refreshLibrary();
}
el.back.onclick = () => history.back();
window.addEventListener('popstate', () => { if (book) closeBook(); });

function chapterAt(i) {
  const k = wordPara[i];
  let found = null;
  for (const c of chapters) { if (c.para <= k) found = c; else break; }
  return found;
}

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

  if (showTrail) showTrailAt(i);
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

// How long a word stays up, relative to the base 60000/wpm.
function weight(i) {
  const w = words[i];
  const len = w.replace(/[^\p{L}\p{N}]/gu, '').length;
  let m = 1;
  if (len > 7) m += (len - 7) * 0.07;            // long words take longer to recognise
  if (/\d/.test(w)) m += 0.3;                      // numbers
  if (/[.!?…]["'”’)\]]*$/.test(w)) m += 1.0;       // sentence end: a real beat
  else if (/[,;:—–-]["'”’)\]]*$/.test(w)) m += 0.45; // clause break
  const nextIsNewPara = i + 1 < words.length && wordPara[i + 1] !== wordPara[i];
  if (nextIsNewPara) m += 0.8;
  return m;
}

function effectiveWpm(now) {
  const t = Math.min(1, (now - rampStart) / RAMP_MS);
  const ease = 1 - (1 - t) * (1 - t) * (1 - t);   // ease-out cubic
  return wpm * (RAMP_FLOOR + (1 - RAMP_FLOOR) * ease);
}

function tick() {
  if (!reading) return;
  showWord(cur);
  updateProgress();
  const now = performance.now();
  const delay = (60000 / effectiveWpm(now)) * weight(cur);
  nextAt = Math.max(nextAt + delay, now + delay * 0.5); // absorb timer drift without bunching
  timer = setTimeout(() => {
    if (cur >= words.length - 1) { stopReading(); return; }
    cur++;
    tick();
  }, nextAt - now);
}

function startReading() {
  if (reading || !book || !el.toc.hidden) return;
  reading = true;
  note = '';
  document.body.classList.add('reading');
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
  if (run) {
    const n = cur - run.i0 + 1;
    const secs = (performance.now() - run.t0) / 1000;
    if (n > 3 && secs > 1) note = `Read ${n} words in ${secs.toFixed(0)}s · ${Math.round(n / (secs / 60))} wpm actual`;
    run = null;
  }
  savePos();
  // Lay the page out under the (still visible) word first, then fade the page in.
  showPaused({ pulse: true });
  requestAnimationFrame(() => document.body.classList.remove('reading'));
}

function setWpm(v) {
  wpm = Math.round(Math.max(MIN_WPM, Math.min(MAX_WPM, v)) / 5) * 5;
  updateHud();
}

function updateHud() {
  el.hud.textContent = `${wpm} wpm`;
  el.railFill.style.height = ((wpm - MIN_WPM) / (MAX_WPM - MIN_WPM)) * 100 + '%';
  el.wpmLabel.textContent = wpm;
}

function updateProgress() {
  const pct = words.length > 1 ? (cur / (words.length - 1)) * 100 : 0;
  el.progressFill.style.width = pct + '%';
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
    // PDFs, text files and books saved before formatting support: plain paragraphs.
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
  // Any block we could not find gets a plain stand-in so indexes never break.
  for (let k = 0; k < paraEls.length; k++) {
    if (!paraEls[k]) { const p = document.createElement('p'); p.dataset.k = k; p.textContent = book.paragraphs[k]; paraEls[k] = p; }
  }
  markedK = -1;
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

function showPaused({ pulse = false, scroll = true } = {}) {
  updateHud();
  updateProgress();
  el.seek.value = String(cur);
  updateMeta();
  const c = markCurrent(pulse);
  if (c && scroll) c.scrollIntoView({ block: 'center' });
}

function updateMeta() {
  if (note) { el.meta.textContent = note; return; }
  const ch = chapterAt(cur);
  const pct = Math.round((cur / Math.max(1, words.length - 1)) * 100);
  const left = fmtMins((words.length - cur) / (wpm * 0.8));
  el.meta.textContent = `${ch ? ch.title + ' · ' : ''}${pct}% · ${left} left at ${wpm} wpm`;
}

function fmtMins(m) {
  if (m < 1) return '<1 min';
  if (m < 90) return `${Math.round(m)} min`;
  return `${(m / 60).toFixed(1)} h`;
}

function moveTo(i, { scroll = false, pulse = true } = {}) {
  cur = Math.max(0, Math.min(words.length - 1, i));
  note = '';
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

el.seek.oninput = () => { cur = +el.seek.value; note = ''; updateProgress(); updateMeta(); };
el.seek.onchange = () => { savePos(); showPaused({ pulse: true }); };
el.slower.onclick = () => { setWpm(wpm - 25); savePos(); updateMeta(); };
el.faster.onclick = () => { setWpm(wpm + 25); savePos(); updateMeta(); };

// ---------- contents ----------
function openToc() {
  const here = chapterAt(cur);
  const total = Math.max(1, words.length - 1);
  el.tocList.replaceChildren(...chapters.map((c) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.style.paddingLeft = 18 + c.depth * 16 + 'px';
    const t = document.createElement('span');
    t.textContent = c.title;
    const pct = document.createElement('span');
    pct.className = 'pct';
    pct.textContent = Math.round((paraStart[c.para] / total) * 100) + '%';
    b.append(t, pct);
    if (c === here) b.classList.add('here');
    if (FRONT_MATTER.test(c.title.trim())) b.classList.add('front');
    b.onclick = () => { closeToc(); moveTo(paraStart[c.para], { scroll: true }); };
    li.appendChild(b);
    return li;
  }));
  el.toc.hidden = false;
  el.tocList.querySelector('.here')?.scrollIntoView({ block: 'center' });
}
function closeToc() { el.toc.hidden = true; }
el.tocBtn.onclick = openToc;
el.tocClose.onclick = closeToc;
el.toc.addEventListener('click', (e) => { if (e.target === el.toc) closeToc(); });

// ---------- gestures ----------
// Hold still ~170 ms anywhere = read. Slide up/down while holding = speed.
// Move before the hold kicks in = normal scrolling. Quick tap on any word = start from there.
let press = null; // { x0, y0, anchorY, anchorWpm, mode: 'pending'|'reading'|'scroll', timer, target }

const isControl = (t) => t instanceof Element && t.closest('button, input, a, label, .toc');

function pressStart(x, y, target) {
  if (!book || isControl(target) || !el.toc.hidden) return false;
  press = { x0: x, y0: y, anchorY: y, anchorWpm: wpm, mode: 'pending', target };
  press.timer = setTimeout(() => {
    if (press && press.mode === 'pending') {
      press.mode = 'reading';
      press.anchorY = press.lastY ?? y;
      press.anchorWpm = wpm;
      startReading();
    }
  }, HOLD_MS);
  return true;
}

function pressMove(x, y) {
  if (!press) return false;
  press.lastY = y;
  if (press.mode === 'reading') {
    setWpm(press.anchorWpm + (press.anchorY - y) * WPM_PER_PX);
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
    if (i != null) { moveTo(i); note = `Starts here: “${words[i]}”. Hold anywhere to read.`; updateMeta(); }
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

// Mouse (desktop testing). Phones fire fake mouse events after a tap; ignore those.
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
  if (e.code === 'Escape') { closeToc(); return; }
  if (!el.toc.hidden) return;
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) startReading(); }
  else if (e.code === 'ArrowUp') { e.preventDefault(); setWpm(wpm + 25); if (!reading) updateMeta(); }
  else if (e.code === 'ArrowDown') { e.preventDefault(); setWpm(wpm - 25); if (!reading) updateMeta(); }
  else if (!reading && e.code === 'ArrowLeft') { e.preventDefault(); moveTo(sentenceStart(cur - 1), { scroll: true }); }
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
