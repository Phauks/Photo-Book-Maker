// Book designer: arrange pages, edit captions/dates, crop, grab video stills, export for Lulu.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const S = {
  media: null, mediaMap: null, project: null, spec: null,
  spread: 0, sel: null, tab: 'selected', filter: 'all', guides: true,
  undo: [], redo: [], lastEdit: { key: null, at: 0 }, video: null,
};

// ---------- helpers ----------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'html') n.innerHTML = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  // Every place you type words gets the browser's spell-check (red underline, right-click for suggestions).
  if (!('spellcheck' in attrs) && (tag === 'textarea' || (tag === 'input' && n.type === 'text'))) n.spellcheck = true;
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : String(kid));
  return n;
}
// the spec follows the book's binding (hardcover or paperback), which the Book tab and export dialog can switch
Object.defineProperty(S, 'spec', { get: () => S.specs[(S.project && S.project.book.binding) || 'hardcover'] });
const ctx = () => ({ media: S.mediaMap, project: S.project, spec: S.spec,
                     total: Book.totalPages(S.project, S.spec) });
const info = id => Book.info(ctx(), id);
const pageAt = i => Book.pageAtIndex(S.project, ctx().total, i);
const photoOverride = id => (S.project.photos[id] = S.project.photos[id] || {});
function toast(msg) {
  const t = el('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}
function spreads() {
  const total = ctx().total, out = [[null, 0]];
  for (let i = 1; i < total; i += 2) out.push([i, i + 1 < total ? i + 1 : null]);
  return out;
}
const spreadOf = idx => idx === 0 ? 0 : Math.ceil(idx / 2);
function usage() {
  const m = new Map();
  S.project.pages.forEach((p, i) => (p.slots || []).forEach((s, j) => {
    if (!m.has(s.photo)) m.set(s.photo, []);
    m.get(s.photo).push({ page: i, slot: j });
  }));
  return m;
}
function slotIn(idx) { return Book.photoSlots(ctx(), pageAt(idx), idx + 1); }
function ppiFor(idx, i) {
  const page = pageAt(idx), slot = slotIn(idx).find(s => s.i === i), p = info(page.slots[i].photo);
  return Book.cropGeom(p, slot.w, slot.h, page.slots[i].crop).ppi;
}
const quality = ppi => ppi >= 250 ? ['ok', 'Sharp at this size']
  : ppi >= 150 ? ['warn', 'May look a little soft at this size'] : ['bad', 'Will look blurry at this size. Try a layout with smaller photos'];

// ---------- state changes ----------
function snapshot() {
  S.undo.push(JSON.stringify(S.project));
  if (S.undo.length > 150) S.undo.shift();
  S.redo = [];
}
// Every change goes through commit(): one undo step, autosave, redraw.
function commit(fn, { key, redraw = 'all' } = {}) {
  const now = Date.now();
  if (!key || key !== S.lastEdit.key || now - S.lastEdit.at > 1500) snapshot();
  S.lastEdit = { key, at: now };
  fn();
  save();
  if (redraw === 'all') renderAll(); else if (redraw === 'stage') { renderStage(); renderNavItem(S.spread); renderTray(); }
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.undo.pop());
  S.lastEdit = { key: null, at: 0 };
  save(); renderAll();
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.redo.pop());
  save(); renderAll();
}
let saveTimer;
function save() {
  $('#saveState').textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const r = await fetch(Book.url('/api/project'), { method: 'PUT', body: JSON.stringify(S.project) });
      $('#saveState').textContent = r.ok ? 'Saved' : 'Not saved';
    } catch { $('#saveState').textContent = 'Not saved: is the designer window still running?'; }
  }, 500);
}

// ---------- page operations ----------
function setSlots(page, slots) {
  page.slots = slots;
  const L = Book.LAYOUTS[page.layout];
  if (!L || L.n !== slots.length) page.layout = Book.DEFAULT_LAYOUT[slots.length];
}
function removeSlot(idx, i) {
  const page = S.project.pages[idx];
  if (page.type === 'chapter') { delete page.slots; return; }  // the opener stays, just without its photo
  setSlots(page, page.slots.filter((_, j) => j !== i));
  if (!page.slots.length) S.project.pages.splice(idx, 1);
}
function newSlot(photo) { return { photo, crop: { x: 0.5, y: 0.5, z: 1 } }; }
// Put a photo next to the photos it was taken closest to.
function placeByDate(id) {
  const p = info(id), pages = S.project.pages;
  let at = -1, first = -1;
  pages.forEach((pg, i) => {
    if (pg.type !== 'photos') return;
    if (first < 0) first = i;
    for (const s of pg.slots) { const q = info(s.photo); if (q && q.date && q.date <= p.date) at = i; }
  });
  if (at < 0) {
    pages.splice(Math.max(first, 0), 0, { id: Book.uid(), type: 'photos', layout: 'single', slots: [newSlot(id)] });
    return Math.max(first, 0);
  }
  const pg = pages[at];
  if (pg.slots.length < 4 && pg.layout !== 'full') { setSlots(pg, [...pg.slots, newSlot(id)]); return at; }
  pages.splice(at + 1, 0, { id: Book.uid(), type: 'photos', layout: Book.isLandscape(p) ? 'full' : 'single', slots: [newSlot(id)] });
  return at + 1;
}
function goTo(idx, sel) {
  S.spread = spreadOf(idx);
  S.sel = sel || { page: idx };
  renderAll();
  $('.nav-item.on')?.scrollIntoView({ block: 'nearest' });
}

// Build working copies of anything new in the book's photos folder, then show it in the tray.
async function rescan() {
  toast('Looking for new photos… (new ones take a few seconds each)');
  const r = await (await fetch(Book.url('/api/prepare'), { method: 'POST' })).json();
  if (r.error) return toast(r.error);
  const state = await (await fetch(Book.url('/api/state'))).json();
  S.media = state.media; S.mediaMap = new Map(S.media.photos.map(p => [p.id, p]));
  renderAll();
  toast(`${r.photos} photos and ${r.videos} videos in this book`);
}

// ---------- boot ----------
async function boot() {
  if (!Book.PROJECT) { location.replace('/app/projects.html'); return; }
  const res = await fetch(Book.url('/api/state'));
  if (!res.ok) { location.replace('/app/projects.html'); return; }
  const state = await res.json();
  document.title = `${state.name} · Book Designer`;
  S.media = state.media; S.specs = state.specs || { hardcover: state.spec };  // older server: hardcover only
  S.mediaMap = new Map(S.media.photos.map(p => [p.id, p]));
  S.project = state.project;
  if (!S.project) {
    S.project = Book.newProject(S.media);
    S.project.book.title = state.name;  // a new book starts with its folder name as the title
    S.project.pages = Book.draft(ctx());
    save();
  }
  const b = S.project.book;
  if (!Array.isArray(b.backPhotos)) {  // older projects had a single back photo (or none)
    b.backPhotos = Book.autoBack(ctx());
    delete b.backPhoto; delete b.backCrop;
    save();
  }
  wireChrome();
  renderAll();
}

function wireChrome() {
  $('#guides').addEventListener('change', e => { S.guides = e.target.checked; renderStage(); });
  $('#undo').onclick = undo; $('#redo').onclick = redo;
  $('#prev').onclick = () => step(-1); $('#next').onclick = () => step(1);
  $('#exportBtn').onclick = openExport;
  $('#spellBtn').onclick = openSpelling;
  $$('.tab').forEach(t => t.onclick = () => { S.tab = t.dataset.tab; renderPanel(); });
  document.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); }
    else if (typing) return;
    else if (e.key === 'ArrowRight' || e.key === 'PageDown') step(1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') step(-1);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.slot != null && typeof S.sel.slot === 'number') {
      commit(() => removeSlot(S.sel.page, S.sel.slot)); S.sel = null; renderAll();
    } else if (e.key === 'Escape') { S.sel = null; renderAll(); }
  });
  window.addEventListener('resize', () => renderStage());
  wireFileDrop();
}
function step(d) {
  const n = spreads().length;
  S.spread = Math.max(-1, Math.min(n - 1, S.spread + d));
  S.sel = null;
  renderAll();
  $('.nav-item.on')?.scrollIntoView({ block: 'nearest' });
}

// ---------- rendering ----------
function renderAll() {
  const c = ctx();
  const photos = S.project.pages.reduce((a, p) => a + (p.slots || []).length, 0);
  $('#bookName').textContent = S.project.book.title || 'Untitled';
  $('#facts').textContent = `${c.total} pages · ${photos} photos placed · spine ${Book.spineWidth(S.spec, c.total)} in · 11 × 8.5 in ${S.spec.label.toLowerCase()}`;
  $('#undo').disabled = !S.undo.length; $('#redo').disabled = !S.redo.length;
  renderNav(); renderStage(); renderTray(); renderPanel();
}

function spreadLabel(k) {
  if (k === -1) return ['Cover', ''];
  const [l, r] = spreads()[k];
  const nums = [l, r].filter(x => x != null).map(x => x + 1).join('–');
  let chapter = '';
  for (let i = Math.max(l ?? 0, r ?? 0); i >= 0; i--) if (pageAt(i).type === 'chapter') { chapter = pageAt(i).title; break; }
  return [nums, chapter];
}
function spreadWarnings(k) {
  if (k < 0) return 0;
  let n = 0;
  for (const idx of spreads()[k]) {
    if (idx == null) continue;
    const page = pageAt(idx);
    (page.slots || []).forEach((s, i) => { if (ppiFor(idx, i) < 150 || !info(s.photo).date) n++; });
  }
  return n;
}
function renderNav() {
  const nav = $('#nav');
  nav.innerHTML = '';
  nav.append(navItem(-1));
  let lastChapter = null;
  spreads().forEach((sp, k) => {
    const chap = sp.map(i => i != null && pageAt(i).type === 'chapter' ? pageAt(i) : null).find(Boolean);
    if (chap && chap !== lastChapter) { nav.append(el('div', { class: 'eyebrow nav-chapter' }, chap.title || 'Untitled chapter')); lastChapter = chap; }
    nav.append(navItem(k));
  });
}
function navItem(k) {
  const mini = el('div', { class: 'mini' });
  if (k === -1) mini.append(Book.renderCover(ctx(), { mode: 'thumb' }));
  else for (const idx of spreads()[k]) mini.append(idx == null ? el('div', { class: 'gap' }) : Book.renderPage(ctx(), pageAt(idx), idx + 1, { mode: 'thumb' }));
  const [nums, chapter] = spreadLabel(k), warn = spreadWarnings(k);
  return el('button', { class: 'nav-item' + (k === S.spread ? ' on' : ''), 'data-k': k,
    onclick: () => { S.spread = k; S.sel = null; renderAll(); } },
    mini, el('div', { class: 'lbl' }, el('b', {}, k === -1 ? 'Cover' : (nums.includes('–') ? `Pages ${nums}` : `Page ${nums}`)),
      warn ? el('span', { class: 'warn-dot', title: `${warn} thing(s) to check` }) : ''));
}
function renderNavItem(k) {
  const old = $(`.nav-item[data-k="${k}"]`);
  if (old) old.replaceWith(navItem(k));
}

function renderStage() {
  const box = $('#spread');
  box.innerHTML = '';
  box.className = 'spread' + (S.spread === -1 ? ' cover-mode' : '');
  const c = ctx();
  if (S.spread === -1) {
    const wrap = el('div', { class: 'pagewrap' });
    const node = Book.renderCover(c, { mode: 'edit', guides: S.guides });
    wireSlots(node, null);
    wrap.append(node, el('div', { class: 'page-label' },
      el('span', {}, 'Cover spread: back · spine · front'),
      el('span', {}, `${Book.coverSpec(S.spec, c.total).W.toFixed(3)} × ${S.spec.coverH} in, spine ${Book.spineWidth(S.spec, c.total)} in`)));
    box.append(wrap);
    $('#hint').textContent = 'Click any cover photo to crop it · choose photos for the front and back from the tray or the Book tab';
  } else {
    for (const idx of spreads()[S.spread]) {
      const wrap = el('div', { class: 'pagewrap' + (idx == null ? ' empty' : idx % 2 ? ' verso' : ' recto') });
      if (idx != null) {
        const page = pageAt(idx);
        const node = Book.renderPage(c, page, idx + 1, { mode: 'edit', guides: S.guides });
        if (S.sel && S.sel.page === idx && S.sel.slot == null) node.classList.add('sel-page');
        wirePage(node, page, idx);
        wrap.append(node, pageLabel(page, idx));
      } else wrap.append(el('div', { class: 'pg', style: 'aspect-ratio: 11.25 / 8.75' }));
      box.append(wrap);
    }
    $('#hint').textContent = 'Click a photo to edit its description, date and crop · drag photos to swap them · drag from the tray to add · ← → to turn pages';
  }
  markOverflow();
}
function pageLabel(page, idx) {
  const kind = page.pad ? 'Blank (keeps the page count even)' : page.type === 'photos'
    ? Book.LAYOUTS[page.layout]?.label || '' : { title: 'Title page', contents: 'Contents', dedication: 'Dedication (for your handwritten note)', closing: 'Closing message', chapter: 'Chapter opener', blank: 'Blank page' }[page.type];
  const warns = [];
  (page.slots || []).forEach((s, i) => {
    if (ppiFor(idx, i) < 150) warns.push('low resolution');
    if (!info(s.photo).date) warns.push('missing date');
  });
  return el('div', { class: 'page-label' }, el('span', {}, `p. ${idx + 1} · ${kind}`),
    warns.length ? el('span', { class: 'warn' }, '● ' + [...new Set(warns)].join(', ')) : '');
}
function markOverflow() {
  $$('#spread .cap .desc:not(.ghost)').forEach(d => {
    if (d.scrollHeight > d.clientHeight + 1) d.closest('.cap').classList.add('overflow');
  });
}

// ---------- page interactions ----------
function wirePage(node, page, idx) {
  node.addEventListener('click', e => {
    const slot = e.target.closest('.slot, .cap');
    const field = e.target.closest('[data-field]');
    if (slot && slot.dataset.slot != null) { S.sel = { page: idx, slot: +slot.dataset.slot }; S.tab = 'selected'; }
    else if (field) { S.sel = { page: idx }; S.tab = page.type === 'chapter' ? 'selected' : 'book'; renderAll(); focusField(field.dataset.field); return; }
    else S.sel = page.pad ? null : { page: idx };
    renderAll();
    if (e.target.closest('.cap')) focusField('caption');
  });
  wireSlots(node, idx);
  // drops onto the page background add the photo to this page
  node.addEventListener('dragover', e => { if (canDropOnPage(page)) { e.preventDefault(); node.classList.add('drop'); } });
  node.addEventListener('dragleave', e => { if (e.target === node) node.classList.remove('drop'); });
  node.addEventListener('drop', e => {
    node.classList.remove('drop');
    if (e.target.closest('.slot') || !canDropOnPage(page)) return;
    e.preventDefault();
    if (isFileDrag(e)) { e.stopPropagation(); addFiles([...e.dataTransfer.files], { page: idx }); return; }
    const d = dragData(e);
    if (!d) return;
    commit(() => {
      let target = page;
      if (page.type === 'chapter') {  // dropping on an opener sets (or replaces) its round photo
        const id = d.photo || (d.from && S.project.pages[d.from.page].slots[d.from.slot].photo);
        if (id) page.slots = [newSlot(id)];
        return;
      }
      if (page.type === 'blank') { page.type = 'photos'; page.slots = []; }
      if (d.photo) setSlots(target, [...target.slots, newSlot(d.photo)]);
      else if (d.from) {
        const src = S.project.pages[d.from.page];
        if (src === target) return;
        const moved = src.slots[d.from.slot];
        setSlots(target, [...target.slots, moved]);
        const srcIdx = S.project.pages.indexOf(src);
        removeSlot(srcIdx, d.from.slot);
      }
    });
  });
}
const canDropOnPage = page => !page.pad && (page.type === 'chapter' || ((page.type === 'photos' || page.type === 'blank') && (page.slots || []).length < 6));
function dragData(e) {
  try { return JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return null; }
}
function wireSlots(node, idx) {
  $$('.slot', node).forEach(slotEl => {
    const i = slotEl.dataset.slot;
    const key = idx == null ? i : +i;
    const selected = S.sel && S.sel.page === idx && S.sel.slot === key;
    if (selected) { slotEl.classList.add('sel'); wirePan(slotEl, idx, key); }
    if (idx == null) {  // cover
      slotEl.addEventListener('click', e => { e.stopPropagation(); S.sel = { page: null, slot: i }; S.tab = 'selected'; renderAll(); });
      return;
    }
    // a selected, zoomed-in photo uses dragging to pan; otherwise dragging picks it up
    slotEl.draggable = !selected || !((slotRef(idx, key).crop || {}).z > 1.001);
    slotEl.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ from: { page: idx, slot: key } }));
      e.dataTransfer.effectAllowed = 'move';
    });
    slotEl.addEventListener('dragover', e => { e.preventDefault(); slotEl.classList.add('drop'); });
    slotEl.addEventListener('dragleave', () => slotEl.classList.remove('drop'));
    slotEl.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); slotEl.classList.remove('drop');
      if (isFileDrag(e)) { addFiles([...e.dataTransfer.files], { page: idx, slot: key }); return; }
      const d = dragData(e); if (!d) return;
      commit(() => {
        const target = S.project.pages[idx];
        if (d.photo) target.slots[key] = newSlot(d.photo);
        else if (d.from) {
          const src = S.project.pages[d.from.page];
          [src.slots[d.from.slot], target.slots[key]] = [target.slots[key], src.slots[d.from.slot]];
        }
      });
    });
  });
}
// Drag inside a selected photo to reposition it within its frame.
function wirePan(slotEl, idx, key) {
  const img = $('img', slotEl);
  slotEl.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const { crop, photo } = slotRef(idx, key);
    const p = info(photo), sw = +slotEl.dataset.w, sh = +slotEl.dataset.h;
    const g = Book.cropGeom(p, sw, sh, crop);
    if (g.dw - sw < 0.01 && g.dh - sh < 0.01) return;  // nothing hidden, nothing to pan
    e.preventDefault();
    slotEl.setPointerCapture(e.pointerId);
    slotEl.classList.add('panning');
    const pxPerIn = slotEl.getBoundingClientRect().width / sw;
    const start = { x: e.clientX, y: e.clientY, ox: g.ox, oy: g.oy };
    let next = { ...crop };
    const move = ev => {
      const ox = start.ox + (ev.clientX - start.x) / pxPerIn, oy = start.oy + (ev.clientY - start.y) / pxPerIn;
      next.x = sw - g.dw < 0 ? Math.min(1, Math.max(0, ox / (sw - g.dw))) : 0.5;
      next.y = sh - g.dh < 0 ? Math.min(1, Math.max(0, oy / (sh - g.dh))) : 0.5;
      const ng = Book.cropGeom(p, sw, sh, next);
      img.style.left = (ng.ox / sw * 100) + '%'; img.style.top = (ng.oy / sh * 100) + '%';
    };
    const up = () => {
      slotEl.removeEventListener('pointermove', move);
      slotEl.classList.remove('panning');
      if (next.x !== crop.x || next.y !== crop.y) commit(() => setCrop(idx, key, next), { redraw: 'stage' });
    };
    slotEl.addEventListener('pointermove', move);
    slotEl.addEventListener('pointerup', up, { once: true });
  });
}
function slotRef(idx, key) {
  if (idx == null) {
    const b = S.project.book;
    return key === 'cover' ? { photo: b.coverPhoto, crop: b.coverCrop } : b.backPhotos[+key.slice(4)];
  }
  return S.project.pages[idx].slots[key];
}
function setCrop(idx, key, crop) {
  if (idx == null) { if (key === 'cover') S.project.book.coverCrop = crop; else S.project.book.backPhotos[+key.slice(4)].crop = crop; }
  else S.project.pages[idx].slots[key].crop = crop;
}

// ---------- tray ----------
function renderTray() {
  const used = usage();
  const all = S.media.photos.slice().sort((a, b) => {
    const da = info(a.id).date, db = info(b.id).date;
    return (da || '9').localeCompare(db || '9') || a.id.localeCompare(b.id);
  });
  const groups = {
    all: all,
    out: all.filter(p => !used.has(p.id)),
    undated: all.filter(p => !info(p.id).date),
    stills: all.filter(p => p.source === 'video-still'),
  };
  const labels = { all: 'All photos', out: 'Not in the book', undated: 'Needs a date', stills: 'Video stills' };
  const head = $('#trayHead');
  head.innerHTML = '';
  head.append(el('span', { class: 'eyebrow', style: 'margin-right:6px' }, 'Photos'));
  for (const [k, list] of Object.entries(groups))
    head.append(el('button', { class: 'chip' + (S.filter === k ? ' on' : ''), onclick: () => { S.filter = k; renderTray(); } },
      labels[k], el('span', { class: 'n' }, list.length)));
  const picker = el('input', { type: 'file', multiple: true, accept: 'image/*,.heic,.heif,video/mp4,video/quicktime,.mov', hidden: true,
    onchange: () => { addFiles([...picker.files], null); picker.value = ''; } });
  head.append(el('span', { class: 'muted', style: 'margin-left:auto;font-size:12px' }, 'Drag photos onto a page or another photo · drop files from your computer anywhere to add them'),
    el('button', { class: 'btn small', onclick: () => picker.click() }, 'Add files…'), picker,
    el('button', { class: 'btn small', title: 'Open this book’s photos folder: put photos and videos there, then Rescan',
                   onclick: () => fetch(Book.url('/api/open-photos'), { method: 'POST' }) }, 'Photos folder'),
    el('button', { class: 'btn small', title: 'Pick up photos and videos added to the photos folder', onclick: rescan }, 'Rescan'));
  const strip = $('#tray');
  strip.innerHTML = '';
  const list = groups[S.filter];
  if (!list.length) strip.append(el('div', { class: 'tray-empty' },
    { out: 'Every photo is in the book.', undated: 'Every photo has a date.', stills: 'No video stills yet. Open the Videos tab to grab some.' }[S.filter] || ''));
  for (const p of list) {
    const u = used.get(p.id) || [], d = info(p.id);
    const t = el('button', { class: 'thumb' + (u.length ? ' placed' : '') + (S.sel && S.sel.photo === p.id ? ' on' : ''),
      draggable: 'true', title: `${p.original}\n${Book.fmtDate(d) || 'No date'}`,
      // a photo already in the book drags as if picked up from its page, so dropping it swaps or moves it
      ondragstart: e => e.dataTransfer.setData('text/plain', JSON.stringify(u.length ? { from: u[0] } : { photo: p.id })),
      onclick: () => { S.sel = { photo: p.id }; S.tab = 'selected'; renderPanel(); renderTray(); } },
      el('img', { src: Book.url(`/thumbs/${p.id}.jpg`), loading: 'lazy', alt: '' }),
      !d.date ? el('span', { class: 'tag amber' }, 'No date') : el('span', { class: 'tag' }, Book.fmtDate(d)),
      u.length ? el('span', { class: 'used' }, u.length > 1 ? `p. ${u.map(x => x.page + 1).join(', ')}` : `p. ${u[0].page + 1}`) : '');
    strip.append(t);
  }
}

// ---------- side panel ----------
function renderPanel() {
  $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === S.tab));
  const panel = $('#panel');
  panel.innerHTML = '';
  if (S.tab === 'book') panel.append(...bookPanel());
  else if (S.tab === 'videos') panel.append(...videoPanel());
  else panel.append(...selectedPanel());
}
function focusField(name) {
  requestAnimationFrame(() => { const f = $(`[data-input="${name}"]`); if (f) { f.focus(); f.select?.(); } });
}

function photoFields(id, extra = []) {
  const p = info(id), ov = photoOverride(id);
  const base = S.mediaMap.get(id);
  const desc = el('textarea', { 'data-input': 'caption', maxlength: 160, rows: 3, placeholder: 'What was happening? Who was there?' });
  desc.value = p.caption;
  const count = el('span', { class: 'count' }, `${p.caption.length}/160`);
  desc.addEventListener('input', () => {
    count.textContent = `${desc.value.length}/160`;
    commit(() => { photoOverride(id).caption = desc.value; }, { key: 'cap' + id, redraw: 'stage' });
  });
  const dateIn = el('input', { type: 'date', 'data-input': 'date', value: p.date ? p.date.slice(0, 10) : '' });
  dateIn.addEventListener('change', () => commit(() => {
    const o = photoOverride(id);
    o.date = dateIn.value ? dateIn.value + (base.date && base.date.slice(0, 10) === dateIn.value ? base.date.slice(10) : 'T12:00:00') : null;
  }));
  const monthOnly = el('input', { type: 'checkbox' });
  monthOnly.checked = p.precision === 'month';
  monthOnly.addEventListener('change', () => commit(() => { photoOverride(id).precision = monthOnly.checked ? 'month' : 'day'; }));
  const source = { camera: 'from the camera', filename: 'from the file name', file: 'from the file', none: 'none found', 'video-still': 'from the video' }[base.source] || '';
  return [
    el('img', { class: 'preview', src: Book.url(`/previews/${id}.jpg`), alt: '' }),
    el('div', { class: 'meta' }, base.original, ' · ', `${(base.w * base.h / 1e6).toFixed(1)} MP`),
    el('label', { class: 'field' }, el('span', {}, 'Description ', count), desc),
    el('label', { class: 'field' }, el('span', {}, `Date (${ov.date !== undefined ? 'set by you' : source})`), dateIn),
    el('label', { class: 'toggle', style: 'margin:-4px 0 12px' }, monthOnly, 'Show month only (e.g. “May 2026”)'),
    !p.date ? el('div', { class: 'note warn' }, 'This photo has no date. Set one and it will print under the photo.') : '',
    ...extra,
  ];
}

function cropFields(idx, key) {
  const ref = slotRef(idx, key);
  const zoom = el('input', { type: 'range', min: 1, max: 3, step: 0.01, value: ref.crop.z, 'aria-label': 'Zoom' });
  const sw = idx == null ? null : slotIn(idx).find(s => s.i === key);
  const slotEl = idx == null ? $(`#spread .slot[data-slot="${key}"]`) : null;
  const dims = sw ? { w: sw.w, h: sw.h } : slotEl ? { w: +slotEl.dataset.w, h: +slotEl.dataset.h } : null;
  const fr = dims ? framer(idx, key, dims) : null;
  zoom.addEventListener('input', () => {
    commit(() => setCrop(idx, key, { ...slotRef(idx, key).crop, z: +zoom.value }), { key: 'zoom' + idx + key, redraw: 'stage' });
    if (fr) fr.update();
  });
  let ppiNote = '';
  if (sw) {
    const ppi = ppiFor(idx, key), [cls, msg] = quality(ppi);
    ppiNote = el('div', { class: 'note ' + cls }, `${msg} (${Math.round(ppi)} PPI from the original)`);
  } else {
    if (slotEl) {
      const ppi = Book.cropGeom(info(ref.photo), +slotEl.dataset.w, +slotEl.dataset.h, ref.crop).ppi, [cls, msg] = quality(ppi);
      ppiNote = el('div', { class: 'note ' + cls }, `${msg} (${Math.round(ppi)} PPI from the original)`);
    }
  }
  return el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Crop'),
    fr ? fr.node : '',
    el('label', { class: 'field' }, el('span', {}, 'Zoom'), zoom),
    el('div', { class: 'muted', style: 'font-size:12px;margin:-4px 0 8px' }, 'The outline is what prints. Drag it, or click where you want the middle to be. Zoom in to show less.'),
    el('div', { class: 'row' },
      el('button', { class: 'btn small', onclick: () => commit(() => setCrop(idx, key, { x: 0.5, y: 0.5, z: 1 })) }, 'Reset crop'),
      el('button', { class: 'btn small' + (info(ref.photo).flip ? ' on' : ''), title: 'Mirror the photo left to right, everywhere it appears',
        onclick: () => commit(() => { const o = photoOverride(ref.photo); o.flip = !o.flip; }) }, 'Flip ↔')),
    ppiNote);
}

// The whole photo with an outline of the part that prints; drag the outline (or click) to reframe.
function framer(idx, key, dims) {
  const ref = slotRef(idx, key), p = info(ref.photo);
  const img = el('img', { src: Book.url(`/previews/${p.id}.jpg`), alt: '', draggable: 'false' });
  if (p.flip) img.style.transform = 'scaleX(-1)';
  const rect = el('div', { class: 'framer-rect' });
  const node = el('div', { class: 'framer', style: `aspect-ratio:${p.w} / ${p.h};width:min(100%, ${Math.round(240 * p.w / p.h)}px)` }, img, rect);
  const geom = crop => Book.cropGeom(p, dims.w, dims.h, crop);
  // visible part as fractions of the photo
  const view = crop => { const g = geom(crop); return { l: -g.ox / g.dw, t: -g.oy / g.dh, w: dims.w / g.dw, h: dims.h / g.dh }; };
  const draw = crop => {
    const v = view(crop);
    Object.assign(rect.style, { left: v.l * 100 + '%', top: v.t * 100 + '%', width: v.w * 100 + '%', height: v.h * 100 + '%' });
    node.classList.toggle('all', v.w > 0.999 && v.h > 0.999);
  };
  // crop whose outline has its top-left corner at fractions (l, t), clamped to the photo
  const cropAt = (crop, l, t) => {
    const v = view(crop), c = { ...crop };
    c.x = v.w < 0.999 ? Math.min(1, Math.max(0, l / (1 - v.w))) : 0.5;
    c.y = v.h < 0.999 ? Math.min(1, Math.max(0, t / (1 - v.h))) : 0.5;
    return c;
  };
  // mirror the change onto the page while dragging, without a full redraw
  const live = crop => {
    const s = $(`#spread ${idx == null ? '' : `.pg[data-page="${pageAt(idx).id}"] `}.slot[data-slot="${key}"] img`);
    if (!s) return;
    const g = geom(crop);
    s.style.left = g.ox / dims.w * 100 + '%'; s.style.top = g.oy / dims.h * 100 + '%';
  };
  node.addEventListener('pointerdown', e => {
    if (e.button !== 0 || node.classList.contains('all')) return;
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    const box = node.getBoundingClientRect(), start = slotRef(idx, key).crop;
    const frac = ev => ({ x: (ev.clientX - box.left) / box.width, y: (ev.clientY - box.top) / box.height });
    const v0 = view(start), f0 = frac(e);
    // pressing inside the outline grabs it; pressing outside first centres it there
    const inside = f0.x >= v0.l && f0.x <= v0.l + v0.w && f0.y >= v0.t && f0.y <= v0.t + v0.h;
    const base = inside ? { l: v0.l, t: v0.t } : { l: f0.x - v0.w / 2, t: f0.y - v0.h / 2 };
    let next = cropAt(start, base.l, base.t);
    draw(next); live(next);
    const move = ev => {
      const f = frac(ev);
      next = cropAt(start, base.l + f.x - f0.x, base.t + f.y - f0.y);
      draw(next); live(next);
    };
    const up = () => {
      node.removeEventListener('pointermove', move);
      if (next.x !== start.x || next.y !== start.y) commit(() => setCrop(idx, key, next), { redraw: 'stage' });
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up, { once: true });
    node.addEventListener('pointercancel', up, { once: true });
  });
  draw(ref.crop);
  return { node, update: () => draw(slotRef(idx, key).crop) };
}

// Buttons to move the selected photo to another spot on its page (the same as dragging it there).
function spotFields(idx, i) {
  const page = pageAt(idx), n = page.slots.length;
  if (n < 2) return '';
  const L = Book.LAYOUTS[page.layout] || {};
  const big = L.cols ? (L.cols[0] === 1 ? 0 : n - 1) : null;  // the lone photo in a "big + stacked" layout
  const swapTo = j => {
    commit(() => { [page.slots[i], page.slots[j]] = [page.slots[j], page.slots[i]]; });
    S.sel = { page: idx, slot: j }; renderAll();
  };
  return el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Spot on this page'),
    el('div', { class: 'row' },
      el('button', { class: 'btn small', disabled: i === 0, onclick: () => swapTo(i - 1) }, '← Earlier spot'),
      el('button', { class: 'btn small', disabled: i === n - 1, onclick: () => swapTo(i + 1) }, 'Later spot →'),
      big != null && i !== big ? el('button', { class: 'btn small', onclick: () => swapTo(big) }, 'Make this the big photo') : ''),
    el('div', { class: 'muted', style: 'font-size:12px;margin-top:6px' }, 'Or drag it onto another photo to swap them.'));
}

function layoutIcon(name) {
  const L = Book.LAYOUTS[name], W = 56, H = 44, pad = 5, g = 3;
  let rects = '';
  if (name === 'full') rects = `<rect x="0" y="0" width="${W}" height="${H}" rx="2"/>`;
  else if (L.cols) {
    // a column of n photos drawn 1/n as wide, roughly how the photos share the page
    const wts = L.cols.map(n => 1 / n), sum = wts.reduce((a, b) => a + b, 0);
    const avail = W - 2 * pad - g * (L.cols.length - 1);
    let x = pad;
    L.cols.forEach((n, c) => {
      const cw = avail * wts[c] / sum, rh = (H - 2 * pad - g * (n - 1)) / n;
      for (let r = 0; r < n; r++) rects += `<rect x="${x}" y="${pad + r * (rh + g)}" width="${cw}" height="${rh}" rx="1"/>`;
      x += cw + g;
    });
  } else {
    const rows = L.rows, rh = (H - 2 * pad - g * (rows.length - 1)) / rows.length;
    rows.forEach((n, r) => {
      const cw = (W - 2 * pad - g * (n - 1)) / n;
      for (let c = 0; c < n; c++) rects += `<rect x="${pad + c * (cw + g)}" y="${pad + r * (rh + g)}" width="${cw}" height="${rh}" rx="1"/>`;
    });
  }
  return `<svg viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" rx="3" fill="#fff" opacity=".9"/><g fill="#8e8e93">${rects}</g></svg>`;
}

function pageSection(idx) {
  const page = pageAt(idx), pages = S.project.pages;
  const out = el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, `Page ${idx + 1}`));
  if (page.pad) { out.append(el('div', { class: 'muted' }, 'Lulu needs at least 24 pages and an even count, so this blank page is added automatically.')); return out; }
  if (page.type === 'photos') {
    const n = page.slots.length;
    const opts = Object.entries(Book.LAYOUTS).filter(([, L]) => L.n === n);
    out.append(el('div', { class: 'layouts' }, opts.map(([name, L]) =>
      el('button', { class: 'layout-btn' + (page.layout === name ? ' on' : ''), title: L.label,
        onclick: () => commit(() => { page.layout = name; }), html: layoutIcon(name) + L.label }))));
    if (n < 6) out.append(el('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Drag another photo from the tray onto this page to add it.'));
  }
  if (page.type === 'chapter') {
    const t = el('input', { type: 'text', 'data-input': 'chapter', value: page.title || '' });
    t.addEventListener('input', () => commit(() => { page.title = t.value; }, { key: 'ch' + page.id }));
    out.append(el('label', { class: 'field' }, el('span', {}, 'Chapter title (also shown in the contents)'), t));
    const auto = Book.chapterQuote(ctx(), { ...page, quote: undefined }, idx);
    const q = el('textarea', { rows: 3, maxlength: 140, 'data-input': 'quote', placeholder: auto ? auto.text : 'Type a line for this chapter' });
    q.value = page.quote || '';
    q.addEventListener('input', () => commit(() => { if (q.value.trim()) page.quote = q.value; else delete page.quote; }, { key: 'q' + page.id, redraw: 'stage' }));
    out.append(el('label', { class: 'field' }, el('span', {}, 'Quote in the circle'), q,
      el('div', { class: 'muted', style: 'font-size:11.5px;margin-top:3px' }, 'Leave empty to use a caption from this chapter.')),
      el('div', { class: 'row', style: 'margin-bottom:10px' },
        el('button', { class: 'btn small', disabled: page.quote === '' || !!page.quote, onclick: () => commit(() => { page.quoteSeed = (page.quoteSeed || 0) + 1; }) }, 'Another caption'),
        el('button', { class: 'btn small' + (page.quote === '' ? ' on' : ''), onclick: () => commit(() => { if (page.quote === '') delete page.quote; else page.quote = ''; }) }, 'No quote')));
    const has = page.slots && page.slots.length;
    out.append(el('div', { class: 'row' },
      el('button', { class: 'btn small', onclick: () => commit(() => { const id = Book.chapterPick(ctx(), idx); if (id) page.slots = [newSlot(id)]; }) },
        has ? 'Pick another photo automatically' : 'Add a round photo (optional)'),
      has ? el('button', { class: 'btn small', onclick: () => commit(() => { delete page.slots; }) }, 'Remove photo') : ''),
      el('div', { class: 'muted', style: 'font-size:12px;margin-top:6px' }, 'Openers are a breather by default. If you add a photo, you can also drag one onto the page, and click it to crop.'));
  }
  if (['title', 'contents', 'dedication', 'closing'].includes(page.type))
    out.append(el('div', { class: 'muted', style: 'margin-bottom:10px' }, 'Edit this page’s text in the Book tab.'),
      el('button', { class: 'btn small', onclick: () => { S.tab = 'book'; renderPanel(); } }, 'Open Book tab'));
  const decor = S.project.book.decor || 'none';
  if ((decor !== 'none' || page.type === 'chapter') && page.type !== 'closing' && !(page.type === 'photos' && page.layout === 'full'))
    out.append(el('div', { class: 'row', style: 'margin-top:12px' },
      el('button', { class: 'btn small', disabled: page.decor === 'plain' || (decor === 'tint' && page.type !== 'chapter'),
        onclick: () => commit(() => { page.decorSeed = (page.decorSeed || 0) + 1; }) }, 'Shuffle bubbles'),
      el('button', { class: 'btn small' + (page.decor === 'plain' ? ' on' : ''),
        onclick: () => commit(() => { if (page.decor === 'plain') delete page.decor; else page.decor = 'plain'; }) }, 'Keep this page plain')));
  if (page.type === 'closing') return out;  // always the last page; nothing to move or insert
  const fixed = ['title', 'contents', 'dedication'].includes(page.type);
  if (!fixed) out.append(el('div', { class: 'row', style: 'margin-top:12px' },
    el('button', { class: 'btn small', disabled: idx <= 3, onclick: () => commit(() => { [pages[idx - 1], pages[idx]] = [pages[idx], pages[idx - 1]]; S.sel = { page: idx - 1 }; S.spread = spreadOf(idx - 1); }) }, '← Move earlier'),
    el('button', { class: 'btn small', disabled: idx >= pages.length - 1, onclick: () => commit(() => { [pages[idx + 1], pages[idx]] = [pages[idx], pages[idx + 1]]; S.sel = { page: idx + 1 }; S.spread = spreadOf(idx + 1); }) }, 'Move later →')));
  out.append(el('div', { class: 'stack', style: 'margin-top:10px' },
    el('button', { class: 'btn small', onclick: () => commit(() => { pages.splice(idx + 1, 0, { id: Book.uid(), type: 'blank' }); }) }, 'Insert an empty page after this one'),
    !fixed ? el('button', { class: 'btn small', onclick: () => commit(() => { pages.splice(idx, 0, { id: Book.uid(), type: 'chapter', title: 'New chapter' }); S.sel = { page: idx }; S.spread = spreadOf(idx); }) }, 'Start a new chapter here') : '',
    !fixed ? el('button', { class: 'btn small danger', onclick: () => commit(() => { pages.splice(idx, 1); S.sel = null; }) },
      page.type === 'photos' ? 'Delete page (its photos go back to the tray)' : page.type === 'chapter' ? 'Delete chapter heading' : 'Delete page') : ''));
  return out;
}

function selectedPanel() {
  const sel = S.sel;
  if (!sel) return [el('div', { class: 'muted' }, 'Click a photo, a caption or a page to edit it here. Click a photo in the tray to set its date or description before placing it.')];
  if (sel.photo) {
    const u = usage().get(sel.photo);
    const p = info(sel.photo);
    return [el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Photo'), ...photoFields(sel.photo, [
      u ? el('button', { class: 'btn', onclick: () => goTo(u[0].page, { page: u[0].page, slot: u[0].slot }) }, `Go to page ${u[0].page + 1}`)
        : el('button', { class: 'btn primary', disabled: !p.date, onclick: () => { let at; commit(() => { at = placeByDate(sel.photo); }); goTo(at); toast(`Placed on page ${at + 1}`); } },
          p.date ? 'Place in the book by date' : 'Set a date to place it'),
      coverButtons(sel.photo)]))];
  }
  if (sel.page == null && sel.slot != null) {  // cover photo
    const ref = slotRef(null, sel.slot), front = sel.slot === 'cover';
    if (!ref) { S.sel = null; return selectedPanel(); }
    return [el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, front ? 'Front cover photo' : 'Back cover photo'),
      el('img', { class: 'preview', src: Book.url(`/previews/${ref.photo}.jpg`), alt: '' }),
      el('div', { class: 'muted', style: 'font-size:12px;margin:8px 0' }, front
        ? 'To change it, click any photo in the tray and choose “Use as cover photo”.'
        : 'To add a different photo, click it in the tray (or on a page) and choose “Add to back cover”.'),
      !front ? el('button', { class: 'btn small danger', onclick: () => { commit(() => { S.project.book.backPhotos.splice(+sel.slot.slice(4), 1); }); S.sel = null; renderAll(); } }, 'Remove from back cover') : ''),
      cropFields(null, sel.slot)];
  }
  const page = pageAt(sel.page);
  if (sel.slot != null && page.slots && page.slots[sel.slot]) {
    const id = page.slots[sel.slot].photo;
    return [el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Photo'), ...photoFields(id, [coverButtons(id)])),
      cropFields(sel.page, sel.slot),
      spotFields(sel.page, sel.slot),
      el('div', { class: 'section' }, el('button', { class: 'btn small danger', onclick: () => { commit(() => removeSlot(sel.page, sel.slot)); S.sel = { page: Math.min(sel.page, S.project.pages.length - 1) }; renderAll(); } }, 'Remove from this page (back to the tray)')),
      pageSection(sel.page)];
  }
  return [pageSection(sel.page)];
}
function coverButtons(id) {
  return el('div', { class: 'row', style: 'margin-top:10px' },
    el('button', { class: 'btn small', onclick: () => { commit(() => { S.project.book.coverPhoto = id; S.project.book.coverCrop = { x: 0.5, y: 0.5, z: 1 }; }); toast('Front cover photo updated'); } }, 'Use as cover photo'),
    backToggle(id));
}
function backToggle(id) {
  const list = S.project.book.backPhotos, at = list.findIndex(b => b.photo === id);
  return at >= 0
    ? el('button', { class: 'btn small', onclick: () => { commit(() => list.splice(at, 1)); toast('Removed from the back cover'); } }, 'Remove from back cover')
    : el('button', { class: 'btn small', disabled: list.length >= 20, onclick: () => { commit(() => list.push({ photo: id, crop: { x: 0.5, y: 0.5, z: 1 } })); toast(`Added to the back cover (${list.length} photos)`); } }, 'Add to back cover');
}

function bookPanel() {
  const b = S.project.book, c = ctx();
  const text = (field, label, hint) => {
    const i = el('input', { type: 'text', value: b[field] || '', 'data-input': field });
    i.addEventListener('input', () => commit(() => { b[field] = i.value; }, { key: 'book' + field, redraw: 'stage' }));
    i.addEventListener('change', () => renderAll());
    return el('label', { class: 'field' }, el('span', {}, label), i, hint ? el('div', { class: 'muted', style: 'font-size:11.5px;margin-top:3px' }, hint) : '');
  };
  const area = (field, label, hint) => {
    const i = el('textarea', { rows: 3, maxlength: 300, 'data-input': field });
    i.value = field === 'closingMessage' ? Book.closingText(b) : b[field] || '';
    i.addEventListener('input', () => commit(() => { b[field] = i.value; }, { key: 'book' + field, redraw: 'stage' }));
    i.addEventListener('change', () => renderAll());  // adding or removing the page changes the page count
    return el('label', { class: 'field' }, el('span', {}, label), i, hint ? el('div', { class: 'muted', style: 'font-size:11.5px;margin-top:3px' }, hint) : '');
  };
  const chapters = S.project.pages.map((p, i) => ({ p, i })).filter(x => x.p.type === 'chapter');
  const confirmBox = el('div');
  const cs = Book.coverSpec(S.spec, c.total);
  return [
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Title & text'),
      text('title', 'Book title', 'Shown on the cover, the spine and the title page.'),
      text('subtitle', 'Subtitle'),
      text('contentsHeading', 'Contents heading'),
      text('dedicationHeading', 'Dedication heading', 'The rest of that page is ruled lines for a handwritten note.'),
      text('signoff', 'Line under the dedication'),
      area('closingMessage', 'Closing message (the last page)', 'Leave empty to remove the page.'),
      text('closingSignoff', 'Line under the closing message (optional)', 'e.g. “— with love, always”'),
      text('backText', 'Back cover text (optional)')),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Binding'), bindingPicker(),
      el('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'The pages are the same either way. The cover changes size: hardcover wraps around boards (10.25 in tall), paperback is trimmed to the page size (8.75 in tall, thinner spine, at least 32 pages).')),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Page style'),
      el('div', { class: 'row' }, Object.entries(Book.DECOR).map(([k, label]) =>
        el('button', { class: 'btn small' + ((b.decor || 'none') === k ? ' on' : ''), onclick: () => commit(() => { b.decor = k; }) }, label))),
      el('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Colours follow each chapter’s season. Every page gets its own pattern; use “Shuffle” on a page to try another, or keep a page plain.')),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Cover'),
      el('div', { class: 'cover-pick' },
        el('figure', {}, b.coverPhoto ? el('img', { src: Book.url(`/thumbs/${b.coverPhoto}.jpg`), alt: '' }) : el('img'), el('figcaption', {}, 'Front')),
        el('figure', {}, b.backPhotos.length ? el('img', { src: Book.url(`/thumbs/${b.backPhotos[0].photo}.jpg`), alt: '' }) : el('img'),
          el('figcaption', {}, `Back: ${b.backPhotos.length} photos`))),
      el('div', { class: 'back-grid' }, b.backPhotos.map((bp, k) => el('div', { class: 'tile' },
        el('img', { src: Book.url(`/thumbs/${bp.photo}.jpg`), alt: '', title: 'Crop on the cover', onclick: () => { S.spread = -1; S.sel = { page: null, slot: 'back' + k }; S.tab = 'selected'; renderAll(); } }),
        el('button', { class: 'x', 'aria-label': 'Remove from back cover', onclick: () => commit(() => b.backPhotos.splice(k, 1)) }, '×')))),
      el('div', { class: 'row', style: 'margin-top:8px' },
        el('button', { class: 'btn small', onclick: () => { commit(() => { b.backPhotos = Book.autoBack(ctx()); }); toast('Picked 12 photos from across the book'); } }, 'Pick 12 automatically'),
        el('button', { class: 'btn small', disabled: !b.backPhotos.length, onclick: () => commit(() => { b.backPhotos = []; }) }, 'Clear')),
      el('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Click any photo, then “Use as cover photo” or “Add to back cover” (up to 20). The back arranges them in an even grid.'),
      el('button', { class: 'btn small', style: 'margin-top:8px', onclick: () => { S.spread = -1; S.sel = null; renderAll(); } }, 'View the cover')),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, `Chapters (${chapters.length})`),
      ...chapters.map(({ p, i }) => {
        const inp = el('input', { type: 'text', value: p.title || '' });
        inp.addEventListener('input', () => commit(() => { p.title = inp.value; }, { key: 'ch' + p.id, redraw: 'stage' }));
        inp.addEventListener('change', () => renderNav());
        return el('div', { class: 'chapter-row' }, inp, el('button', { class: 'btn small', onclick: () => goTo(i) }, `p. ${i + 1}`));
      }),
      el('div', { class: 'muted', style: 'font-size:12px' }, 'To add a chapter, select a page and choose “Start a new chapter here”.')),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Print facts'),
      el('table', { class: 'facts-table' }, el('tbody', {},
        el('tr', {}, el('td', {}, 'Format'), el('td', {}, `11 × 8.5 in landscape, ${S.spec.label.toLowerCase()}`)),
        el('tr', {}, el('td', {}, 'Pages'), el('td', {}, `${c.total}${c.total !== S.project.pages.length ? ` (${c.total - S.project.pages.length} blank added)` : ''}`)),
        el('tr', {}, el('td', {}, 'Spine width'), el('td', {}, `${Book.spineWidth(S.spec, c.total)} in`)),
        el('tr', {}, el('td', {}, 'Cover file size'), el('td', {}, `${cs.W.toFixed(3)} × ${cs.H} in`)),
        el('tr', {}, el('td', {}, 'Binding-side margin'), el('td', {}, `${Book.pageSpec(S.spec, c.total).inside} in`))))),
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Start over'),
      el('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' }, 'Rebuilds every page from the photo dates. Your descriptions, dates, title and cover stay; page layouts, crops and chapter names are replaced.'),
      el('button', { class: 'btn small danger', onclick: () => {
        confirmBox.replaceChildren(el('div', { class: 'confirm' }, el('div', { style: 'margin-bottom:8px' }, 'Replace all page layouts? You can undo this with Ctrl+Z.'),
          el('div', { class: 'row' },
            el('button', { class: 'btn small danger', onclick: () => { commit(() => { S.project.pages = Book.draft(ctx()); }); S.spread = 0; S.sel = null; renderAll(); toast('Layout rebuilt from photo dates'); } }, 'Rebuild layout'),
            el('button', { class: 'btn small', onclick: () => confirmBox.replaceChildren() }, 'Cancel'))));
      } }, 'Rebuild layout from dates…'), confirmBox),
  ];
}

// ---------- videos ----------
function videoPanel() {
  const vids = S.media.videos;
  if (!vids.length) return [el('div', { class: 'muted' }, 'No videos found in the photo folder.')];
  const v = vids.find(x => x.id === S.video) || vids[0];
  S.video = v.id;
  const video = el('video', { src: Book.url(`/proxies/${v.id}.mp4`), preload: 'auto', muted: true, playsinline: true });
  const scrub = el('input', { type: 'range', class: 'scrub', min: 0, max: v.duration, step: 0.01, value: 0, 'aria-label': 'Position in video' });
  const time = el('span', { class: 'num' }, '0.00 s');
  const fps = 30;
  const seek = t => { video.currentTime = Math.max(0, Math.min(v.duration - 0.05, t)); };
  video.addEventListener('timeupdate', () => { scrub.value = video.currentTime; time.textContent = `${video.currentTime.toFixed(2)} s`; });
  video.addEventListener('seeked', () => { scrub.value = video.currentTime; time.textContent = `${video.currentTime.toFixed(2)} s`; });
  scrub.addEventListener('input', () => { video.pause(); seek(+scrub.value); });
  const stills = S.media.photos.filter(p => p.video === v.id);
  const result = el('div');
  const grab = el('button', { class: 'btn primary', onclick: async () => {
    video.pause();
    grab.disabled = true; grab.textContent = 'Saving full-resolution frame…';
    try {
      const r = await fetch(Book.url('/api/still'), { method: 'POST', body: JSON.stringify({ video: v.id, t: video.currentTime }) });
      const photo = await r.json();
      if (photo.error) throw new Error(photo.error);
      S.media.photos = S.media.photos.filter(p => p.id !== photo.id).concat(photo);
      S.mediaMap.set(photo.id, photo);
      let at;
      commit(() => { at = placeByDate(photo.id); });
      result.replaceChildren(el('div', { class: 'note ok' }, `Added to page ${at + 1}, next to photos from the same day. `,
        el('button', { class: 'btn small', onclick: () => goTo(at) }, 'Show me')));
    } catch (e) {
      result.replaceChildren(el('div', { class: 'note bad' }, `Couldn’t save that frame: ${e.message}`));
    }
    grab.disabled = false; grab.textContent = 'Grab this frame';
  } }, 'Grab this frame');
  return [
    el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, 'Videos'),
      el('div', { class: 'video-list' }, vids.map(x => el('button', { class: x.id === v.id ? 'on' : '', onclick: () => { S.video = x.id; renderPanel(); } },
        el('img', { src: Book.url(`/thumbs/${x.id}.jpg`), alt: '' }), el('span', {}, `${Book.fmtDate(x)} · ${Math.round(x.duration)}s`)))),
      video, scrub,
      el('div', { class: 'row', style: 'justify-content:space-between' },
        el('button', { class: 'btn small', onclick: () => video.paused ? video.play() : video.pause() }, 'Play / pause'), time),
      el('div', { class: 'step' },
        el('button', { class: 'btn small', onclick: () => seek(video.currentTime - 1) }, '−1 s'),
        el('button', { class: 'btn small', onclick: () => seek(video.currentTime - 1 / fps) }, '−1 frame'),
        el('button', { class: 'btn small', onclick: () => seek(video.currentTime + 1 / fps) }, '+1 frame'),
        el('button', { class: 'btn small', onclick: () => seek(video.currentTime + 1) }, '+1 s')),
      grab, result,
      el('div', { class: 'muted', style: 'font-size:12px;margin-top:10px' }, 'Frames are taken from the original 4K video (about 8 megapixels), sharp enough for a full page.')),
    stills.length ? el('div', { class: 'section' }, el('span', { class: 'eyebrow' }, `Grabbed from this video (${stills.length})`),
      el('div', { class: 'video-list' }, stills.map(p => el('button', { onclick: () => { S.sel = { photo: p.id }; S.tab = 'selected'; renderPanel(); } },
        el('img', { src: Book.url(`/thumbs/${p.id}.jpg`), alt: '' }), el('span', {}, `${p.t.toFixed(2)} s`))))) : '',
  ];
}

// ---------- adding files from the computer ----------
const isFileDrag = e => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
const ADDABLE = /\.(jpe?g|heic|heif|png|webp|mp4|mov)$/i;
function wireFileDrop() {
  const banner = el('div', { class: 'drop-banner', hidden: true },
    el('b', {}, 'Drop photos or videos to add them to the book'),
    el('span', {}, 'On a photo: replaces it · on a page: adds to that page · anywhere else: placed by date'));
  document.body.append(banner);
  let depth = 0;
  const hide = () => { depth = 0; banner.hidden = true; };
  document.addEventListener('dragenter', e => { if (isFileDrag(e)) { depth++; banner.hidden = false; } });
  document.addEventListener('dragleave', e => { if (isFileDrag(e) && --depth <= 0) hide(); });
  document.addEventListener('dragover', e => { if (isFileDrag(e)) e.preventDefault(); });
  document.addEventListener('drop', hide, true);
  document.addEventListener('drop', e => { if (isFileDrag(e)) { e.preventDefault(); addFiles([...e.dataTransfer.files], null); } });
}
async function addFiles(files, target) {
  const ok = files.filter(f => ADDABLE.test(f.name));
  if (!ok.length) { toast('Only photos (JPG, HEIC, PNG, WebP) and videos (MP4, MOV) can be added'); return; }
  const status = el('div', { class: 'toast', role: 'status' });
  document.body.append(status);
  const added = [], errors = [];
  for (const [k, f] of ok.entries()) {
    status.textContent = `Adding ${k + 1} of ${ok.length}: ${f.name}` + (/\.(mp4|mov)$/i.test(f.name) ? ' (videos take a minute)' : '');
    try {
      const r = await fetch(Book.url('/api/import?name=') + encodeURIComponent(f.name), { method: 'POST', body: f });
      const item = await r.json();
      if (item.error) throw new Error(item.error);
      if (item.kind === 'video') S.media.videos = S.media.videos.filter(v => v.id !== item.id).concat(item);
      else { S.media.photos = S.media.photos.filter(p => p.id !== item.id).concat(item); S.mediaMap.set(item.id, item); }
      added.push(item);
    } catch (e) { errors.push(`${f.name}: ${e.message}`); }
  }
  status.remove();
  const used = usage();
  const photos = added.filter(i => i.kind === 'photo' && !used.has(i.id));
  const videos = added.filter(i => i.kind === 'video');
  let byDate = 0, onPage = 0, firstAt = null;
  if (photos.length) commit(() => {
    let queue = photos.slice();
    const page = target && S.project.pages[target.page];
    if (page && target.slot != null && typeof target.slot === 'number') { page.slots[target.slot] = newSlot(queue.shift().id); onPage++; firstAt = target.page; }
    if (page && (page.type === 'photos' || page.type === 'blank')) {
      if (page.type === 'blank') { page.type = 'photos'; page.slots = []; }
      while (queue.length && page.slots.length < 6) { setSlots(page, [...page.slots, newSlot(queue.shift().id)]); onPage++; firstAt = target.page; }
    }
    for (const p of queue) if (info(p.id).date) { const at = placeByDate(p.id); byDate++; if (firstAt == null) firstAt = at; }
  });
  const undated = photos.length - onPage - byDate;
  const parts = [];
  if (onPage) parts.push(`${onPage} on this page`);
  if (byDate) parts.push(`${byDate} placed by date`);
  if (undated) parts.push(`${undated} need a date (see “Needs a date”)`);
  if (videos.length) parts.push(`${videos.length} video${videos.length > 1 ? 's' : ''} in the Videos tab`);
  const dupes = added.length - photos.length - videos.length;
  if (dupes) parts.push(`${dupes} already in the book`);
  if (firstAt != null && !target) S.spread = spreadOf(firstAt);
  if (undated) S.filter = 'undated';
  renderAll();
  toast(parts.length ? `Added: ${parts.join(' · ')}` : 'Nothing new to add');
  if (errors.length) setTimeout(() => toast(`Couldn’t add ${errors.length}: ${errors[0]}`), 2700);
}

// ---------- export ----------
function preflightClient() {
  const issues = [], used = usage();
  const unplaced = S.media.photos.filter(p => !used.has(p.id));
  if (unplaced.length) issues.push(['warn', `${unplaced.length} photo(s) are not in the book yet (see “Not in the book” in the tray).`]);
  let soft = 0, blurry = 0, undated = 0;
  S.project.pages.forEach((p, idx) => (p.slots || []).forEach((s, i) => {
    const ppi = ppiFor(idx, i);
    if (ppi < 150) blurry++; else if (ppi < 250) soft++;
    if (!info(s.photo).date) undated++;
  }));
  if (blurry) issues.push(['bad', `${blurry} placed photo(s) are low resolution and will look blurry at their size. They’re marked with a dot in the page list.`]);
  if (soft) issues.push(['warn', `${soft} placed photo(s) may look slightly soft.`]);
  if (undated) issues.push(['warn', `${undated} placed photo(s) have no date.`]);
  return issues;
}
function bindingPicker(after) {
  const cur = S.project.book.binding || 'hardcover';
  return el('div', { class: 'row' }, Object.entries(S.specs).map(([k, sp]) =>
    el('button', { class: 'btn small' + (cur === k ? ' on' : ''), onclick: () => {
      if (cur === k) return;
      commit(() => { S.project.book.binding = k; });
      toast(k === 'paperback' ? 'Paperback: the cover is now 8.75 in tall with a thinner spine. Check the cover view.' : 'Hardcover: the cover is back to 10.25 in tall.');
      if (after) after();
    } }, sp.label)));
}
// ---------- spelling ----------
// Every piece of text that gets printed: how to read and change it, and how to show its field.
function bookTexts() {
  const b = S.project.book, out = [];
  const show = (tab, idx, sel) => () => { S.tab = tab; if (idx == null) { S.sel = null; renderAll(); } else goTo(idx, sel); };
  [['title', 'Book title'], ['subtitle', 'Subtitle'], ['contentsHeading', 'Contents heading'],
   ['dedicationHeading', 'Dedication heading'], ['signoff', 'Line under the dedication'],
   ['closingMessage', 'Closing message'], ['closingSignoff', 'Line under the closing message'], ['backText', 'Back cover text']]
    .forEach(([f, label]) => out.push({ where: `Book tab · ${label}`, input: f, show: show('book'),
      get: () => f === 'closingMessage' ? Book.closingText(b) : b[f] || '', set: v => { b[f] = v; } }));
  const seen = new Set();
  S.project.pages.forEach((pg, idx) => {
    if (pg.type === 'chapter') {
      out.push({ where: `Page ${idx + 1} · chapter title`, input: 'chapter', show: show('selected', idx),
                 get: () => pg.title || '', set: v => { pg.title = v; } });
      out.push({ where: `Page ${idx + 1} · chapter quote`, input: 'quote', show: show('selected', idx),
                 get: () => pg.quote || '', set: v => { pg.quote = v; } });
    }
    (pg.slots || []).forEach((sl, j) => {
      if (seen.has(sl.photo)) return;  // a caption belongs to the photo, so check it once
      seen.add(sl.photo);
      out.push({ where: `Page ${idx + 1} · photo caption`, input: 'caption', show: show('selected', idx, { page: idx, slot: j }),
                 get: () => info(sl.photo).caption || '', set: v => { photoOverride(sl.photo).caption = v; } });
    });
  });
  return out.filter(t => t.get().trim());
}
function openSpelling() {
  const back = el('div', { class: 'modal-back', onclick: e => { if (e.target === back) back.remove(); } });
  const body = el('div', {}, el('p', { class: 'muted' }, 'Checking…'));
  const skipped = new Set();  // "Skip" hides a word in one place until this window is closed
  const ignored = () => S.project.spellIgnore || [];
  const run = async () => {
    const texts = bookTexts();
    let res;
    try {
      const r = await fetch(Book.url('/api/spellcheck'), { method: 'POST', body: JSON.stringify({ texts: texts.map(t => t.get()) }) });
      res = await r.json();
      if (!r.ok) throw new Error(res.error);
    } catch (e) {
      body.replaceChildren(el('div', { class: 'note bad' },
        e.message && !/fetch/i.test(e.message) ? e.message : 'Lost contact with the designer window. Is it still open?'));
      return;
    }
    const ign = new Set(ignored().map(w => w.toLowerCase())), items = [];
    res.results.forEach((errs, k) => errs.forEach(e => {
      if (!ign.has(e.word.toLowerCase()) && !skipped.has(texts[k].where + '\n' + e.word))
        items.push({ t: texts[k], text: texts[k].get(), ...e });
    }));
    render(items, texts.length);
  };
  const fix = (it, replacement) => {
    const cur = it.t.get();
    const at = cur.substr(it.start, it.length) === it.word ? it.start : cur.indexOf(it.word);
    if (at >= 0) {
      let from = at;
      if (it.kind === 'repeat') while (from > 0 && /\s/.test(cur[from - 1])) from--;  // take the space before it too
      commit(() => it.t.set(cur.slice(0, from) + replacement + cur.slice(at + it.length)));
    }
    run();
  };
  const showMe = it => {
    back.remove();
    it.t.show();
    requestAnimationFrame(() => {
      const f = $(`[data-input="${it.t.input}"]`);
      if (!f) return;
      const at = f.value.substr(it.start, it.length) === it.word ? it.start : Math.max(0, f.value.indexOf(it.word));
      f.focus(); f.setSelectionRange(at, at + it.length);
    });
  };
  const context = it => {
    const a = Math.max(0, it.start - 40), z = Math.min(it.text.length, it.start + it.length + 40);
    return el('div', { class: 'spell-ctx' }, a ? '…' : '', it.text.slice(a, it.start),
      el('mark', {}, it.word), it.text.slice(it.start + it.length, z), z < it.text.length ? '…' : '');
  };
  const item = it => el('li', {},
    el('div', { class: 'spell-where' }, it.t.where), context(it),
    el('div', { class: 'row' },
      it.kind === 'repeat'
        ? el('button', { class: 'btn small spell-fix', onclick: () => fix(it, '') }, `Remove the repeated “${it.word}”`)
        : it.suggestions.length
          ? it.suggestions.slice(0, 4).map(sg => el('button', { class: 'btn small spell-fix', title: `Change to “${sg}”`, onclick: () => fix(it, sg) }, sg))
          : el('span', { class: 'muted', style: 'font-size:12px' }, 'No suggestions.')),
    el('div', { class: 'row spell-actions' },
      it.kind === 'repeat' ? '' : el('button', { class: 'btn small', title: 'Never flag this word again (for names, places, nicknames)',
        onclick: () => { commit(() => { S.project.spellIgnore = [...ignored(), it.word]; }); run(); } }, 'Ignore this word'),
      el('button', { class: 'btn small', title: 'Leave it as it is here', onclick: () => { skipped.add(it.t.where + '\n' + it.word); run(); } }, 'Skip'),
      el('button', { class: 'btn small', title: 'Close this window and select the word where you can edit it', onclick: () => showMe(it) }, 'Show me')));
  const render = (items, n) => {
    const ign = ignored();
    body.replaceChildren(
      items.length
        ? el('p', { class: 'muted' }, `${items.length} possible ${items.length === 1 ? 'mistake' : 'mistakes'} in ${n} pieces of text. Click a suggestion to fix it. Names and nicknames can show up here too: “Ignore this word” stops flagging that word anywhere in the book.`)
        : el('div', { class: 'note ok' }, `No spelling mistakes found. Checked ${n} pieces of text: every caption, chapter title and quote, plus the title, dedication, closing and back cover text.`),
      items.length ? el('ul', { class: 'spell-list' }, items.map(item)) : '',
      ign.length ? el('div', { class: 'muted', style: 'font-size:12px;margin-top:14px' }, `Ignored words: ${ign.join(', ')} · `,
        el('button', { class: 'linkish', onclick: () => { commit(() => { delete S.project.spellIgnore; }); run(); } }, 'stop ignoring them')) : '',
      el('div', { class: 'row', style: 'margin-top:16px' },
        el('button', { class: 'btn', onclick: () => { skipped.clear(); body.replaceChildren(el('p', { class: 'muted' }, 'Checking…')); run(); } }, 'Check again'),
        el('button', { class: 'btn', onclick: () => back.remove() }, 'Close')));
  };
  back.append(el('div', { class: 'modal', role: 'dialog', 'aria-label': 'Check spelling' }, el('h2', {}, 'Check spelling'), body));
  document.body.append(back);
  run();
}
function openExport() {
  const back = el('div', { class: 'modal-back', onclick: e => { if (e.target === back) back.remove(); } });
  const body = el('div');
  const issues = preflightClient();
  const go = async docs => {
    $$('.modal .go').forEach(b => { b.disabled = true; });
    await fetch(Book.url('/api/export?docs=') + docs, { method: 'POST' });
    const t0 = Date.now();
    const list = el('ol', { class: 'steps' }), overall = el('div', { class: 'muted', style: 'font-size:12px' });
    const log = el('pre', {}, 'Starting…');
    body.replaceChildren(
      el('p', { class: 'muted' }, 'This takes a few minutes. You can keep this window open and wait; closing the designer window would stop it.'),
      list, overall, el('details', { style: 'margin-top:10px' }, el('summary', { class: 'muted', style: 'font-size:12px;cursor:pointer' }, 'Details'), log));
    const poll = setInterval(async () => {
      let st;
      try { st = await (await fetch(Book.url('/api/export'))).json(); }
      catch { overall.textContent = 'Lost contact with the designer window. Is it still open?'; return; }
      renderSteps(list, st);
      overall.textContent = `Running for ${clock((Date.now() - t0) / 1000)}`;
      log.textContent = st.log.join('\n');
      if (!st.running && st.result) { clearInterval(poll); showResult(body, st.result, log); }
    }, 1000);
  };
  const start = el('button', { class: 'btn primary go', onclick: () => go('interior,cover') }, 'Create both PDFs');
  const only = el('div', { class: 'row', style: 'margin-top:10px' },
    el('span', { class: 'muted', style: 'font-size:12px' }, 'Redo just one file:'),
    el('button', { class: 'btn small go', onclick: () => go('cover') }, 'Only the cover'),
    el('button', { class: 'btn small go', onclick: () => go('interior') }, 'Only the interior'));
  body.append(
    el('div', { class: 'field' }, el('span', {}, 'Binding'), bindingPicker(() => { back.remove(); openExport(); })),
    el('p', { class: 'muted' }, 'Creates two files in this book’s “Lulu Upload” folder, then checks them against Lulu’s requirements: page size and bleed, 300–600 PPI images, embedded fonts, no transparency, text inside the safety margins, and a spine sized for the page count.'),
    issues.length ? el('div', {}, issues.map(([cls, m]) => el('div', { class: 'note ' + cls }, m))) : el('div', { class: 'note ok' }, 'Nothing to fix before exporting.'),
    el('div', { class: 'row', style: 'margin-top:16px' }, start, el('button', { class: 'btn', onclick: () => back.remove() }, 'Close')), only);
  back.append(el('div', { class: 'modal', role: 'dialog', 'aria-label': 'Export for Lulu' }, el('h2', {}, 'Export for Lulu'), body));
  document.body.append(back);
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// The export checklist: tick for done, spinner for the running step (with its timer), circle for the rest.
function renderSteps(list, st) {
  list.replaceChildren(...st.steps.map(s => {
    const took = s.ended && s.started ? s.ended - s.started : null, so = s.started ? st.now - s.started : 0;
    const detail = [];
    if (s.state === 'running') {
      detail.push(`${clock(so)} so far`);
      if (s.expect) detail.push(`last time about ${clock(s.expect)}`);
    } else if (s.state === 'done' && took >= 1) detail.push(clock(took));
    const li = el('li', { class: 'xs ' + s.state },
      el('span', { class: 'mark', 'aria-hidden': 'true' }, s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : ''),
      el('span', { class: 'what' }, s.label, detail.length ? el('span', { class: 'when' }, ' · ' + detail.join(' · ')) : ''));
    if (s.state === 'running' && s.total) {
      li.append(el('div', { class: 'xbar' }, el('i', { style: `width:${(100 * s.done / s.total).toFixed(1)}%` })),
        el('div', { class: 'hint' }, `${s.done} of ${s.total} photos`));
    } else if (s.state === 'running' && s.id.startsWith('write')) {
      li.append(el('div', { class: 'xbar busy' }, el('i')),
        el('div', { class: 'hint' }, 'This is the longest step and shows no progress while it works. It’s normal for it to sit here for a few minutes.'));
    } else if (s.state === 'running') li.append(el('div', { class: 'xbar busy' }, el('i')));
    return li;
  }));
}
function showResult(body, res, log) {
  if (res.error) { body.append(el('div', { class: 'note bad' }, res.error)); return; }
  body.replaceChildren(
    el('div', { class: 'note ' + (res.ok ? 'ok' : 'bad') }, !res.ok ? 'Some checks failed. Details below.'
      : res.files.interior && res.files.cover ? 'Both files passed every Lulu check. Ready to upload.'
      : `The ${res.files.cover ? 'cover' : 'interior'} passed every Lulu check. The other file wasn’t touched.`),
    log,
    el('h2', { style: 'margin-top:18px;font-size:15px' }, 'Uploading to Lulu'),
    el('ol', {},
      el('li', {}, 'On lulu.com choose ', el('b', {}, 'Create → Print Book'), ' (keep it private / “for personal use”).'),
      el('li', {}, 'Format: ', el('b', {}, 'US Letter Landscape, 11 × 8.5 in'), ', ', el('b', {}, 'Premium Color'), ', ', el('b', {}, res.bindingLabel || 'Hardcover casewrap'), ', and the paper and finish you prefer.'),
      res.files.interior ? el('li', {}, 'Upload ', el('b', {}, res.files.interior.split(/[\\/]/).pop()), ' as the interior.') : '',
      res.files.cover ? el('li', {}, 'For the cover, choose ', el('b', {}, 'Upload your cover'), ' and upload ', el('b', {}, res.files.cover.split(/[\\/]/).pop()),
        `. Lulu calculates a ${res.spine} in spine for ${res.pages} pages, and the file is already sized for that.`) : '',
      el('li', {}, 'Order one copy first to proof it, then order the rest.')),
    el('div', { class: 'row', style: 'margin-top:14px' },
      el('button', { class: 'btn primary', onclick: () => fetch(Book.url('/api/open-output'), { method: 'POST' }) }, 'Open the Lulu Upload folder'),
      el('button', { class: 'btn', onclick: () => body.closest('.modal-back').remove() }, 'Close')));
}

boot();
