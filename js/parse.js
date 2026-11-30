// Turns an uploaded file into
//   { title, paragraphs: string[], heads: number[], chapters: [{title, para, depth}], startPara }
// EPUB, text-layer PDF, TXT and HTML all carry real text, so no OCR is needed for them.
// Scanned (image-only) PDFs are detected and rejected with a clear message for now.

const JSZIP_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm';
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

export async function parseFile(file, onProgress = () => {}) {
  const name = file.name || 'Untitled';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const baseTitle = name.replace(/\.[^.]+$/, '');
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 5));
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isPdf = String.fromCharCode(...head) === '%PDF-';

  let out;
  if (ext === 'epub' || (isZip && ext !== 'pdf')) out = await parseEpub(buf, baseTitle);
  else if (ext === 'pdf' || isPdf) out = await parsePdf(buf, baseTitle, onProgress);
  else if (['mobi', 'azw', 'azw3', 'kfx'].includes(ext)) {
    throw new Error('Kindle files are not supported yet. Convert to EPUB first (Calibre does this for DRM-free books).');
  } else {
    const text = new TextDecoder().decode(buf);
    const acc = makeAcc();
    if (ext === 'html' || ext === 'htm') {
      const { html } = htmlBlocks(text, acc);
      out = { title: titleFromHtml(text) || baseTitle, ...acc.result(), html: [html], css: '' };
    } else {
      for (const p of textToParagraphs(text)) acc.push(p);
      out = { title: baseTitle, ...acc.result() };
    }
  }

  if (!out.paragraphs.length) throw new Error('No readable text found in that file.');
  if (!out.chapters?.length) out.chapters = guessChapters(out.paragraphs, out.heads);
  // Trust the book's own "story starts here" marker unless it points at a preface etc.
  const sorted = [...out.chapters].sort((a, b) => a.para - b.para);
  const at = (i) => sorted.filter((c) => c.para <= i).pop();
  if (out.startPara == null || (at(out.startPara) && FRONT_MATTER.test(at(out.startPara).title.trim()))) {
    out.startPara = guessStart(out.chapters);
  }
  out.v = 2;
  return out;
}

// Collects cleaned, non-empty paragraphs so every index we hand out stays valid.
function makeAcc() {
  const paragraphs = [];
  const heads = [];
  return {
    get length() { return paragraphs.length; },
    push(text, isHead = false) {
      const t = (text || '').replace(/­/g, '').replace(/\s+/g, ' ').trim();
      if (!t) return -1;
      if (isHead) heads.push(paragraphs.length);
      paragraphs.push(t);
      return paragraphs.length - 1;
    },
    result: () => ({ paragraphs, heads }),
  };
}

// ---------- chapters & where the book really starts ----------
export const FRONT_MATTER = /^(the )?(cover|title( page)?|half[- ]?title|copyright|(table of )?contents|dedication|epigraph|praise|also by|other (books|titles)|books by|by the same author|about (the )?(author|publisher|book|this (book|edition))|acknowledg|foreword|fore-word|preface|frontispiece|maps?\b|imprint|colophon|publisher|editor|translator|(a )?notes? (on|about|to)|author'?s note|front ?matter|list of (illustrations|figures|maps)|chronology|dramatis personae|series|welcome|newsletter|sign up)/i;
const CHAPTERISH = /^(chapter|part|book|prologue|epilogue|act|section|introduction)\b|^[IVXLC]{1,6}\.?$|^\d{1,3}\.?$/i;

export function guessChapters(paragraphs, heads = []) {
  const set = new Set(heads);
  const out = [];
  paragraphs.forEach((p, i) => {
    const short = p.split(' ').length <= 10;
    if (short && (CHAPTERISH.test(p) || (set.has(i) && !/[.,;]$/.test(p)))) {
      out.push({ title: p.slice(0, 80), para: i, depth: 0 });
    }
  });
  return out.length >= 2 ? out : [];
}

export function guessStart(chapters) {
  if (!chapters || chapters.length < 2) return 0;
  const sorted = [...chapters].sort((a, b) => a.para - b.para);
  const first = sorted.find((c) => !FRONT_MATTER.test(c.title.trim()));
  return first ? first.para : 0;
}

// ---------- plain text ----------
export function textToParagraphs(text) {
  const t = text.replace(/\r\n?/g, '\n');
  let parts = t.split(/\n\s*\n/);
  if (parts.length < 3) parts = t.split('\n'); // one-line-per-paragraph files
  return parts;
}

// ---------- HTML / XHTML (also used for EPUB chapters) ----------
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dt,dd,figcaption,td,th,div,section,article';

// Pushes the document's text blocks into acc. `wantIds` = element ids (from the table of
// contents) whose paragraph index we need. Returns { found: {id: paragraphIndex}, html }
// where html is the chapter's own markup, sanitized, with data-k="<paragraph>" on each block.
function htmlBlocks(html, acc, wantIds = []) {
  const found = {};
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  if (!body) return { found, html: '' };
  body.querySelectorAll('script,style,noscript,svg,math').forEach((n) => n.remove());
  body.querySelectorAll('br').forEach((n) => n.replaceWith(' '));
  // Footnote reference markers ("word¹") just add noise when flashed.
  body.querySelectorAll('sup a, a[epub\\:type="noteref"]').forEach((n) => n.remove());

  let targets = wantIds.map((id) => ({ id, el: doc.getElementById(id) })).filter((t) => t.el);
  const leaves = [...body.querySelectorAll(BLOCKS)].filter((el) => !el.querySelector(BLOCKS));
  if (!leaves.length) {
    const ps = textToParagraphs(body.textContent || '');
    body.replaceChildren(...ps.map((t) => {
      const p = doc.createElement('p');
      p.textContent = t;
      const k = acc.push(t);
      if (k >= 0) p.dataset.k = k;
      return p;
    }));
    return { found, html: sanitize(body) };
  }
  for (const leaf of leaves) {
    if (targets.length) {
      targets = targets.filter((t) => {
        const hit = t.el === leaf || t.el.contains(leaf) || leaf.contains(t.el) ||
          (t.el.compareDocumentPosition(leaf) & Node.DOCUMENT_POSITION_FOLLOWING);
        if (hit) found[t.id] = acc.length;
        return !hit;
      });
    }
    const k = acc.push(leaf.textContent, /^H[1-6]$/.test(leaf.tagName));
    if (k >= 0) leaf.setAttribute('data-k', k);
  }
  for (const t of targets) found[t.id] = acc.length; // anchor after the last block
  return { found, html: sanitize(body) };
}

// Only harmless, layout-relevant markup survives: no scripts, links, media or event handlers.
const DROP = 'img,picture,video,audio,iframe,object,embed,canvas,form,input,button,select,textarea,link,meta,base,template';
const KEEP_ATTRS = new Set(['class', 'lang', 'dir', 'data-k', 'style']);
function sanitize(body) {
  body.querySelectorAll(DROP).forEach((n) => n.remove());
  for (const a of body.querySelectorAll('a')) {         // links become plain text
    const s = body.ownerDocument.createElement('span');
    s.className = a.className;
    s.append(...a.childNodes);
    a.replaceWith(s);
  }
  for (const el of body.querySelectorAll('*')) {
    for (const { name } of [...el.attributes]) if (!KEEP_ATTRS.has(name)) el.removeAttribute(name);
    if (el.hasAttribute('style')) {
      const css = safeDecls(el.style);
      if (css) el.setAttribute('style', css); else el.removeAttribute('style');
    }
  }
  return body.innerHTML;
}

// The book's CSS, reduced to typography (alignment, italics, indents, small caps, spacing)
// and scoped to .qr-book. Fonts, colors and page sizes stay ours so light/dark still work.
const SAFE_PROPS = ['text-align', 'text-indent', 'font-style', 'font-weight', 'font-variant', 'font-variant-caps',
  'text-transform', 'letter-spacing', 'font-size', 'vertical-align', 'margin-top', 'margin-bottom',
  'margin-left', 'margin-right', 'padding-left', 'text-decoration'];
function safeDecls(style) {
  const out = [];
  for (const prop of SAFE_PROPS) {
    const v = style.getPropertyValue(prop).trim();
    if (!v || /url\(|expression|var\(/i.test(v)) continue;
    if (prop === 'font-size') {                      // relative sizes only, within reason
      const m = v.match(/^([\d.]+)(em|rem|%)$/);
      if (!m) { if (!/^(smaller|larger|small|medium|large|x-large|x-small)$/.test(v)) continue; }
      else { const em = m[2] === '%' ? +m[1] / 100 : +m[1]; if (em < 0.6 || em > 2.6) continue; }
    }
    if (/^(margin|padding)/.test(prop) && !/^(-?[\d.]+(em|rem|%)|0|auto)$/.test(v)) continue;
    if (prop === 'text-indent' && !/^(-?[\d.]+(em|rem|%)|0)$/.test(v)) continue;
    out.push(`${prop}: ${v}`);
  }
  return out.join('; ');
}

function scopeCss(cssText) {
  let sheet;
  try { sheet = new CSSStyleSheet(); sheet.replaceSync(cssText.replace(/@import[^;]+;/g, '')); } catch { return ''; }
  const out = [];
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue;  // skip @media/@font-face/@page
    const decls = safeDecls(rule.style);
    if (!decls) continue;
    const sel = rule.selectorText.split(',').map((s) => {
      const t = s.trim().replace(/^(html|body)\b\s*/i, '').replace(/^(html|body)\b\s*/i, '');
      return t ? `.qr-book ${t}` : '.qr-book';
    }).join(', ');
    out.push(`${sel} { ${decls} }`);
  }
  return out.join('\n');
}

function titleFromHtml(html) {
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m ? m[1].trim() : '';
}

// ---------- EPUB ----------
async function parseEpub(buf, fallbackTitle) {
  const { default: JSZip } = await import(JSZIP_URL);
  const zip = await JSZip.loadAsync(buf);
  const readZip = async (path) => { const f = path && zip.file(path); return f ? f.async('string') : null; };

  const containerXml = await readZip('META-INF/container.xml');
  if (!containerXml) throw new Error('This does not look like a valid EPUB (missing container.xml).');
  const opfPath = byTag(xml(containerXml), 'rootfile')[0]?.getAttribute('full-path');
  const opfText = await readZip(opfPath);
  if (!opfText) throw new Error('EPUB package file not found.');

  const opf = xml(opfText);
  const base = dirOf(opfPath);
  const title = byTag(opf, 'title')[0]?.textContent?.trim() || fallbackTitle;
  const author = byTag(opf, 'creator')[0]?.textContent?.replace(/\s+/g, ' ').trim() || '';

  const manifest = {};
  for (const it of byTag(opf, 'item')) {
    manifest[it.getAttribute('id')] = {
      path: resolvePath(base, safeDecode(it.getAttribute('href') || '')),
      props: it.getAttribute('properties') || '',
    };
  }

  // Table of contents + "where the story starts", as zip-path#fragment links.
  const { toc, start } = await readToc(opf, manifest, base, readZip);

  // Which fragments do we need to locate inside each spine file?
  const wanted = {};
  for (const link of [...toc.map((t) => t.href), start].filter(Boolean)) {
    const [path, frag] = link.split('#');
    if (frag) (wanted[path] ||= new Set()).add(frag);
  }

  const acc = makeAcc();
  const chapterHtml = [];
  const linkPara = {}; // 'path' or 'path#frag' -> paragraph index
  for (const ref of byTag(opf, 'itemref')) {
    if (ref.getAttribute('linear') === 'no') continue;
    const item = manifest[ref.getAttribute('idref')];
    const html = item && (await readZip(item.path));
    if (html == null) continue;
    linkPara[item.path] = acc.length;
    const { found, html: clean } = htmlBlocks(html, acc, [...(wanted[item.path] || [])]);
    chapterHtml.push(clean);
    for (const [id, idx] of Object.entries(found)) linkPara[`${item.path}#${id}`] = idx;
  }

  const { paragraphs, heads } = acc.result();
  if (!paragraphs.length) {
    throw new Error('No text found. The EPUB may be DRM-protected (bought from a store that locks files).');
  }
  const clamp = (i) => Math.min(i, paragraphs.length - 1);
  const lookup = (href) => (href in linkPara ? linkPara[href] : linkPara[href.split('#')[0]]);

  const chapters = [];
  const seen = new Set();
  for (const t of toc) {
    const para = lookup(t.href);
    if (para == null || !t.title) continue;
    const key = `${para}|${t.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    chapters.push({ title: t.title.slice(0, 100), para: clamp(para), depth: t.depth });
  }
  let startPara = start != null ? lookup(start) : null;
  if (startPara != null) startPara = clamp(startPara);
  if (!startPara) startPara = null; // 0 or unknown -> let the heuristic try

  let css = '';
  for (const it of Object.values(manifest)) {
    if (/\.css$/i.test(it.path)) css += scopeCss((await readZip(it.path)) || '') + '\n';
  }
  return { title, author, paragraphs, heads, chapters, startPara, html: chapterHtml, css };
}

async function readToc(opf, manifest, base, readZip) {
  const toc = [];
  let start = null;

  // EPUB 3: the navigation document.
  const navItem = Object.values(manifest).find((m) => /\bnav\b/.test(m.props));
  const navHtml = navItem && (await readZip(navItem.path));
  if (navHtml) {
    const doc = new DOMParser().parseFromString(navHtml, 'text/html');
    const navDir = dirOf(navItem.path);
    const tocNav = doc.querySelector('nav[epub\\:type~="toc"]') || doc.querySelector('nav');
    for (const a of tocNav ? tocNav.querySelectorAll('a[href]') : []) {
      let depth = -1;
      for (let n = a; n && n !== tocNav; n = n.parentElement) if (n.tagName === 'OL' || n.tagName === 'UL') depth++;
      toc.push({ title: a.textContent.replace(/\s+/g, ' ').trim(), href: resolveHref(navDir, a.getAttribute('href')), depth: Math.max(0, depth) });
    }
    const body = doc.querySelector('nav[epub\\:type~="landmarks"] a[epub\\:type~="bodymatter"]');
    if (body) start = resolveHref(navDir, body.getAttribute('href'));
  }

  // EPUB 2: the NCX file.
  if (!toc.length) {
    const spine = byTag(opf, 'spine')[0];
    const ncxItem = manifest[spine?.getAttribute('toc')] || Object.values(manifest).find((m) => m.path.endsWith('.ncx'));
    const ncxText = ncxItem && (await readZip(ncxItem.path));
    if (ncxText) {
      const ncx = xml(ncxText);
      const ncxDir = dirOf(ncxItem.path);
      for (const np of byTag(ncx, 'navPoint')) {
        let depth = -1;
        for (let n = np; n; n = n.parentElement) if (n.localName === 'navPoint') depth++;
        const label = [...np.children].find((c) => c.localName === 'navLabel')?.textContent || '';
        const src = [...np.children].find((c) => c.localName === 'content')?.getAttribute('src');
        if (src) toc.push({ title: label.replace(/\s+/g, ' ').trim(), href: resolveHref(ncxDir, src), depth });
      }
    }
  }

  // EPUB 2 guide: <reference type="text"> marks where the body starts.
  if (!start) {
    const ref = byTag(opf, 'reference').find((r) => /^(text|bodymatter|start)$/i.test(r.getAttribute('type') || ''));
    if (ref) start = resolveHref(base, ref.getAttribute('href'));
  }
  return { toc, start };
}

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const byTag = (doc, tag) => [...doc.getElementsByTagNameNS('*', tag)];
const dirOf = (path) => (path && path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '');

function resolveHref(dir, href) {
  const [p, frag] = (href || '').split('#');
  const path = p ? resolvePath(dir, safeDecode(p)) : '';
  return frag ? `${path}#${safeDecode(frag)}` : path;
}

function resolvePath(base, rel) {
  const out = [];
  for (const p of (base + rel).split('/')) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

// ---------- PDF ----------
async function parsePdf(buf, fallbackTitle, onProgress) {
  const pdfjs = await import(PDFJS_URL);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;

  let title = fallbackTitle;
  try {
    const meta = await pdf.getMetadata();
    const t = meta?.info?.Title?.trim();
    // Many PDFs carry junk titles from whatever exported them.
    if (t && t.length > 2 && !/^(about:|untitled|microsoft word|document\d*$|.*\.(docx?|pdf|indd)$)/i.test(t)) title = t;
  } catch { /* metadata is optional */ }

  const acc = makeAcc();
  const pageStart = []; // page index -> first paragraph index on that page
  let carry = '';       // paragraph that may continue onto the next page
  let totalChars = 0;

  for (let n = 1; n <= pdf.numPages; n++) {
    onProgress(`Reading page ${n} of ${pdf.numPages}…`);
    pageStart[n - 1] = acc.length + (carry ? 1 : 0);
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const lines = itemsToLines(content.items);
    totalChars += lines.reduce((a, l) => a + l.text.length, 0);
    if (!lines.length) continue;

    const widths = lines.map((l) => l.width).sort((a, b) => a - b);
    const fullWidth = widths[Math.floor(widths.length * 0.8)] || 1;
    const gaps = [];
    for (let i = 1; i < lines.length; i++) gaps.push(Math.abs(lines[i - 1].y - lines[i].y));
    const lineGap = gaps.length ? gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0;

    let para = carry;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*\d{1,4}\s*$/.test(line.text)) continue; // bare page numbers
      para = joinLine(para, line.text);
      const next = lines[i + 1];
      const bigGap = next && lineGap && Math.abs(line.y - next.y) > lineGap * 1.45;
      const shortEnd = line.width < fullWidth * 0.8 && /[.!?:"”’)]$/.test(line.text.trim());
      const sizeChange = next && Math.abs(next.h - line.h) > Math.min(next.h, line.h) * 0.2; // heading <-> body
      if (bigGap || shortEnd || sizeChange) { acc.push(para); para = ''; }
    }
    // Keep an unfinished sentence open across the page break.
    if (para && !/[.!?"”’]$/.test(para.trim())) carry = para;
    else { acc.push(para); carry = ''; }
    page.cleanup();
  }
  acc.push(carry);

  if (totalChars < pdf.numPages * 40) {
    throw new Error('This PDF looks scanned (pictures of pages, no text layer). OCR support is the next step; for now try an EPUB or a text PDF.');
  }

  const { paragraphs, heads } = acc.result();
  const chapters = [];
  try {
    const walk = async (items, depth) => {
      for (const it of items || []) {
        let dest = it.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0] != null) {
          const pageIdx = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
          if (pageStart[pageIdx] != null && it.title) {
            chapters.push({ title: it.title.trim().slice(0, 100), para: Math.min(pageStart[pageIdx], paragraphs.length - 1), depth });
          }
        }
        if (depth < 2) await walk(it.items, depth + 1);
      }
    };
    await walk(await pdf.getOutline(), 0);
  } catch { /* bookmarks are optional */ }

  return { title, paragraphs, heads, chapters, startPara: null };
}

function itemsToLines(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const y = it.transform[5];
    const h = Math.abs(it.transform[3]) || it.height || 10;
    if (!cur || Math.abs(cur.y - y) > h * 0.5) {
      if (cur && cur.text.trim()) lines.push(cur);
      cur = { text: '', y, width: 0, h };
    }
    if (it.str.trim()) cur.h = Math.max(cur.h, h);
    const needsSpace = cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
    cur.text += (needsSpace && it.str ? ' ' : '') + it.str;
    cur.width += it.width || 0;
    if (it.hasEOL) { if (cur.text.trim()) lines.push(cur); cur = null; }
  }
  if (cur && cur.text.trim()) lines.push(cur);
  return lines;
}

function joinLine(para, text) {
  const t = text.trim();
  if (!para) return t;
  // "exam-" + "ple" -> "example" (end-of-line hyphenation)
  if (/[a-z]-$/.test(para) && /^[a-z]/.test(t)) return para.slice(0, -1) + t;
  return para + ' ' + t;
}
