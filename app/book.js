// Shared page model + renderer. The designer and the print export both draw pages with this file,
// so what you see while designing is exactly what goes to Lulu. All geometry is in inches,
// measured on the bleed box (0,0 is the top-left corner of the 11.25 x 8.75 in PDF page).
const Book = (() => {
  const LAYOUTS = {
    full:   { n: 1, label: 'Full page' },
    single: { n: 1, rows: [1], label: 'Single' },
    two:    { n: 2, rows: [2], label: 'Two across' },
    stack:  { n: 2, rows: [1, 1], label: 'Two stacked' },
    three:  { n: 3, rows: [3], label: 'Three across' },
    oneTwo: { n: 3, rows: [1, 2], label: 'One over two' },
    twoOne: { n: 3, rows: [2, 1], label: 'Two over one' },
    bigLeft:  { n: 3, cols: [1, 2], label: 'Big left, two stacked' },
    bigRight: { n: 3, cols: [2, 1], label: 'Two stacked, big right' },
    four:   { n: 4, rows: [2, 2], label: 'Grid of four' },
    bigLeft3:  { n: 4, cols: [1, 3], label: 'Big left, three stacked' },
    bigRight3: { n: 4, cols: [3, 1], label: 'Three stacked, big right' },
    five:   { n: 5, rows: [2, 3], label: 'Two over three' },
    six:    { n: 6, rows: [3, 3], label: 'Grid of six' },
  };
  const DEFAULT_LAYOUT = { 1: 'single', 2: 'two', 3: 'oneTwo', 4: 'four', 5: 'five', 6: 'six' };
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                  'September', 'October', 'November', 'December'];
  const CAPTION_BAND = 0.5;  // room under each photo for the date + description
  const GAP_X = 0.22, GAP_Y = 0.22;
  const INK = '#1d1d1f', MUTE = '#8e8e93', HAIR = '#dedede';

  // Each book's files are served under /p/<book>/; the page address names the book (?project=...).
  const PROJECT = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('project') || '' : '';
  const url = path => `/p/${encodeURIComponent(PROJECT)}${path}`;

  // ---------- specs ----------
  const tableLookup = (table, pages) => table.find(([max]) => pages <= max)[1];
  function pageSpec(spec, total) {
    const p = spec.page, pages = Math.max(total, spec.minPages);
    return { W: p.w, H: p.h, bleed: p.bleed, safety: p.safety, inside: tableLookup(spec.gutterTable, pages) };
  }
  function spineWidth(spec, total) {
    const pages = Math.max(total, spec.minPages), f = spec.spineFormula;
    if (f) return Math.round((pages * f.perPage + f.base) * 1000) / 1000;  // paperback
    const s = tableLookup(spec.spineTable, pages);
    if (s == null) throw new Error('too few pages');
    return s;
  }
  function coverSpec(spec, total) {
    const s = spineWidth(spec, total), W = spec.coverBaseW + s, H = spec.coverH, mid = W / 2;
    const safe = spec.coverSafe, gap = spec.coverSpineSafeGap;
    return {
      W, H, spine: s, mid, wrap: spec.coverWrap, hinge: spec.coverHinge,
      backSafe: { x: safe, y: safe, w: mid - s / 2 - gap - safe, h: H - 2 * safe },
      frontSafe: { x: mid + s / 2 + gap, y: safe, w: W - safe - (mid + s / 2 + gap), h: H - 2 * safe },
    };
  }
  // Safe text area for a page. Page 1 is a right-hand page: binding on its left.
  function safeBox(ps, pageNo) {
    const right = pageNo % 2 === 1;
    const left = ps.bleed + (right ? ps.inside : ps.safety);
    const rightM = ps.bleed + (right ? ps.safety : ps.inside);
    return { x: left, y: ps.bleed + ps.safety, w: ps.W - left - rightM, h: ps.H - 2 * (ps.bleed + ps.safety), right };
  }
  // Where photos go: inside the safe area, leaving room at the bottom for the page number.
  function contentBox(ps, pageNo) {
    const s = safeBox(ps, pageNo);
    return { x: s.x + 0.1, y: s.y + 0.1, w: s.w - 0.2, h: s.h - 0.42, right: s.right };
  }

  // ---------- photos ----------
  function info(ctx, id) {
    const base = ctx.media.get(id);
    if (!base) return null;
    const ov = ctx.project.photos[id] || {};
    return { ...base, caption: ov.caption || '', flip: !!ov.flip,
             date: ov.date !== undefined ? ov.date : base.date,
             precision: ov.precision || base.precision || 'day' };
  }
  function fmtDate(p) {
    if (!p || !p.date) return '';
    const [y, m, d] = p.date.slice(0, 10).split('-').map(Number);
    return p.precision === 'month' ? `${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]} ${d}, ${y}`;
  }
  const ratio = p => p.w / p.h;
  const isLandscape = p => p.w > p.h * 1.05;

  // Crop math shared with export.py: k = inches per source pixel.
  function cropGeom(p, sw, sh, crop) {
    const c = crop || { x: 0.5, y: 0.5, z: 1 };
    const k = Math.max(sw / p.w, sh / p.h) * c.z;
    const dw = p.w * k, dh = p.h * k;
    return { k, dw, dh, ox: (sw - dw) * c.x, oy: (sh - dh) * c.y, ppi: 1 / k };
  }

  // ---------- page geometry ----------
  // Justified rows: every photo in a row shares a height, rows fill the content width,
  // then the whole block scales down to fit the content height and is centred.
  function justified(rows, photos, C) {
    let idx = 0;
    const rowsOut = rows.map(n => {
      const ps = photos.slice(idx, idx + n); idx += n;
      const sumAr = ps.reduce((a, p) => a + ratio(p), 0);
      return { ps, h: (C.w - GAP_X * (n - 1)) / sumAr };
    });
    const fixed = rows.length * CAPTION_BAND + GAP_Y * (rows.length - 1);
    const natural = rowsOut.reduce((a, r) => a + r.h, 0);
    const s = Math.min(1, (C.h - fixed) / natural);
    const total = natural * s + fixed;
    let y = C.y + (C.h - total) / 2;
    const slots = [];
    let i = 0;
    for (const r of rowsOut) {
      const h = r.h * s;
      const widths = r.ps.map(p => ratio(p) * h);
      const rowW = widths.reduce((a, b) => a + b, 0) + GAP_X * (r.ps.length - 1);
      let x = C.x + (C.w - rowW) / 2;
      r.ps.forEach((p, j) => { slots.push({ i: i++, x, y, w: widths[j], h }); x += widths[j] + GAP_X; });
      y += h + CAPTION_BAND + GAP_Y;
    }
    return slots;
  }

  // Justified columns: every photo in a column shares a width, and the widths are solved so all
  // columns end at the same height (caption bands included), filling the content width.
  // Slots are numbered down the first column, then the next.
  function justifiedCols(cols, photos, C) {
    let idx = 0;
    const colsOut = cols.map(n => {
      const ps = photos.slice(idx, idx + n); idx += n;
      return { ps, S: ps.reduce((a, p) => a + 1 / ratio(p), 0), f: n * CAPTION_BAND + (n - 1) * GAP_Y };
    });
    const avail = C.w - GAP_X * (cols.length - 1);
    // sum over columns of (Hc - f) / S = avail, solved for the shared column height Hc
    const Hc = Math.min(C.h, (avail + colsOut.reduce((a, c) => a + c.f / c.S, 0)) / colsOut.reduce((a, c) => a + 1 / c.S, 0));
    const widths = colsOut.map(c => (Hc - c.f) / c.S);
    const totalW = widths.reduce((a, b) => a + b, 0) + GAP_X * (cols.length - 1);
    let x = C.x + (C.w - totalW) / 2;
    const y0 = C.y + (C.h - Hc) / 2, slots = [];
    let i = 0;
    colsOut.forEach((c, j) => {
      const w = widths[j];
      let y = y0;
      for (const p of c.ps) { const h = w / ratio(p); slots.push({ i: i++, x, y, w, h }); y += h + CAPTION_BAND + GAP_Y; }
      x += w + GAP_X;
    });
    return slots;
  }
  const arrange = (layout, photos, C) =>
    LAYOUTS[layout].cols ? justifiedCols(LAYOUTS[layout].cols, photos, C) : justified(LAYOUTS[layout].rows, photos, C);

  // Chapter opener geometry. The outside half holds a big circle (or an optional round photo), the
  // inside half the number and title, and a month-by-month timeline runs along the bottom.
  function chapterGeom(ps, pageNo) {
    const C = contentBox(ps, pageNo), lineY = C.y + C.h - 0.5;
    const O = { x: C.right ? C.x + C.w * 0.5 : C.x, w: C.w * 0.5 };
    const R = Math.min(O.w * 0.47, (lineY - 0.45 - C.y) / 2);
    const cx = O.x + O.w / 2, cy = C.y + (lineY - 0.45 - C.y) / 2;
    const T = { x: C.right ? C.x + 0.3 : C.x + C.w * 0.5 + 0.35, w: C.w * 0.5 - 0.65 };
    return { C, R, cx, cy, T, lineY };
  }
  function chapterPhotoBox(ps, pageNo) {
    const g = chapterGeom(ps, pageNo);
    return { x: g.cx - g.R, y: g.cy - g.R, w: 2 * g.R, h: 2 * g.R };
  }

  function photoSlots(ctx, page, pageNo) {
    const ps = pageSpec(ctx.spec, ctx.total);
    const photos = (page.slots || []).map(s => info(ctx, s.photo)).filter(Boolean);
    if (!photos.length) return [];
    if (page.type === 'chapter') return [{ i: 0, ...chapterPhotoBox(ps, pageNo), round: true }];
    const layout = LAYOUTS[page.layout] && LAYOUTS[page.layout].n === photos.length
      ? page.layout : DEFAULT_LAYOUT[photos.length];
    if (layout === 'full') return [{ i: 0, x: 0, y: 0, w: ps.W, h: ps.H, full: true }];
    return arrange(layout, photos, contentBox(ps, pageNo));
  }

  // Share of the content area covered by photos (used by the auto-draft).
  function fill(ctx, layout, photos) {
    if (layout === 'full') return 1;
    const ps = pageSpec(ctx.spec, ctx.total), C = contentBox(ps, 4);
    return arrange(layout, photos, C).reduce((a, s) => a + s.w * s.h, 0) / (C.w * C.h);
  }

  // ---------- DOM helpers ----------
  function h(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function place(n, r, W, H) {
    n.style.left = (r.x / W * 100) + '%'; n.style.top = (r.y / H * 100) + '%';
    n.style.width = (r.w / W * 100) + '%'; n.style.height = (r.h / H * 100) + '%';
    return n;
  }
  const fs = (pt, W) => (pt / 72 / W * 100) + 'cqw';
  const inch = (v, W) => (v / W * 100) + 'cqw';

  function textBlock(cls, text, r, W, H, pt, extra, field) {
    const n = place(h('div', 'tx ' + cls, text), r, W, H);
    if (field) { n.dataset.field = field; n.classList.add('editable'); }
    n.style.fontSize = fs(pt, W);
    Object.assign(n.style, extra || {});
    return n;
  }

  // Simple stable hash, so export.py can cache rendered crops by name.
  function hash(s) {
    let a = 2166136261;
    for (let i = 0; i < s.length; i++) { a ^= s.charCodeAt(i); a = Math.imul(a, 16777619); }
    return (a >>> 0).toString(36);
  }

  // A photo inside a slot. mode: edit (previews), thumb (thumbs), measure/final (print export).
  function photoNode(ctx, p, slot, crop, W, H, opts, overlay) {
    const box = place(h('div', 'slot'), slot, W, H);
    box.dataset.w = slot.w; box.dataset.h = slot.h; box.dataset.photo = p.id;
    const job = { photo: p.id, w: +slot.w.toFixed(4), h: +slot.h.toFixed(4),
                  crop: crop || { x: 0.5, y: 0.5, z: 1 }, overlay: !!overlay };
    if (p.flip) job.flip = true;  // only when set, so existing print-cache keys stay valid
    job.key = hash(JSON.stringify(job));
    const img = h('img');
    img.draggable = false;
    if (opts.mode === 'final') {
      img.src = url(`/print-cache/${job.key}-q${opts.quality || 92}.jpg`);
      Object.assign(img.style, { left: 0, top: 0, width: '100%', height: '100%' });
    } else {
      const g = cropGeom(p, slot.w, slot.h, crop);
      img.src = url((opts.mode === 'thumb' ? '/thumbs/' : '/previews/') + p.id + '.jpg');
      Object.assign(img.style, { left: (g.ox / slot.w * 100) + '%', top: (g.oy / slot.h * 100) + '%',
        width: (g.dw / slot.w * 100) + '%', height: (g.dh / slot.h * 100) + '%' });
      if (p.flip) img.style.transform = 'scaleX(-1)';  // mirrored in place; export.py flips before cropping
      if (overlay) box.appendChild(h('div', 'scrim'));
    }
    box.prepend(img);
    if (opts.jobs) opts.jobs.push(job);
    return box;
  }

  // ---------- page decoration ----------
  // Pale background tints and soft circles, coloured by the chapter's season. Every colour is solid
  // (no opacity) because Lulu rejects transparency; the circles are drawn behind photos and text.
  const PALETTES = {
    winter: { bg: '#f3f6f9', dots: ['#e2eaf2', '#d7e2ee', '#e9eef4'], ink: '#b9cbe0' },
    spring: { bg: '#f5f8f1', dots: ['#e2ecd9', '#f2e1e4', '#e8efe0'], ink: '#c3d6b1' },
    summer: { bg: '#fbf8ef', dots: ['#f5e9cc', '#f3ddd0', '#eeedd9'], ink: '#e4cd95' },
    fall:   { bg: '#faf4ee', dots: ['#f0dfcd', '#ebd6c9', '#f3e6d6'], ink: '#dfbd9c' },
    rose:   { bg: '#faf5f5', dots: ['#f1dfe0', '#ece3ee', '#f4e8e4'], ink: '#e2bcc0' },
    sea:    { bg: '#f2f7f6', dots: ['#dcebe8', '#e2e8f2', '#e7efea'], ink: '#b3d3cc' },
  };
  const OTHER = ['rose', 'sea', 'summer', 'spring'];
  const DECOR = { none: 'Plain white', tint: 'Soft tint', bubbles: 'Bubbles', both: 'Tint + bubbles' };
  function paletteFor(ctx, page) {
    const pages = ctx.project.pages;
    let i = pages.indexOf(page);
    if (i < 0) i = pages.length;  // the closing page sits after everything else
    let k = 0, title = '';
    for (let j = i; j >= 0; j--) if (pages[j] && pages[j].type === 'chapter') { title = pages[j].title || ''; k = pages.slice(0, j).filter(q => q.type === 'chapter').length; break; }
    const season = (title.toLowerCase().match(/winter|spring|summer|fall|autumn/) || [])[0];
    return PALETTES[season === 'autumn' ? 'fall' : season] || PALETTES[OTHER[k % OTHER.length]];
  }
  function rng(seed) {  // mulberry32: the same page always gets the same circles
    let a = parseInt(hash(seed), 36) >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // One or two clusters, each a large circle spilling off a corner or edge plus a few small ones beside it.
  function bubbles(page, W, H, pal) {
    const r = rng(page.id + ':' + (page.decorSeed || 0)), out = [];
    const spots = [[0, 0], [W, 0], [0, H], [W, H], [W / 2, 0], [W / 2, H], [0, H / 2], [W, H / 2]];
    const n = r() < 0.55 ? 1 : 2, first = Math.floor(r() * spots.length);
    for (let c = 0; c < n; c++) {
      const [sx, sy] = spots[(first + c * (3 + Math.floor(r() * 3))) % spots.length];
      const big = 1.3 + r() * 1.5;
      const cx = sx + (sx === 0 ? 1 : sx === W ? -1 : (r() - 0.5) * 2) * big * (0.15 + r() * 0.35);
      const cy = sy + (sy === 0 ? 1 : sy === H ? -1 : (r() - 0.5) * 2) * big * (0.15 + r() * 0.35);
      out.push({ cx, cy, r: big, fill: pal.dots[Math.floor(r() * pal.dots.length)], kind: r() < 0.7 ? 'soap' : 'dot' });
      const smalls = 2 + Math.floor(r() * 3);
      for (let s = 0; s < smalls; s++) {
        const ang = r() * Math.PI * 2, dist = big * (1.05 + r() * 0.6);
        const rad = 0.2 + r() * 0.4, k = r();
        out.push({ cx: cx + Math.cos(ang) * dist, cy: cy + Math.sin(ang) * dist, r: rad,
                   fill: pal.dots[Math.floor(r() * pal.dots.length)], kind: rad > 0.3 && k < 0.5 ? 'soap' : k < 0.8 ? 'ring' : 'dot' });
      }
    }
    return out;
  }
  const svgEl = (tag, attrs) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, typeof v === 'number' ? v.toFixed(3) : v);
    return n;
  };
  // Blend two #rrggbb colours (t = 0 gives a, 1 gives b). Used instead of opacity, which Lulu rejects.
  function mix(a, b, t) {
    const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
    return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  // One bubble. soap: pale body, darker rim, white highlight arc and glint. ring: outline only. dot: solid.
  function bubble(svg, b, pal) {
    const { cx, cy, r } = b;
    if (b.kind === 'dot') { svg.appendChild(svgEl('circle', { cx, cy, r, fill: b.fill })); return; }
    const rim = mix(b.fill, pal.ink, 0.55), w = Math.max(0.012, r * 0.045);
    if (b.kind === 'ring') {
      svg.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', stroke: rim, 'stroke-width': w * 1.2 }));
      return;
    }
    svg.appendChild(svgEl('circle', { cx, cy, r, fill: mix(b.fill, '#ffffff', 0.35), stroke: rim, 'stroke-width': w }));
    // a crescent of reflected light inside the rim, upper left, and a small glint beside it
    const a0 = 200 * Math.PI / 180, a1 = 255 * Math.PI / 180, rr = r * 0.74;
    const pt = a => `${(cx + Math.cos(a) * rr).toFixed(3)} ${(cy + Math.sin(a) * rr).toFixed(3)}`;
    svg.appendChild(svgEl('path', { d: `M ${pt(a0)} A ${rr.toFixed(3)} ${rr.toFixed(3)} 0 0 1 ${pt(a1)}`, fill: 'none',
      stroke: '#ffffff', 'stroke-width': Math.max(0.02, r * 0.09), 'stroke-linecap': 'round' }));
    svg.appendChild(svgEl('circle', { cx: cx + Math.cos(275 * Math.PI / 180) * rr, cy: cy + Math.sin(275 * Math.PI / 180) * rr,
      r: Math.max(0.012, r * 0.045), fill: '#ffffff' }));
    // a faint second rim gives the film some thickness
    svg.appendChild(svgEl('circle', { cx, cy, r: r * 0.93, fill: 'none', stroke: mix(b.fill, '#ffffff', 0.6), 'stroke-width': w * 0.8 }));
  }
  // Returns the page's palette when it is decorated, so the page number can match it.
  function decorate(ctx, page, root, W, H) {
    const mode = ctx.project.book.decor || 'none';
    if (mode === 'none' || page.pad || page.decor === 'plain') return null;
    if (page.type === 'photos' && page.layout === 'full') return null;  // the photo covers the whole page
    const pal = paletteFor(ctx, page);
    if (mode === 'tint' || mode === 'both') root.style.background = pal.bg;
    if ((mode === 'bubbles' || mode === 'both') && page.type !== 'chapter') {  // openers draw their own
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('class', 'decor');
      for (const b of bubbles(page, W, H, pal)) bubble(svg, b, pal);
      root.appendChild(svg);
    }
    return pal;
  }
  // Page number set in a small circle, with two tiny dots trailing towards the middle of the page.
  function dotFolio(root, pageNo, S, W, H, pal) {
    const R = 0.17, cx = S.right ? S.x + S.w - R : S.x + R, cy = S.y + S.h - R, dir = S.right ? -1 : 1;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'decor' });
    svg.appendChild(svgEl('circle', { cx, cy, r: R, fill: pal.dots[1] }));
    svg.appendChild(svgEl('circle', { cx: cx + dir * (R + 0.13), cy: cy - 0.05, r: 0.05, fill: pal.dots[0] }));
    svg.appendChild(svgEl('circle', { cx: cx + dir * (R + 0.26), cy: cy + 0.03, r: 0.032, fill: pal.dots[2] }));
    root.appendChild(svg);
    const n = textBlock('folio dot', String(pageNo), { x: cx - R, y: cy - R, w: 2 * R, h: 2 * R }, W, H, 7.5);
    root.appendChild(n);
  }

  // ---------- pages ----------
  function chapterPages(ctx) {
    return ctx.project.pages.map((p, i) => ({ p, no: i + 1 })).filter(x => x.p.type === 'chapter');
  }
  // Photos in the chapter that starts at pages[idx].
  function chapterPhotos(ctx, idx) {
    const pages = ctx.project.pages, out = [];
    for (let i = idx + 1; i < pages.length && pages[i].type !== 'chapter'; i++)
      for (const s of pages[i].slots || []) { const p = info(ctx, s.photo); if (p) out.push(p); }
    return out;
  }
  // Captions that read well as a quote, best first: medium length, full-page photos first.
  function chapterQuotes(ctx, idx) {
    const pages = ctx.project.pages, out = [];
    for (let i = idx + 1; i < pages.length && pages[i].type !== 'chapter'; i++)
      for (const s of pages[i].slots || []) {
        const p = info(ctx, s.photo);
        if (p && p.caption && p.caption.length >= 12 && p.caption.length <= 110)
          out.push({ text: p.caption, date: fmtDate(p), score: (pages[i].layout === 'full' ? 2 : 0) + (p.caption.length >= 25 ? 1 : 0) });
      }
    return out.sort((a, b) => b.score - a.score);
  }
  function chapterQuote(ctx, page, idx) {
    if (page.quote === '') return null;                     // turned off
    if (page.quote) return { text: page.quote, date: '' };  // typed in
    const q = chapterQuotes(ctx, idx);
    return q.length ? q[(page.quoteSeed || 0) % q.length] : null;
  }

  function chapterOpener(ctx, page, pageNo, opts, W, H) {
    const ps = pageSpec(ctx.spec, ctx.total), { C, R, cx, cy, T, lineY } = chapterGeom(ps, pageNo);
    const idx = ctx.project.pages.indexOf(page), pal = paletteFor(ctx, page), plain = page.decor === 'plain';
    const frag = document.createDocumentFragment();
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'decor' });
    frag.appendChild(svg);
    const out = C.right ? 1 : -1;  // towards the outside edge
    const r = rng(page.id + ':' + (page.decorSeed || 0));
    const slot = photoSlots(ctx, page, pageNo)[0];

    if (!plain) {
      // the big circle, a companion bubble spilling towards the outside edge, and a scatter of small ones
      bubble(svg, { cx: cx + out * R * (0.95 + r() * 0.2), cy: cy - R * (0.62 + r() * 0.25), r: R * (0.42 + r() * 0.1), fill: pal.dots[1], kind: 'soap' }, pal);
      if (!slot) svg.appendChild(svgEl('circle', { cx, cy, r: R, fill: pal.dots[0] }));
      bubble(svg, { cx: cx - out * R * (0.82 + r() * 0.12), cy: cy + R * (0.72 + r() * 0.12), r: R * (0.2 + r() * 0.05), fill: pal.dots[2], kind: 'soap' }, pal);
      for (let k = 0; k < 7; k++) {
        const ang = r() * Math.PI * 2, d = R * (1.15 + r() * 0.5);
        bubble(svg, { cx: cx + Math.cos(ang) * d, cy: cy + Math.sin(ang) * d, r: 0.05 + r() * 0.16,
          fill: pal.dots[k % pal.dots.length], kind: ['ring', 'dot', 'soap'][k % 3] }, pal);
      }
    }
    if (slot) {
      const s = page.slots[0], node = photoNode(ctx, info(ctx, s.photo), slot, s.crop, W, H, opts, false);
      node.classList.add('round'); node.dataset.slot = 0;
      frag.appendChild(node);
    } else {
      const q = chapterQuote(ctx, page, idx);
      if (q) {
        const box = place(h('div', 'tx quote editable'), { x: cx - R * 0.68, y: cy - R * 0.6, w: R * 1.36, h: R * 1.2 }, W, H);
        box.dataset.field = 'quote';
        box.appendChild(Object.assign(h('div', 'qtext', q.text), { style: `font-size:${fs(q.text.length > 70 ? 13 : 15, W)}` }));
        if (q.date) box.appendChild(Object.assign(h('div', 'date', q.date), { style: `font-size:${fs(6.5, W)}` }));
        frag.appendChild(box);
      }
    }

    // inside half: big pale number, dates and count, title, a short row of dots
    const no = chapterPages(ctx).findIndex(c => c.p === page) + 1, top = cy - 1.75;
    const num = textBlock('chapter-no', String(no).padStart(2, '0'), { x: T.x - 0.05, y: top, w: T.w, h: 1.9 }, W, H, 120);
    num.style.color = plain ? '#d1d1d6' : pal.ink;
    frag.appendChild(num);
    const photos = chapterPhotos(ctx, idx), n = photos.length;
    frag.appendChild(textBlock('kicker', [chapterRange(ctx, idx), n ? `${n} photo${n === 1 ? '' : 's'}` : ''].filter(Boolean).join('  ·  '),
      { x: T.x, y: top + 2.0, w: T.w, h: 0.3 }, W, H, 8));
    frag.appendChild(textBlock('chapter', page.title || 'Untitled chapter', { x: T.x, y: top + 2.35, w: T.w, h: 1.0 }, W, H, 32, null, 'chapter'));
    if (!plain) [pal.ink, pal.dots[1], pal.dots[0], pal.dots[2]].forEach((f, k) =>
      svg.appendChild(svgEl('circle', { cx: T.x + 0.07 + k * 0.24, cy: top + 3.55, r: k ? 0.055 : 0.07, fill: f })));

    // timeline: one dot per month, sized by how many photos it has
    const months = new Map();
    for (const p of photos) if (p.date) { const m = p.date.slice(0, 7); months.set(m, (months.get(m) || 0) + 1); }
    const keys = [...months.keys()].sort();
    if (keys.length) {
      const x0 = C.x + 0.3, x1 = C.x + C.w - 0.3, max = Math.max(...months.values());
      svg.appendChild(svgEl('rect', { x: x0, y: lineY - 0.004, width: x1 - x0, height: 0.008, fill: plain ? HAIR : pal.dots[1] }));
      keys.forEach((m, k) => {
        const x = keys.length === 1 ? (x0 + x1) / 2 : x0 + 0.25 + k * (x1 - x0 - 0.5) / (keys.length - 1);
        const c = months.get(m), [y, mo] = m.split('-').map(Number);
        svg.appendChild(svgEl('circle', { cx: x, cy: lineY, r: 0.045 + 0.11 * Math.sqrt(c / max), fill: plain ? '#c7c7cc' : pal.ink }));
        frag.appendChild(textBlock('kicker', `${MONTHS[mo - 1].slice(0, 3)}${k === 0 || mo === 1 ? ' ' + y : ''}`,
          { x: x - 0.6, y: lineY + 0.2, w: 1.2, h: 0.16 }, W, H, 6, { textAlign: 'center' }));
        frag.appendChild(textBlock('kicker', `${c}`, { x: x - 0.6, y: lineY - 0.42, w: 1.2, h: 0.16 }, W, H, 6, { textAlign: 'center' }));
      });
    }
    return frag;
  }

  function chapterRange(ctx, idx) {
    const pages = ctx.project.pages, dates = [];
    for (let i = idx + 1; i < pages.length && pages[i].type !== 'chapter'; i++)
      for (const s of pages[i].slots || []) { const p = info(ctx, s.photo); if (p && p.date) dates.push(p.date); }
    if (!dates.length) return '';
    dates.sort();
    const a = dates[0], b = dates[dates.length - 1];
    const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number);
    if (ya === yb && ma === mb) return `${MONTHS[ma - 1]} ${ya}`;
    if (ya === yb) return `${MONTHS[ma - 1]} — ${MONTHS[mb - 1]} ${yb}`;
    return `${MONTHS[ma - 1]} ${ya} — ${MONTHS[mb - 1]} ${yb}`;
  }

  function renderPage(ctx, page, pageNo, opts) {
    const ps = pageSpec(ctx.spec, ctx.total), W = ps.W, H = ps.H;
    const root = h('div', 'pg' + (pageNo % 2 ? ' recto' : ' verso'));
    root.style.aspectRatio = `${W} / ${H}`;
    root.dataset.page = page.id;
    const C = contentBox(ps, pageNo), S = safeBox(ps, pageNo);
    const book = ctx.project.book;
    let folio = false;
    const pal = decorate(ctx, page, root, W, H);

    if (page.type === 'photos') {
      const slots = photoSlots(ctx, page, pageNo);
      slots.forEach(slot => {
        const s = page.slots[slot.i], p = info(ctx, s.photo);
        const node = photoNode(ctx, p, slot, s.crop, W, H, opts, slot.full);
        node.dataset.slot = slot.i;
        root.appendChild(node);
        const date = fmtDate(p);
        if (slot.full) {
          // caption sits on the photo, bottom corner on the outside edge, inside the safe area
          const w = 4.6, x = S.right ? S.x + S.w - w : S.x;
          const cap = h('div', 'tx cap over');
          place(cap, { x, y: S.y, w, h: S.h }, W, H);
          cap.style.textAlign = S.right ? 'right' : 'left';
          cap.dataset.slot = slot.i;
          if (p.caption) cap.appendChild(Object.assign(h('div', 'desc', p.caption), { style: `font-size:${fs(13, W)}` }));
          if (date) cap.appendChild(Object.assign(h('div', 'date', date), { style: `font-size:${fs(7, W)}` }));
          root.appendChild(cap);
        } else {
          const cap = place(h('div', 'tx cap'), { x: slot.x, y: slot.y + slot.h + 0.07, w: Math.max(slot.w, 1.2), h: CAPTION_BAND - 0.07 }, W, H);
          cap.dataset.slot = slot.i;
          if (date) cap.appendChild(Object.assign(h('div', 'date', date), { style: `font-size:${fs(6.5, W)}` }));
          if (p.caption) cap.appendChild(Object.assign(h('div', 'desc', p.caption), { style: `font-size:${fs(8.5, W)}` }));
          else if (opts.mode === 'edit') cap.appendChild(Object.assign(h('div', 'desc ghost', 'Add a description'), { style: `font-size:${fs(8.5, W)}` }));
          root.appendChild(cap);
          folio = true;
        }
      });
    } else if (page.type === 'title') {
      root.appendChild(textBlock('title', book.title, { x: C.x + 0.3, y: 3.2, w: C.w - 0.6, h: 1.1 }, W, H, 46, null, 'title'));
      root.appendChild(textBlock('kicker', book.subtitle, { x: C.x + 0.34, y: 4.45, w: C.w - 0.6, h: 0.4 }, W, H, 10, null, 'subtitle'));
    } else if (page.type === 'contents') {
      root.appendChild(textBlock('kicker', book.contentsHeading || 'Contents', { x: C.x + 0.3, y: C.y + 0.25, w: 4, h: 0.3 }, W, H, 8, null, 'contentsHeading'));
      const chapters = chapterPages(ctx), two = chapters.length > 10;
      const colW = two ? (C.w - 0.9) / 2 : Math.min(C.w - 0.6, 6.2), rowH = 0.42;
      chapters.forEach((c, k) => {
        const col = two && k >= Math.ceil(chapters.length / 2) ? 1 : 0;
        const row = col ? k - Math.ceil(chapters.length / 2) : k;
        const r = { x: C.x + 0.3 + col * (colW + 0.3), y: C.y + 0.85 + row * rowH, w: colW, h: rowH };
        const line = place(h('div', 'tx toc'), r, W, H);
        line.style.fontSize = fs(11, W);
        line.append(h('span', 'name', c.p.title || 'Untitled chapter'), h('span', 'pnum', String(c.no)));
        root.appendChild(line);
      });
      folio = true;
    } else if (page.type === 'dedication') {
      root.appendChild(textBlock('kicker', book.dedicationHeading, { x: C.x + 0.3, y: C.y + 0.25, w: C.w - 0.6, h: 0.3 }, W, H, 8, null, 'dedicationHeading'));
      const lines = 8, gap = 0.55, top = C.y + 1.1;
      for (let k = 0; k < lines; k++) {
        const ln = place(h('div', 'rule'), { x: C.x + 0.3, y: top + k * gap, w: C.w - 0.6, h: 0.01 }, W, H);
        root.appendChild(ln);
      }
      root.appendChild(textBlock('kicker', book.signoff, { x: C.x + 0.3, y: top + lines * gap - 0.1, w: C.w - 0.6, h: 0.3 }, W, H, 8, null, 'signoff'));
    } else if (page.type === 'closing') {
      // a short message centred on the page, with an optional line under it
      const msg = textBlock('closing', closingText(book), { x: C.x + 0.8, y: C.y, w: C.w - 1.6, h: C.h - 0.9 }, W, H, 20, null, 'closingMessage');
      root.appendChild(msg);
      if (book.closingSignoff)
        root.appendChild(textBlock('kicker', book.closingSignoff, { x: C.x + 0.8, y: C.y + C.h - 0.85, w: C.w - 1.6, h: 0.3 }, W, H, 8,
          { textAlign: 'center' }, 'closingSignoff'));
    } else if (page.type === 'chapter') {
      root.appendChild(chapterOpener(ctx, page, pageNo, opts, W, H));
    }

    if (folio && pal) dotFolio(root, pageNo, S, W, H, pal);
    else if (folio) {
      const r = { x: S.right ? S.x + S.w - 1 : S.x, y: S.y + S.h - 0.16, w: 1, h: 0.16 };
      root.appendChild(textBlock('folio', String(pageNo), r, W, H, 7, { textAlign: S.right ? 'right' : 'left' }));
    }
    if (opts.guides) root.appendChild(pageGuides(ps, pageNo, S));
    return root;
  }

  function pageGuides(ps, pageNo, S) {
    const W = ps.W, H = ps.H, g = h('div', 'guides');
    g.appendChild(place(h('div', 'g-trim'), { x: ps.bleed, y: ps.bleed, w: W - 2 * ps.bleed, h: H - 2 * ps.bleed }, W, H));
    g.appendChild(place(h('div', 'g-safe'), S, W, H));
    const gx = S.right ? ps.bleed : S.x + S.w;
    g.appendChild(place(h('div', 'g-gutter'), { x: gx, y: 0, w: S.right ? S.x - ps.bleed : W - ps.bleed - gx, h: H }, W, H));
    return g;
  }

  function renderCover(ctx, opts) {
    const c = coverSpec(ctx.spec, ctx.total), W = c.W, H = c.H, book = ctx.project.book;
    const root = h('div', 'pg cover');
    root.style.aspectRatio = `${W} / ${H}`;
    const front = { x: c.mid + c.spine / 2, y: 0, w: W - (c.mid + c.spine / 2), h: H };
    const cp = info(ctx, book.coverPhoto);
    if (cp) {
      const n = photoNode(ctx, cp, front, book.coverCrop, W, H, opts, true);
      n.dataset.slot = 'cover';
      root.appendChild(n);
    }
    const F = c.frontSafe;
    root.appendChild(textBlock('cover-title', book.title, { x: F.x, y: F.y + F.h - 1.55, w: F.w, h: 1.0 }, W, H, 52, null, 'title'));
    root.appendChild(textBlock('cover-sub', book.subtitle, { x: F.x + 0.04, y: F.y + F.h - 0.42, w: F.w, h: 0.4 }, W, H, 11, null, 'subtitle'));

    const spine = place(h('div', 'spine'), { x: c.mid - c.spine / 2, y: 0, w: c.spine, h: H }, W, H);
    root.appendChild(spine);
    if (c.spine >= 0.5) {
      // reads top-to-bottom, the convention for US bookshelves
      const t = h('div', 'tx spine-text', `${book.title}    ${book.subtitle}`);
      t.style.fontSize = fs(9, W);
      t.style.width = inch(H - 2.5, W);
      t.style.left = ((c.mid) / W * 100) + '%';
      t.style.top = '50%';
      root.appendChild(t);
    }
    // back: a contact-sheet grid of photos from the book, inside the safe area
    const B = c.backSafe;
    const picks = (book.backPhotos || []).map(b => ({ ...b, p: info(ctx, b.photo) })).filter(b => b.p);
    const textH = book.backText ? 0.6 : 0;
    backGrid(picks.length, { x: B.x, y: B.y, w: B.w, h: B.h - textH }).forEach((r, k) => {
      const n = photoNode(ctx, picks[k].p, r, picks[k].crop, W, H, opts, false);
      n.dataset.slot = 'back' + k;
      root.appendChild(n);
    });
    if (book.backText)
      root.appendChild(textBlock('back-text', book.backText, { x: B.x, y: B.y + B.h - 0.36, w: B.w, h: 0.36 }, W, H, 10, null, 'backText'));
    if (opts.guides) {
      const g = h('div', 'guides');
      g.appendChild(place(h('div', 'g-trim'), { x: c.wrap, y: c.wrap, w: W - 2 * c.wrap, h: H - 2 * c.wrap }, W, H));
      g.appendChild(place(h('div', 'g-safe'), c.backSafe, W, H));
      g.appendChild(place(h('div', 'g-safe'), c.frontSafe, W, H));
      if (c.hinge) {  // hardcover only
        g.appendChild(place(h('div', 'g-hinge'), { x: c.mid - c.spine / 2 - c.hinge, y: c.wrap, w: c.hinge, h: H - 2 * c.wrap }, W, H));
        g.appendChild(place(h('div', 'g-hinge'), { x: c.mid + c.spine / 2, y: c.wrap, w: c.hinge, h: H - 2 * c.wrap }, W, H));
      }
      root.appendChild(g);
    }
    return root;
  }

  // Even grid of near-square tiles; a short last row is centred.
  function backGrid(n, A, gap = 0.1) {
    if (!n) return [];
    const cols = Math.max(1, Math.round(Math.sqrt(n * A.w / A.h))), rows = Math.ceil(n / cols);
    const tw = (A.w - gap * (cols - 1)) / cols, th = (A.h - gap * (rows - 1)) / rows;
    return Array.from({ length: n }, (_, k) => {
      const r = Math.floor(k / cols), inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
      const x0 = A.x + (cols - inRow) * (tw + gap) / 2;
      return { x: x0 + (k % cols) * (tw + gap), y: A.y + r * (th + gap), w: tw, h: th };
    });
  }
  // Photos spread evenly through the book (skipping the front cover photo and very small files).
  function autoBack(ctx, n = 12) {
    const seen = new Set([ctx.project.book.coverPhoto]), list = [];
    ctx.project.pages.forEach(p => (p.slots || []).forEach(s => { if (!seen.has(s.photo)) { seen.add(s.photo); list.push(s.photo); } }));
    const good = list.filter(id => { const p = info(ctx, id); return p && p.w * p.h >= 2e6; });
    const src = good.length >= n ? good : list, k = Math.min(n, src.length);
    const out = new Set();
    for (let i = 0; i < k; i++) out.add(src[Math.round(i * (src.length - 1) / Math.max(1, k - 1))]);
    return [...out].map(photo => ({ photo, crop: { x: 0.5, y: 0.5, z: 1 } }));
  }

  // A photo for a chapter opener: the chapter's first full-page photo, else its sharpest one.
  function chapterPick(ctx, idx) {
    const pages = ctx.project.pages, cands = [];
    for (let i = idx + 1; i < pages.length && pages[i].type !== 'chapter'; i++)
      for (const s of pages[i].slots || []) { const p = info(ctx, s.photo); if (p) cands.push({ p, full: pages[i].layout === 'full' }); }
    if (!cands.length) return null;
    const full = cands.find(c => c.full && c.p.w * c.p.h >= 2e6);
    return (full || cands.reduce((a, b) => b.p.w * b.p.h > a.p.w * a.p.h ? b : a)).p.id;
  }

  // ---------- auto-draft ----------
  function seasonOf(date) {
    const [y, m] = date.split('-').map(Number);
    if (m === 12) return { key: `W${y}`, title: `Winter ${y}–${String(y + 1).slice(2)}` };
    if (m <= 2) return { key: `W${y - 1}`, title: `Winter ${y - 1}–${String(y).slice(2)}` };
    if (m <= 5) return { key: `Sp${y}`, title: `Spring ${y}` };
    if (m <= 8) return { key: `Su${y}`, title: `Summer ${y}` };
    return { key: `F${y}`, title: `Fall ${y}` };
  }
  const uid = () => Math.random().toString(36).slice(2, 10);

  function paginate(ctx, photos) {
    const BONUS = { 1: -0.12, 2: 0.08, 3: 0.12, 4: 0.02 };
    const pages = [], recent = [];
    let i = 0, sinceFull = 99;
    while (i < photos.length) {
      let best = null;
      for (const [name, L] of Object.entries(LAYOUTS)) {
        if (L.n > 4 || L.n > photos.length - i) continue;
        const group = photos.slice(i, i + L.n);
        if (name === 'full' && (!isLandscape(group[0]) || sinceFull < 2)) continue;
        if (name === 'single' && isLandscape(group[0])) continue;
        let score = (name === 'full' ? 0.95 : fill(ctx, name, group)) + BONUS[L.n];
        // variety: avoid repeating the shape of the last few pages
        score -= 0.18 * recent.filter(r => r === name).length + (recent[recent.length - 1] === name ? 0.1 : 0);
        if (!best || score > best.score) best = { name, score, n: L.n };
      }
      best = best || { name: 'single', n: 1 };  // e.g. a lone landscape right after a full page
      pages.push({ id: uid(), type: 'photos', layout: best.name,
                   slots: photos.slice(i, i + best.n).map(p => ({ photo: p.id, crop: { x: 0.5, y: 0.5, z: 1 } })) });
      sinceFull = best.name === 'full' ? 0 : sinceFull + 1;
      recent.push(best.name); if (recent.length > 3) recent.shift();
      i += best.n;
    }
    return pages;
  }

  function draft(ctx) {
    const rules = ctx.project.chapterRules || [];
    const photos = [...ctx.media.values()].filter(m => m.kind === 'photo')
      .map(m => info(ctx, m.id)).filter(p => p.date && !(ctx.project.photos[p.id] || {}).excluded)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const chunks = [];
    for (const p of photos) {
      const rule = rules.find(r => p.date.slice(0, 10) >= r.from && p.date.slice(0, 10) <= r.to);
      const s = rule ? { key: 'R' + rule.title, title: rule.title } : seasonOf(p.date);
      const lastChunk = chunks[chunks.length - 1];
      if (!lastChunk || lastChunk.key !== s.key) chunks.push({ ...s, photos: [] });
      chunks[chunks.length - 1].photos.push(p);
    }
    // fold tiny leftovers (e.g. one photo after a trip) into the chapter before them
    for (let k = chunks.length - 1; k > 0; k--)
      if (chunks[k].photos.length < 3) { chunks[k - 1].photos.push(...chunks[k].photos); chunks.splice(k, 1); }
    const pages = [{ id: uid(), type: 'title' }, { id: uid(), type: 'contents' }, { id: uid(), type: 'dedication' }];
    for (const c of chunks) {
      pages.push({ id: uid(), type: 'chapter', title: c.title });
      pages.push(...paginate(ctx, c.photos));
    }
    return pages;
  }

  // "2024 — 2026": from the year the first season starts (Jan–Feb photos belong to the winter
  // that began the previous December) to the year of the last photo.
  function yearSpan(photos) {
    const ds = photos.map(p => p.date).filter(Boolean).sort();
    if (!ds.length) return '';
    const [y0, m0] = ds[0].split('-').map(Number), first = m0 <= 2 ? y0 - 1 : y0, last = +ds[ds.length - 1].slice(0, 4);
    return first === last ? String(first) : `${first} — ${last}`;
  }

  function newProject(media) {
    const photos = media.photos;
    return {
      version: 1,
      book: { title: 'My Photo Book', subtitle: yearSpan(photos), contentsHeading: 'Contents',
              dedicationHeading: 'Dedication', signoff: '', backText: '',
              coverPhoto: photos[0] && photos[0].id, coverCrop: { x: 0.5, y: 0.5, z: 1 },
              backPhotos: null },  // filled by autoBack once pages exist
      photos: {},
      chapterRules: [],  // optional extra chapters, e.g. { title: 'Summer trip', from: '2025-07-01', to: '2025-07-14' }
      pages: [],
    };
  }

  // Lulu needs at least 24 pages; we also keep the count even so the last page is a left-hand page.
  const paddedTotal = (n, min) => { const t = Math.max(n, min); return t + (t % 2); };

  // The closing message is not stored in project.pages: it is always the very last page,
  // after any blank pages added to keep the count even. An empty message removes the page.
  const DEFAULT_CLOSING = 'Here’s to many more memories.';
  const closingText = book => book.closingMessage ?? DEFAULT_CLOSING;
  const CLOSING_PAGE = { id: 'closing', type: 'closing' };
  const totalPages = (project, spec) =>
    paddedTotal(project.pages.length + (closingText(project.book).trim() ? 1 : 0), spec.minPages);
  function pageAtIndex(project, total, i) {
    if (i < project.pages.length) return project.pages[i];
    if (i === total - 1 && closingText(project.book).trim()) return CLOSING_PAGE;
    return { id: 'pad' + i, type: 'blank', pad: true };
  }

  return { PROJECT, url, LAYOUTS, DEFAULT_LAYOUT, DECOR, info, paddedTotal, totalPages, pageAtIndex, closingText, chapterPick, chapterQuote, autoBack, fmtDate, cropGeom, photoSlots, renderPage, renderCover,
           pageSpec, coverSpec, spineWidth, draft, newProject, uid, isLandscape, hash };
})();
if (typeof module !== 'undefined') module.exports = Book;
