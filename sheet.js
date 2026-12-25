// Read-only canvas preview. Only disclosure state is shared with the outline.
'use strict';
const CardSheet = (() => {
  const $ = s => document.querySelector(s);
  const sheet = $('#cardSheet'), band = $('#sheetBand'), body = $('#sheetBody');
  const title = $('#sheetTitle'), full = $('#sheetFull'), rows = $('#sheetRows');
  const wide = matchMedia('(min-width:900px) and (pointer:fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const returns = new Map();
  let page = '', id = '', drag = null, motion = null, entering = false;
  const busy = () => !!drag || !!motion || entering;

  function part(parent, name, text = '', tag = 'span') {
    const el = document.createElement(tag);
    el.className = name; el.textContent = text; parent.append(el);
    return el;
  }
  function children(parent) {
    return kids(parent).flatMap(it => it.title.trim() ? [it] : children(it.id));
  }
  function appendRows(container, list) {
    for (const it of list) {
      const sub = children(it.id), closed = isCollapsed(it);
      const row = part(container, 'sheet-row', '', 'div');
      if (sub.length) {
        const toggle = part(row, 'tog', closed ? '▸' : '▾', 'button');
        toggle.setAttribute('aria-expanded', String(!closed));
        toggle.setAttribute('aria-label', closed ? '展開' : '折りたたむ');
        toggle.onclick = () => { setCollapsed(it, !closed); refresh(); };
      } else part(row, 'tog');
      part(row, sub.length ? 'dot kids' : 'dot', '•');
      const box = part(row, 'box'), mark = part(row, 'mk');
      paint(part(row, 't', '', 'div'), it.title, false);
      displayMarkers(it, row, box, mark, part(row, 'due'), part(row, 'el'));
      if (sub.length && !closed) appendRows(part(container, 'ch', '', 'div'), sub);
    }
  }
  function layout() {
    if (!id || busy()) return;
    const top = $('#canvas').getBoundingClientRect().top;
    sheet.style.top = wide.matches ? top + 'px' : '50%';
    // As the sheet reaches the top, leave room for the outline's navigation.
    band.style.minHeight = wide.matches ? '' : 'max(0px, calc(100% - ' + (innerHeight - top) + 'px))';
    full.hidden = title.scrollHeight <= title.clientHeight + 1;
  }
  function refresh() {
    const scroll = body.scrollTop;
    paint(title, items.get(id).title.trim() || '（無題）', false);
    full.replaceChildren(...Array.from(title.childNodes, n => n.cloneNode(true)));
    rows.replaceChildren();
    appendRows(rows, children(id));
    layout();
    body.scrollTop = scroll;
  }
  function open(map, card, restored) {
    if (busy() || !alive(items.get(card.dataset.id))) return;
    const scroll = restored?.scroll ?? (id === card.dataset.id ? body.scrollTop : 0);
    page = map; id = card.dataset.id;
    $('.canvas-card.reading')?.classList.remove('reading');
    card.classList.add('reading');
    document.body.classList.add('reading');
    sheet.hidden = false;
    refresh();
    body.scrollTop = scroll;
    if (!restored) CanvasStage.reveal(card, wide.matches ? Infinity : sheet.getBoundingClientRect().top);
  }
  function close() {
    if (!id) return;
    motion?.cancel(); motion = drag = null; entering = false;
    page = id = '';
    sheet.hidden = true;
    document.body.classList.remove('reading');
    $('.canvas-card.reading')?.classList.remove('reading');
    rows.replaceChildren();
    CanvasStage.releaseRender();
  }
  // Called after the destination list and breadcrumbs are in the DOM, before paint.
  function afterRender(map) {
    if (entering && root === id && !map) {
      const offset = $('#list').getBoundingClientRect().top - body.getBoundingClientRect().top;
      outlineFrame.scrollTop = offset + body.scrollTop - (full.hidden ? 0 : full.offsetHeight + 12);
      close();
      return;
    }
    if (page && page !== map) close();
    if (!map || busy()) return;
    const saved = returns.get(map);
    returns.delete(map);
    const target = id || saved?.id;
    if (!target) return;
    const card = [...$('#canvasWorld').children].find(c => c.dataset.id === target);
    if (!card) close();
    else if (id) { card.classList.add('reading'); refresh(); }
    else open(map, card, saved);
  }
  function enter() {
    if (!alive(items.get(id)) || root !== page) { close(); return; }
    entering = true;
    returns.set(page, {id, scroll:body.scrollTop});
    CanvasStage.choose(id, 'outline');
    location.hash = encodeURIComponent(id);
  }
  function settle(target) {
    const from = sheet.getBoundingClientRect().top;
    const finish = () => {
      motion = null;
      if (target === 0) enter();
      else if (target === 1) close();
      else { layout(); CanvasStage.releaseRender(); }
    };
    if (wide.matches) { finish(); return; }
    sheet.style.top = target * 100 + '%';
    if (reduced.matches || from === sheet.getBoundingClientRect().top) { finish(); return; }
    motion = sheet.animate([{top:from + 'px'}, {top:sheet.style.top}], {duration:220, easing:'ease-out'});
    motion.onfinish = finish;
  }

  band.onpointerdown = e => {
    if (wide.matches || busy() || e.button !== 0 || e.target.closest('button')) return;
    band.setPointerCapture(e.pointerId);
    drag = {pointer:e.pointerId, y:e.clientY, top:sheet.getBoundingClientRect().top, samples:[e]};
  };
  band.onpointermove = e => {
    if (drag?.pointer !== e.pointerId) return;
    const top = drag.top + e.clientY - drag.y;
    sheet.style.top = Math.max(0, Math.min(innerHeight, top)) + 'px';
    drag.samples.push(e);
    while (drag.samples.length > 1 && e.timeStamp - drag.samples[0].timeStamp > 90) drag.samples.shift();
  };
  function release(e) {
    if (drag?.pointer !== e.pointerId) return;
    const {y, top, samples} = drag;
    drag = null;
    const dy = e.clientY - y;
    if (e.type !== 'pointerup' || Math.abs(dy) < 6) { settle(.5); return; }
    // A stationary pointerup often arrives a frame after the last movement.
    const first = samples[0], last = samples.at(-1);
    const end = last.clientY === e.clientY && e.timeStamp - last.timeStamp < 40 ? last : e;
    const dt = end.timeStamp - first.timeStamp;
    const speed = dt > 0 && dt <= 110 ? (end.clientY - first.clientY) / dt : 0;
    const nearest = Math.max(0, Math.min(1, Math.round((top + dy) / innerHeight * 2) / 2));
    settle(Math.abs(speed) >= .4 ? (speed < 0 ? 0 : 1) : nearest);
  }
  band.onpointerup = band.onpointercancel = band.onlostpointercapture = release;
  $('#sheetEnter').onclick = () => { if (!busy()) settle(0); };
  $('#sheetClose').onclick = close;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !entering) close(); });
  new ResizeObserver(layout).observe($('#canvas'));
  window.addEventListener('resize', layout);
  return {open, close, busy, afterRender};
})();
