// INDRANOTE PWA prototype (stage 1). 2026-12-21 Claude.
// Data lives in the Google Sheet "項目台帳_試験用" (sheet Items). The screen works from a local copy first
// and writes changes back in the background ("local first"). All sheet access is in the Store section,
// so the storage can be swapped later (e.g. to JSON files) by replacing that section only.
'use strict';

const CONF = {
  clientId: '1043559292943-iqfcouf6kkpaume7pdjbfeuf6h840tq6.apps.googleusercontent.com',
  sheetId: '1y959n5oYC8mmANTcTZYsfL-P1ZKR6-yerFBiTE0m-kk',
  sheet: 'Items',
  scope: 'https://www.googleapis.com/auth/spreadsheets',
};
const COLS = ['id','title','body','parent','order','check','status','due','review','doneAt','estMin','contextUrl','docsId','createdAt','updatedAt','deletedAt','oldId','oldProject','startedAt','finishedAt','color'];
const LASTCOL = 'U';

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const nowIso = () => new Date().toISOString();
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); };
const newId = () => 'I-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2,6).toUpperCase();
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
let toastTimer = 0;
function toast(msg, actLabel, act) {
  const t = $('#toast'); t.textContent = msg;
  if (actLabel) { const b = document.createElement('button'); b.textContent = actLabel; b.style.cssText = 'margin-left:10px;background:none;border:1px solid var(--on-toast);color:var(--on-toast);border-radius:6px;padding:2px 8px'; onOutlineClick(b, () => { t.style.display = 'none'; act(); }); t.appendChild(b); }
  t.style.display = 'block'; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = 'none', 5000);
}

// ---------- local state ----------
const items = new Map();            // id -> item
let dirty = new Set(lsGet('in.dirty', []));
const collapsed = new Set(lsGet('in.collapsed', []));
const openDays = new Set(lsGet('in.openDays', []));
for (const it of lsGet('in.items', [])) items.set(it.id, it);
function persist() { lsSet('in.items', [...items.values()]); lsSet('in.dirty', [...dirty]); }
function blank(id) { const o = {}; COLS.forEach(c => o[c] = ''); o.id = id; return o; }
const alive = it => it && !it.deletedAt;
const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
function kids(pid) { return [...items.values()].filter(it => alive(it) && (it.parent || '') === (pid || '')).sort((a,b) => num(a.order) - num(b.order) || a.createdAt.localeCompare(b.createdAt)); }
function hasKids(id) { for (const it of items.values()) if (alive(it) && it.parent === id) return true; return false; }

// ---------- date rows ----------
function validDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const dayId = day => 'I-DAY-' + day;
function dateFromId(id) {
  if (!id.startsWith('I-DAY-')) return '';
  const day = id.slice(6);
  return validDay(day) ? day : '';
}
function dateOf(it) {
  return it && (dateFromId(it.id) || (!it.parent && validDay(it.title) ? it.title : '')) || '';
}
function futureHomeDate(it, day = today()) {
  const date = alive(it) && !it.parent && dateOf(it);
  return date > day ? date : '';
}
function findDay(day) {
  let first = null;
  for (const it of items.values()) {
    if (!alive(it) || dateOf(it) !== day) continue;
    if (!first || it.createdAt < first.createdAt || (it.createdAt === first.createdAt && it.id < first.id)) first = it;
  }
  return first;
}
// A deleted date row whose notes are still alive would hide them (e.g. this device undid its own first note
// while another device had written on the same day). Such a date row is brought back.
function reviveDays() {
  for (const it of [...items.values()]) if (it.deletedAt && dateFromId(it.id) && hasKids(it.id)) { restoreDayRow(it, dateFromId(it.id)); save(it); }
}
function restoreDayRow(it, day) { // back from the trash: its title may have been emptied and its old place is out of date
  if (!it.title.trim()) it.title = day;
  if (!alive(items.get(it.parent))) it.parent = '';
  if (!it.parent) it.order = newDayOrder(day);
  it.deletedAt = '';
}
function isCollapsed(it) { return dateOf(it) ? !openDays.has(it.id) : collapsed.has(it.id); }
function setCollapsed(it, close) {
  if (dateOf(it)) {
    if (close) openDays.delete(it.id); else openDays.add(it.id);
    lsSet('in.openDays', [...openDays]);
  } else {
    if (close) collapsed.add(it.id); else collapsed.delete(it.id);
    lsSet('in.collapsed', [...collapsed]);
  }
}
function newDayOrder(day) {
  const top = kids('');
  // next to the nearest date, so that date rows typed by hand out of order do not mislead it
  let older = -1, newer = -1;
  for (const [i, it] of top.entries()) {
    const date = dateOf(it);
    if (!date) continue;
    if (date < day) { if (older < 0 || date > dateOf(top[older])) older = i; }
    else if (newer < 0 || date <= dateOf(top[newer])) newer = i;
  }
  const index = older >= 0 ? older : newer + 1;
  const before = top[index - 1], after = top[index];
  const low = before ? num(before.order) : -Infinity;
  const high = after ? num(after.order) : Infinity;
  if (!before && !after) return '1';
  if (!after && Number.isFinite(low + 1) && low + 1 > low) return String(low + 1);
  if (after && high - 1 < high && high - 1 > low) return String(high - 1);
  const middle = low / 2 + high / 2;
  if (Number.isFinite(middle) && middle > low && middle < high) return String(middle);
  renumber(top);
  return String(before && after ? index + 0.5 : before ? index + 1 : 0);
}

// ---------- undo ----------
const undoStack = [], redoStack = [];
let pending = null; // snapshots gathered during one action
function touch(it) { // call before changing an item
  if (pending && !pending.has(it.id)) pending.set(it.id, items.has(it.id) ? { ...items.get(it.id) } : null);
}
function act(fn) { // one user action = one undo step
  pending = new Map();
  try { fn(); } finally { if (pending.size) { undoStack.push(pending); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; } pending = null; }
}
function createOrRestoreDay(day) {
  const row = items.get(dayId(day)) || blank(dayId(day));
  touch(row);
  restoreDayRow(row, day);
  save(row);
  return row;
}
function save(it) {
  const newCard = draft === it && creating?.id === it.id;
  if (newCard && !it.title.trim()) return;
  Tags.invalidate();
  let refreshDayControls = false;
  if (draft === it) {
    touch(it);
    const parent = it.parent;
    const day = !alive(items.get(parent)) && (dateFromId(parent) || dateOf(items.get(parent)));
    if (day) {
      const existing = findDay(day);
      const dateRow = existing || createOrRestoreDay(day);
      it.parent = dateRow.id;
      if (root === parent) {
        if (root !== dateRow.id) replaceRoot(dateRow.id);
        refreshDayControls = !existing || root !== parent;
      }
    }
    const siblings = kids(it.parent);
    if (siblings.length) it.order = String(draftFirst ? num(siblings[0].order) - 1 : num(siblings.at(-1).order) + 1);
    draftFirst = false;
    elOf(it.id)?.removeAttribute('data-draft');
    draft = null;
  }
  it.updatedAt = nowIso(); if (!it.createdAt) it.createdAt = it.updatedAt; items.set(it.id, it); dirty.add(it.id); persist(); scheduleSync();
  if (newCard) {
    $('#panelEnter').disabled = false;
    if (creating.inline) {
      const ref = items.get(creating.after);
      if (alive(ref) && ref.parent === it.parent) {
        const rows = kids(it.parent).filter(x=>x!==it);
        rows.splice(rows.indexOf(ref)+1,0,it);
        renumber(rows);
      }
    } else creating.parent = it.parent;
  }
  if (refreshDayControls) updateViewBar(CanvasStage.mode(root) === 'canvas');
  Pins.changed();
  Tasks.changed();
  if (!CanvasStage.editing() && (SideEditor.active() || creating)) CanvasStage.scheduleCards();
}
function changedCaret(before, after) {
  let same = 0;
  while (same < Math.min(before.length,after.length) && before.at(-1-same) === after.at(-1-same)) same++;
  return after.length - same;
}
function restore(snap) { // put items back to a snapshot; returns the snapshot of how they were just before
  const back = new Map();
  if (snap.wire) {
    CanvasStage.restoreLine(snap,back);
    return back;
  }
  if (snap.move) {
    CanvasStage.restoreMove(snap,back);
    return back;
  }
  for (const [id, before] of snap) {
    const cur = items.get(id); back.set(id, cur && !(before === null && cur.deletedAt) ? { ...cur } : null);
    if (before === null) { if (cur && !cur.deletedAt) { cur.deletedAt = nowIso(); save(cur); } }
    // Map deletion changes only the trash flag. Preserve later edits from sync.
    else if (snap.mapSelection && cur) save({...cur, deletedAt:before.deletedAt});
    else save({ ...before });
  }
  // Undo can remove the new line that owns the caret. Restore its screen
  // anchor on the surviving line, without adding anything to the ledger.
  if (snap.lineCaret && snap.get(focusId) === null && document.activeElement === elOf(focusId)) {
    focusId = snap.lineCaret.id;
    focusOff = snap.lineCaret.offset;
  }
  if (snap.formatCaret && snap.formatCaret.id === focusId) {
    const {id, before, after} = snap.formatCaret;
    back.formatCaret = {id, before:after, after:before};
    focusOff = before;
  }
  if (snap.mapSelection) {
    const {map, select, inverse} = snap.mapSelection;
    back.mapSelection = {map, select:inverse, inverse:select};
    if (root === map && !$('#canvas').hidden && !CanvasStage.editing()) {
      CanvasStage.select(select);
      // The sidebar shows the selected row, but only once that row is back.
      if (alive(items.get(select))) SideEditor.follow(select);
    }
  }
  if (snap.statusAction) back.statusAction = snap.statusAction;
  return back;
}
function undo() { const snap = undoStack.pop(); if (!snap) { toast('取り消せる操作はありません'); return; } redoStack.push(restore(snap)); reviveDays(); renderAfterHomeAction(snap.keys(), snap.formatCaret?.id !== focusId); }
function redo() { const snap = redoStack.pop(); if (!snap) { toast('やり直せる操作はありません'); return; } undoStack.push(restore(snap)); reviveDays(); renderAfterHomeAction(snap.keys(), snap.formatCaret?.id !== focusId); }

// ---------- task marker (Logseq style) ----------
function state(it) {
  if (it.status === '中止') return 'cancel';
  if (it.check === '済' || it.status === '完了') return 'done';
  if (it.status === '進行中') return 'now';
  if (it.status === '再検討') return 'review';
  if (it.status === '次の一手' || it.check === '未') return 'later';
  return 'none';
}
function setReview(it) { it.review = ''; it.check = '未'; it.status = '再検討'; it.doneAt = ''; it.finishedAt = ''; }
function setCancel(it) { it.review = ''; it.check = ''; it.status = '中止'; it.doneAt = today(); if (it.startedAt && !it.finishedAt) it.finishedAt = nowIso(); }
function setNow(it) { if (state(it) !== 'now') { it.review = ''; it.check = '未'; it.status = '進行中'; it.startedAt = nowIso(); it.finishedAt = ''; it.doneAt = ''; } }
function setLater(it) { it.check = '未'; it.status = '次の一手'; it.doneAt = ''; it.startedAt = ''; it.finishedAt = ''; it.review = ''; }
function setDone(it) { it.review = ''; it.check = '済'; it.status = '完了'; it.doneAt = today(); if (it.startedAt && !it.finishedAt) it.finishedAt = nowIso(); }
function setNone(it) { it.check = ''; it.status = ''; it.doneAt = ''; it.startedAt = ''; it.finishedAt = ''; it.due = ''; it.review = ''; }
function cycleCheck(it) { // toolbar button: none -> LATER -> done -> none
  const s = state(it);
  if (s === 'none') setLater(it); else if (s === 'done' || s === 'cancel') setNone(it); else setDone(it);
}
function toggleBox(it) { const s = state(it); if (s === 'done' || s === 'cancel') setLater(it); else setDone(it); }
function elapsed(it) {
  if (!it.startedAt) return '';
  const end = it.finishedAt ? Date.parse(it.finishedAt) : (state(it) === 'now' ? Date.now() : 0);
  if (!end) return '';
  let s = Math.max(0, Math.round((end - Date.parse(it.startedAt)) / 1000));
  if (s < 60) return s + 's'; const m = Math.round(s / 60); if (m < 60) return m + 'm';
  const h = Math.floor(m / 60); if (h < 24) return h + 'h' + (m % 60 ? (m % 60) + 'm' : ''); return Math.floor(h / 24) + 'd';
}
// Keep existing events as events. Only a new due date promotes a note to LATER.
function setDue(it, value) {
  const scheduled = it.due && !it.status;
  it.due = value;
  if (scheduled) return;
  if (it.due && !it.status) { it.status = '次の一手'; if (!it.check) it.check = '未'; }
  if (!it.status) { it.due = ''; it.review = ''; }
  if (it.status !== '再検討') it.review = '';
  if (it.status === '完了' || it.status === '中止') { if (!it.doneAt) it.doneAt = today(); if (it.status === '完了') it.check = '済'; }
  else it.doneAt = '';
  if (it.status === '進行中' && !it.startedAt) it.startedAt = nowIso();
}

// ---------- view ----------
function hashRoot() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch (_) { return ''; }
}
let root = hashRoot();
// Keep only app page IDs. Replacing a virtual date must not add a back step.
let trail = history.state?.indranoteTrail ?? [];
const back = $('#btnBack'), forward = $('#btnForward');
// A fresh direct visit starts its own history even in a reused tab.
let navIndex = history.state?.navIndex ?? trail.length;
let navEnd = navIndex;
try {
  if (history.state?.navIndex != null) navEnd = Math.max(navIndex, Number(sessionStorage.getItem('in.navEnd')) || 0);
  else sessionStorage.setItem('in.navEnd', String(navEnd));
} catch {}
function updateForward() {
  forward.hidden = back.hidden || !CardSheet.wide.matches;
  forward.disabled = navIndex >= navEnd;
}
CardSheet.wide.addEventListener('change', updateForward);
function clearForward() {
  navEnd = navIndex;
  try { sessionStorage.setItem('in.navEnd', String(navEnd)); } catch {}
  updateForward();
}
function newEntry() {
  navIndex++;
  clearForward();
  return navIndex;
}
function pushPage(state, id) {
  history.pushState({...state, navIndex:newEntry()}, '', '#' + encodeURIComponent(id));
}
function finishNavigationEdit() {
  CanvasStage.finish();
  if (focusId) flushText(focusId);
  for (const id of Object.keys(textTimers)) flushText(id);
  document.activeElement?.blur();
}
forward.onclick = () => {
  finishNavigationEdit();
  history.forward();
};
window.addEventListener('popstate', e => {
  if (e.state?.navIndex == null) return; // new hash entries are numbered on hashchange
  finishNavigationEdit();
  if (hashRoot() !== root) SideEditor.rememberPanel();
  const samePage = hashRoot() === root && navIndex !== e.state.navIndex;
  navIndex = e.state.navIndex;
  updateForward();
  if (samePage && e.state.viewMode && !e.state.searchVisit && !e.state.searchOrigin) {
    trail = e.state.indranoteTrail;
    CanvasStage.choose(root, e.state.viewMode);
    focusId = homeEditId = null;
    render();
  }
});
back.onclick = () => {
  finishNavigationEdit();
  if (navIndex > 0) return history.back();
  SideEditor.finish();
  homeEditId = focusId = null;
  replaceRoot(trail.length ? trail.at(-1) : items.get(root)?.parent || '', trail.slice(0, -1));
  SideEditor.restoreMap(root);
  render();
};
function replaceRoot(id, previous = trail) {
  trail = previous;
  root = id;
  history.replaceState({...history.state, navIndex, indranoteTrail: trail}, '', '#' + encodeURIComponent(id));
}
function openDay(day) {
  location.hash = encodeURIComponent(findDay(day)?.id || dayId(day));
}
function alignDayRoot() { // only when the row itself is missing: a second row of the same day must stay reachable
  if (alive(items.get(root))) return;
  const day = dateFromId(root) || dateOf(items.get(root));
  const match = day && findDay(day);
  if (match && match.id !== root) {
    if (creating?.parent === root) CanvasStage.choose(match.id, 'canvas');
    if (draft?.parent === root) draft.parent = match.id;
    replaceRoot(match.id);
  }
}
// Header and map breadcrumbs share the same screen-space boundary.
function safeTop() {
  const header = document.querySelector('header');
  const crumbs = $('#crumbs');
  const mapPath = document.body.classList.contains('canvas-mode') && !crumbs.hidden;
  return Math.max(header.getBoundingClientRect().bottom,
    $('#dayNav').getBoundingClientRect().bottom,
    mapPath ? crumbs.getBoundingClientRect().bottom : 0) + 8;
}
function safeBottom() {
  return Math.min(document.body.getBoundingClientRect().bottom,
    $('#memo').getBoundingClientRect().top || Infinity,
    $('#tb').getBoundingClientRect().top || Infinity);
}
const wideHeader = matchMedia('(min-width:800px) and (pointer:fine)');
function arrangeDays() {
  if (wideHeader.matches) $('#dayBack').after($('#dayToday'));
  else $('#viewSwitch').after($('#dayToday'));
}
arrangeDays();
wideHeader.addEventListener('change', arrangeDays);
const dayInput = $('#dayInput');
const dayBack = $('#dayBack'), dayNext = $('#dayNext'), dayToday = $('#dayToday');
function updateViewBar(canvasMode) {
  CanvasStage.controls(root === Tasks.page || root === Cards.page ? null : root, canvasMode);
  const signedOut = !$('#login').hidden;
  back.hidden = dayToday.hidden = signedOut;
  back.disabled = !root && !trail.length && !navIndex;
  updateForward();
  $('#viewBar').hidden = signedOut || !root || root === Tasks.page || root === Cards.page;
  const day = dateFromId(root) || dateOf(items.get(root));
  if (!canvasMode) outlineFrame.style.removeProperty('--safe-top');
  drawPageHeading(canvasMode, day);
  const current = today();
  dayToday.setAttribute('aria-pressed', String(day === current));
  dayBack.hidden = dayNext.hidden = $('#dayCalendar').hidden = $('#dayPick').hidden = !day || signedOut;
  if (!day || signedOut) DayPanel.close();
  if (!day) return;
  const dates = new Set([current]);
  for (const it of items.values()) {
    const date = alive(it) && dateOf(it);
    if (date) dates.add(date);
  }
  const ordered = [...dates].sort();
  const nextIndex = ordered.findIndex(date => date >= day);
  const previous = nextIndex < 0 ? ordered.at(-1) : ordered[nextIndex - 1];
  const next = nextIndex < 0 ? undefined : ordered[nextIndex + (ordered[nextIndex] === day ? 1 : 0)];
  dayBack.disabled = !previous; dayBack.onclick = () => openDay(previous);
  dayNext.disabled = !next; dayNext.onclick = () => openDay(next);
}
dayToday.onclick = () => openDay(today());
dayInput.addEventListener('focus', () => { dayInput.value = dateFromId(root) || dateOf(items.get(root)); });
dayInput.addEventListener('click', () => {
  try { dayInput.showPicker?.(); } catch (_) { /* The native input remains clickable. */ }
});
dayInput.addEventListener('change', () => {
  const day = dayInput.value;
  if (!/^(19|20|21)/.test(day) || !validDay(day)) return;
  dayInput.blur();
  openDay(day);
});
// The browser places its own date popup and may cut it off at the window edge.
// On the Mac the app's month calendar hangs from the button and stays inside.
const DayPanel = (() => {
  const pick = $('#dayPick'), panel = $('#dayPanel');
  function place() {
    const b = pick.getBoundingClientRect(), top = b.bottom + 10;
    panel.style.top = top + 'px';
    panel.style.maxHeight = Math.max(120, innerHeight - top - 8) + 'px';
    panel.style.left = Math.max(8, Math.min(b.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 8)) + 'px';
  }
  function close(back) {
    if (panel.hidden) return;
    panel.hidden = true;
    pick.setAttribute('aria-expanded', 'false');
    if (back) pick.focus();
  }
  function open() {
    const day = dateFromId(root) || dateOf(items.get(root));
    panel.hidden = false;
    pick.setAttribute('aria-expanded', 'true');
    Tasks.monthCalendar(panel, day, value => { close(); openDay(value); }, () => close(true), '', place);
    panel.querySelector('.monthGrid [aria-pressed]')?.focus();
  }
  pick.onclick = () => panel.hidden ? open() : close(true);
  panel.addEventListener('keydown', e => {
    // Keys belong to the calendar, not to the card selected behind it.
    e.stopPropagation();
    const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7}[e.key];
    if (!step) return;
    e.preventDefault();
    const days = [...panel.querySelectorAll('.monthGrid button')], at = days.indexOf(document.activeElement);
    days[at < 0 ? 0 : Math.max(0, Math.min(days.length - 1, at + step))].focus();
  });
  window.addEventListener('keydown', e => {
    if (panel.hidden || e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault(); e.stopImmediatePropagation();
    close(true);
  }, true);
  document.addEventListener('pointerdown', e => {
    if (!panel.contains(e.target) && !pick.contains(e.target)) close();
  }, true);
  window.addEventListener('hashchange', () => close());
  window.addEventListener('resize', () => { if (!panel.hidden) pick.offsetWidth ? place() : close(); });
  return {close};
})();
let focusId = null, focusOff = 0;
// A canvas title uses the outline draft until the first non-empty input.
// Keep subsequent keystrokes in the same undo step while this editor is open.
let creating = null;
function beginCard(inline = false) {
  draft = blank(newId());
  draft.parent = root;
  draft.order = '1';
  draftFirst = false;
  creating = {id:draft.id, parent:root, inline};
  if (!inline) Memo.openCard();
}
function writeCard(value) {
  if (!creating) return;
  const it = editableItem(creating.id);
  if (!it || it.deletedAt || it.title === value || (isDraft(it.id) && !value.trim())) return;
  const write = () => { it.title = value; save(it); };
  if (isDraft(it.id) && !pending) act(write);
  else write();
}
function finishCard() {
  if (!creating) return;
  const id = creating.id, it = items.get(id);
  if (isDraft(id)) draft = null;
  creating = null;
  CanvasStage.scheduleCards();
  // Text typed and then erased (or a cancelled conversion) must not leave an empty card.
  if (alive(it) && !it.title.trim() && !kids(id).length) {
    if (undoStack.at(-1)?.get(id) === null) undoStack.pop();
    it.deletedAt = nowIso();
    save(it);
  }
}
let draft = null, draftFirst = false, clearingList = false;
let homeEditId = null;
const isDraft = id => draft !== null && draft.id === id;
const editableItem = id => isDraft(id) ? draft : items.get(id);
const outlineFrame = $('#outlineFrame');

// Keep native scrollIntoView aligned with the same boundary as caret scrolling.
const headerSize = new ResizeObserver(() => {
  if (!document.body.classList.contains('canvas-mode')) {
    outlineFrame.style.setProperty('--safe-top', (safeTop() - document.body.getBoundingClientRect().top) + 'px');
  }
});
headerSize.observe($('header'));
headerSize.observe($('#dayNav'));

const pageTitle = $('#pageTitle'), barTitle = $('#title');
const titleObserver = new IntersectionObserver(entries => {
  // At zero overlap the edges can still touch (isIntersecting is true).
  const last = entries[entries.length - 1];
  barTitle.classList.toggle('covered', !pageTitle.hidden && last.intersectionRatio > 0);
}, {root:outlineFrame, threshold:[0, 0.000001]});
titleObserver.observe(pageTitle);

function drawPageHeading(canvasMode, day) {
  const item = items.get(root);
  const label = root === Cards.page ? 'カード' : root === Tasks.page ? 'タスク'
    : alive(item) ? linkLabel(item.title) : dateFromId(root) || 'INDRANOTE';
  const crumbs = $('#crumbs');
  crumbs.hidden = !!day || $('#viewBar').hidden;
  if (!crumbs.hidden) {
    const parent = items.get(item?.parent);
    const link = crumbs.firstElementChild || crumbs.appendChild(document.createElement('a'));
    link.href = parent ? '#' + encodeURIComponent(parent.id) : '#';
    link.onclick = canvasMode && parent ? e => {
      e.preventDefault();
      CanvasStage.centreOn(parent.id,true);
    } : null;
    link.textContent = '../' + (parent ? linkLabel(parent.title) : 'ホーム');
  }
  barTitle.textContent = label;
  pageTitle.textContent = label;
  const wasHidden = pageTitle.hidden;
  pageTitle.hidden = canvasMode || $('#viewBar').hidden;
  if (pageTitle.hidden) barTitle.classList.remove('covered');
  else if (wasHidden) {
    // Hidden and shown again within one frame leaves the ratio unchanged: ask for a fresh report.
    titleObserver.unobserve(pageTitle);
    titleObserver.observe(pageTitle);
  }
}
let renderedRoot, renderedOutline, restoringFocus = false;
let taskScroll = 0;
if (root === Tasks.page) {
  try { taskScroll = Number(sessionStorage.getItem('in.taskScroll')) || 0; } catch (_) {}
}
outlineFrame.addEventListener('scroll', () => {
  if (renderedRoot === Tasks.page) taskScroll = outlineFrame.scrollTop;
});
window.addEventListener('pagehide', () => {
  if (root === Tasks.page) {
    try { sessionStorage.setItem('in.taskScroll', outlineFrame.scrollTop); } catch (_) {}
  }
});
// Only observe outline editors. Keep controls outside contenteditable and measure
// natural scrollHeight even when the visible box is clipped to three lines.
const TitleFold = (() => {
  const opened = new Set();
  const pending = new Set();
  let frame;
  const observer = new ResizeObserver(entries => {
    for (const {target, contentRect} of entries) {
      if (contentRect.width && target !== document.activeElement) pending.add(target);
    }
    if (pending.size && !frame) frame = requestAnimationFrame(measure);
  });
  function measure() {
    frame = 0;
    const changes = [];
    for (const t of pending) {
      if (!t.isConnected || t === document.activeElement) continue;
      const button = t.parentElement.nextElementSibling;
      const content = t.scrollHeight - 8;
      if (!button?.matches('.titleToggle') && content <= 28) continue;
      const height = parseFloat(getComputedStyle(t).lineHeight);
      const long = content > height * 4.5;
      if (!long && !button?.matches('.titleToggle')) continue;
      const clipped = long && !opened.has(t.dataset.id);
      const hidden = [];
      if (clipped) {
        const bottom = t.getBoundingClientRect().top + 4 + 3 * height;
        for (const link of t.querySelectorAll('[tabindex]')) {
          if (link.getBoundingClientRect().top >= bottom) hidden.push(link);
        }
      }
      changes.push({t, long, clipped, hidden});
    }
    pending.clear();
    for (const {t, long, clipped, hidden} of changes) {
      let button = t.parentElement.nextElementSibling;
      if (!button?.matches('.titleToggle')) button = null;
      if (!long) button?.remove();
      else if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'titleToggle';
        onOutlineClick(button, () => {
          if (opened.has(t.dataset.id)) {
            if (document.activeElement === t) t.blur();
            opened.delete(t.dataset.id);
            pending.add(t);
            measure();
          } else open(t);
        });
        t.parentElement.after(button);
      }
      show(t, !clipped);
      for (const link of hidden) link.tabIndex = -1;
    }
  }
  function show(t, full) {
    t.classList.toggle('clipped', !full);
    for (const link of t.querySelectorAll('[tabindex="-1"]')) link.tabIndex = 0;
    const button = t.parentElement.nextElementSibling;
    if (button?.classList.contains('titleToggle')) {
      button.textContent = full ? '閉じる' : '続き';
      button.setAttribute('aria-expanded', full);
    }
  }
  function open(t) {
    opened.add(t.dataset.id);
    show(t, true);
  }
  function begin(changed) {
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    pending.clear();
    if (changed) opened.clear();
  }
  function watch(t) {
    pending.add(t);
    observer.observe(t);
    t.addEventListener('focus', () => open(t));
    t.addEventListener('blur', () => {
      if (t.isConnected && !clearingList) {
        observer.unobserve(t);
        observer.observe(t);
      }
    });
  }
  return {begin, watch, open, measure};
})();

function render(keepHomeCaret = true) {
  if (StatusMenu.active()) StatusMenu.close();
  if (Tasks.picking()) Tasks.closeCalendar();
  const card = Cards.target();
  const listPage = root === Tasks.page || root === Cards.page;
  const previousTop = outlineFrame.scrollTop;
  const active = document.activeElement;
  if (keepHomeCaret && (card || !SideEditor.target()) && focusId && active === elOf(focusId)) focusOff = caret(active);
  alignDayRoot();
  // Text typed within the last 400ms is newer than the item: keep it before the old rows are removed.
  for (const id of Object.keys(textTimers)) act(() => flushText(id));
  const virtualDay = !alive(items.get(root)) && dateFromId(root);
  if (!listPage && root && !virtualDay && !alive(items.get(root))) {
    if (items.get(root)?.deletedAt) replaceRoot('');
    else root = '';
  }
  if (!listPage && root && !virtualDay && CanvasStage.mode(root) === 'canvas' && Tasks.inTrash(items.get(root))) replaceRoot('');
  const canvasMode = $('#login').hidden && !listPage && CanvasStage.mode(root) === 'canvas';
  const inline = CanvasStage.editing();
  if (inline && (!canvasMode || inline.map !== root || !CardSheet.wide.matches)) CanvasStage.finish();
  if (creating && (!canvasMode || creating.parent !== root)) {
    Memo.closeCard();
    finishCard();
  }
  SideEditor.prepare(canvasMode ? root : null);
  const panel = SideEditor.active(), parent = SideEditor.target();
  TitleFold.begin(renderedRoot !== root || renderedOutline !== parent || (canvasMode && !panel));
  const list = $('#list');
  // Removing a focused editor can fire blur before the old DOM is detached.
  clearingList = true;
  list.textContent = '';
  if (panel) $('#panelTitle').replaceChildren();
  if (card) $('#cardHeading').replaceChildren();
  clearingList = false;
  updateViewBar(canvasMode);
  list.style.display = (listPage && !card) || canvasMode && !panel ? 'none' : '';
  const writingCard = creating && isDraft(creating.id);
  if (!writingCard && ((canvasMode && !panel) || draft?.parent !== parent)) draft = null;
  if (!canvasMode) CanvasStage.hide();
  const index = Tasks.indexRows();
  if (!writingCard && (card || (!listPage && (!canvasMode || panel)))) {
    const day = today();
    const rows = virtualDay ? [] : index.children.get(parent) || [];
    const top = parent ? [...rows] : rows.filter(it => it.id === homeEditId || !futureHomeDate(it, day));
    if (!top.length && (panel || lsGet('in.pulled', false) || (parent ? !virtualDay : rows.length))) {
      if (!draft) { draft = blank(newId()); draft.parent = parent; draft.order = '1'; }
      top.push(draft);
    } else if ((card && draft) || (pickerOpen && isDraft(pickFor))) {
      if (draftFirst) top.unshift(draft); else top.push(draft);
    } else {
      draft = null;
    }
    for (const it of top) list.appendChild(node(it, false, index.children));
    if (!card && parent && !virtualDay) list.appendChild(backlinks(parent));
  }
  if (canvasMode) CanvasStage.draw(root, index.children);
  SideEditor.draw();
  if (card) Cards.heading();
  TitleFold.measure();
  if (!CanvasStage.editing() && (!canvasMode || panel) && focusId && !pickerOpen && document.activeElement !== dayInput) {
    restoringFocus = true;
    try { focusItem(focusId, focusOff); } finally { restoringFocus = false; }
  }
  Tasks.draw(index);
  outlineFrame.scrollTop = SideEditor.scroll(renderedRoot === root && renderedOutline === parent ? previousTop : 0);
  if (root === Tasks.page && renderedRoot !== root) outlineFrame.scrollTop = taskScroll;
  Cards.draw(index, renderedRoot, previousTop);
  Tasks.reveal();
  renderedOutline = parent;
  renderedRoot = root;
  Pins.draw();
  CardSheet.afterRender(canvasMode ? root : null);
}

function announceHiddenDay(id, date) {
  toast(date + ' は、当日までホームに出ません', '開く', () => { location.hash = encodeURIComponent(id); });
}
function renderAfterHomeAction(ids, keepHomeCaret = false) {
  const t = focusId && elOf(focusId);
  const row = items.get(focusId);
  if (keepHomeCaret && t && !t.dataset.painted && alive(row) && editorTitle(t) !== row.title) {
    focusOff = changedCaret(editorTitle(t), row.title);
    keepHomeCaret = false;
  }
  CanvasStage.refreshEdit();
  let hiddenId, date;
  if (!SideEditor.target()) for (const id of ids) {
    if (id === homeEditId || !elOf(id)) continue;
    date = futureHomeDate(items.get(id));
    if (date) { hiddenId = id; break; }
  }
  if (hiddenId && focusId === hiddenId) {
    const wrap = elOf(hiddenId).closest('.row').parentElement;
    const rows = [...$('#list').querySelectorAll('.row')];
    const at = rows.findIndex(row => row.dataset.id === hiddenId);
    const next = rows.slice(at + 1).find(row => !wrap.contains(row)) || rows[at - 1];
    focusId = next?.dataset.id || null;
    focusOff = null;
    if (!focusId) showTb(false);
  }
  render(keepHomeCaret);
  queueReveal();
  if (hiddenId) announceHiddenDay(hiddenId, date);
}
function finishHomeEdit(id) {
  if (Search.isOpen() || !id || homeEditId !== id || pickerOpen || hashRoot() !== root) return;
  homeEditId = null;
  const date = !SideEditor.target() && futureHomeDate(editableItem(id));
  const t = date && elOf(id);
  if (!t) return;
  if (focusId === id) {
    focusId = null;
    showTb(false);
  }
  t.closest('.row').parentElement.remove();
  if (!$('#list').firstElementChild) render();
  announceHiddenDay(id, date);
}
// rows elsewhere that link to [[id]] or show ((id)) — like Logseq's "Linked References"
function backlinks(id) {
  const box = document.createElement('div'); box.className = 'backs';
  const refs = [...items.values()].filter(x => alive(x) && x.title && (x.title.includes('[[' + id + ']]') || x.title.includes('((' + id + '))')))
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const h = document.createElement('div'); h.className = 'bh'; h.textContent = 'この行へのリンク（' + refs.length + '）'; box.appendChild(h);
  for (const x of refs) {
    const d = document.createElement('div'); d.className = 'bi';
    const path = []; let p = items.get(x.parent); while (p) { path.unshift(plainTitle(p.title).replace(REF, '…') || '（無題）'); p = items.get(p.parent); }
    if (path.length) { const sm = document.createElement('small'); sm.textContent = path.join(' › '); d.appendChild(sm); }
    const tx = document.createElement('div'); paint(tx, x.title); d.appendChild(tx);
    d.onclick = e => { if (e.target.classList.contains('lnk') || e.target.classList.contains('emb')) return; SideEditor.visit(x.parent || x.id); };
    box.appendChild(d);
  }
  return box;
}
const COLORS = ['yellow', 'red', 'green', 'blue', 'purple', 'gray'];
function colorOf(it) { const c = String(it.color || '').trim().toLowerCase(); return COLORS.includes(c) ? c : ''; } // an unknown value is kept, but not shown
function showColor(el, it) { const c = colorOf(it); if (c) el.dataset.color = c; else delete el.dataset.color; }
function displayMarkers(current, row, box, mk, due, time) {
  const s = state(current);
  row.classList.toggle('has-mk', s !== 'none');
  row.classList.toggle('done', s === 'done');
  row.classList.toggle('cancel', s === 'cancel');
  showColor(row, current);
  box.textContent = s === 'done' ? '✓' : s === 'cancel' ? '×' : '';
  mk.textContent = StatusMenu.label(current);
  mk.classList.toggle('review', current.status === '再検討');
  due.textContent = (current.due || '').slice(5).replace('-', '/');
  due.classList.toggle('late', !!current.due && current.due < today());
  due.hidden = !current.due || s === 'done';
  time.textContent = elapsed(current);
  time.hidden = !time.textContent;
}
function node(it, heading = false, children, inline = false) {
  const wrap = document.createElement('div');
  const row = document.createElement('div'); row.className = 'row'; row.dataset.id = it.id;
  const k = children ? children.has(it.id) : hasKids(it.id), col = isCollapsed(it);
  const tog = document.createElement('span'); tog.className = 'tog'; tog.textContent = k ? (col ? '▸' : '▾') : '';
  if (col && k && Cards.target()) tog.classList.add('folded');
  tog.onclick = () => { if (!k) return; setCollapsed(it, !col); render(); };
  const dot = document.createElement('span'); dot.className = 'dot' + (k ? ' kids' : ''); dot.textContent = '•';
  dot.onclick = () => { if (!isDraft(it.id)) SideEditor.visit(it.id); };
  const box = document.createElement('span'); box.className = 'box';
  const mk = document.createElement('span'); mk.className = 'mk';
  const t = document.createElement('div'); t.className = 't'; t.contentEditable = 'true'; t.dataset.id = it.id; paint(t, it.title, {styled:!heading});
  originalText.set(t, it.title);
  if (!inline) TitleFold.watch(t);
  if (isDraft(it.id)) t.dataset.draft = '';
  const due = document.createElement('span'); due.className = 'due';
  const time = document.createElement('span'); time.className = 'el';
  const updateMarkers = () => {
    const current = editableItem(it.id);
    displayMarkers(current, row, box, mk, due, time);
  };
  const updateTask = toggle => {
    const current = editableItem(it.id);
    act(() => { touch(current); toggle(current); save(current); });
    updateMarkers();
  };
  onOutlineClick(box, () => updateTask(toggleBox));
  onOutlineClick(mk, () => StatusMenu.open(it.id, mk));
  updateMarkers();
  // the ⌘ menu opens when the character just typed before the caret is "/" or "／".
  // (iPhone's Japanese keyboard sends it through text composition, so the typed key itself can't be relied on)
  let lastLen = it.title.length;
  const slashCheck = () => {
    const txt = t.textContent, grew = txt.length > lastLen; lastLen = txt.length;
    if (cmd && cmd.id === it.id) { const q = cmdQuery(t); if (q === null) closeCmd(); else { cmd.end = cmd.start + 1 + q.length; cmd.sel = 0; fillCmd(q); } return; }
    if (!grew) return; const off = caret(t);
    if (off > 0 && /[\/／]/.test(txt[off - 1])) openCmd(it.id, off - 1);
  };
  t.addEventListener('input', e => {
    onText(it.id, t);
    if (!e.isComposing && (!heading || inline)) {
      const {style} = lineFormat(t.textContent);
      if (style) t.dataset.format = style;
      else delete t.dataset.format;
    }
    if (inline && !e.isComposing && e.data?.endsWith('[') && t.textContent.slice(0,caret(t)).endsWith('[[')) {
      openPicker('lnk');
      return;
    }
    slashCheck();
  });
  t.addEventListener('compositionend', () => setTimeout(slashCheck, 0));
  Tags.bind(t);
  t.addEventListener('keydown', e => onKey(e, it.id, t));
  t.addEventListener('mousedown', e => editPainted(t, e));
  t.addEventListener('focus', () => {
    focusId = it.id;
    if (t.dataset.painted) {
      t.textContent = originalText.get(t);
      delete t.dataset.painted;
      focusItem(it.id, null);
    }
    showTb(true);
  });
  t.addEventListener('blur', e => {
    const menu = cmd;
    if (menu?.id === it.id) setTimeout(() => {
      const a = document.activeElement;
      if (cmd === menu && a !== elOf(it.id) && !a?.classList.contains('cdate')) closeCmd();
    }, 120);
    if (CanvasStage.editor(it.id) === t || pickerOpen || clearingList) return;
    if (homeEditId === it.id) {
      flushText(it.id);
      if (!homePress && !e.relatedTarget?.closest('#tb, #picker')) setTimeout(() => {
        const active = document.activeElement;
        if (active !== elOf(it.id) && !active?.closest('#tb, #picker')) finishHomeEdit(it.id);
      }, 0);
    } else flushText(it.id);
    const cur = editableItem(it.id);
    if (cur) {
      originalText.set(t, cur.title);
      paint(t, cur.title, {styled:!heading});
      showResource(row, cur);
    }
  });
  t.addEventListener('blur', () => setTimeout(() => { const a = document.activeElement; if (!pickerOpen && !a?.matches('.t, .cdate, #dueIn')) showTb(false); }, 150));
  t.addEventListener('paste', e => onPaste(e, it.id, t));
  t.addEventListener('drop', e => {
    if (!hasImage(e.dataTransfer)) return;
    e.preventDefault(); toast(imageNotice);
  });
  row.append(tog, dot, box, mk, t, due, time);
  showResource(row, it);
  wrap.appendChild(row);
  if (!heading && k && !col) { const ch = document.createElement('div'); ch.className = 'ch'; for (const c of children.get(it.id)) ch.appendChild(node(c, false, children)); wrap.appendChild(ch); }
  return wrap;
}
function elOf(id) { return CanvasStage.editor(id) || document.querySelector('.row[data-id="' + CSS.escape(id) + '"] .t'); }
// Wait for the press to activate its target before removing a row above it.
let homePress = false;
document.addEventListener('pointerdown', () => { homePress = !!homeEditId; }, true);
for (const event of ['pointerup', 'pointercancel']) document.addEventListener(event, () => { homePress = false; }, true);
document.addEventListener('click', e => {
  const id = homeEditId;
  if (!id || e.target.closest('#tb, #picker, .resource, .web') || elOf(id)?.contains(e.target)) return;
  setTimeout(() => {
    if (homeEditId !== id || hashRoot() !== root) return;
    const t = elOf(id);
    if (document.activeElement === t && futureHomeDate({ ...editableItem(id), title: editorTitle(t) })) t.blur();
    if (document.activeElement === t) return;
    finishHomeEdit(id);
  }, 0);
}, true);
// [[ID]] = link to another row, ((ID)) = show another row's text here. Shown as raw text while editing (as in Logseq).
const REF = /\[\[(I-[A-Za-z0-9-]+)\]\]|\(\((I-[A-Za-z0-9-]+)\)\)/g;
let outlinePress = null;
document.addEventListener('pointerdown', e => {
  const target = e.target.closest?.('.titleToggle, .resource, .web, .tag, .lnk, .emb, .box, .mk, #searchResults button, #tasks button, #mapTasks button, #cardGrid button, #taskCalendar button, #toast button, #sideTasks');
  if (target) outlinePress = { target, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  else if (outlinePress) outlinePress.moved = true;
}, true);
function trackOutlinePress(e) {
  const p = outlinePress;
  if (p?.id === e.pointerId && (e.type === 'pointercancel' || Math.hypot(e.clientX - p.x, e.clientY - p.y) >= 8)) p.moved = true;
}
for (const event of ['pointermove', 'pointerup', 'pointercancel']) document.addEventListener(event, trackOutlinePress, true);
function onOutlineClick(target, action) {
  const keepFocus = e => { e.preventDefault(); e.stopPropagation(); };
  target.onpointerdown = keepFocus;
  target.onmousedown = keepFocus;
  target.onclick = e => {
    e.stopPropagation();
    const moved = e.detail && outlinePress?.target === target && outlinePress.moved;
    outlinePress = null;
    if (!moved) action();
  };
}
function isWebUrl(value) {
  if (!/^https?:\/\/[^/?#\s]/i.test(value) || /[\s\\<>"\x00-\x1f]/.test(value)) return false;
  try { return !!new URL(value).hostname; } catch { return false; }
}

// Parse references first so a neighbouring URL cannot swallow their delimiters.
function* titleParts(text) {
  let start = 0;
  for (const ref of text.matchAll(REF)) {
    yield* webParts(text.slice(start, ref.index));
    yield {raw:ref[0], id:ref[1] || ref[2], kind:ref[1] ? 'lnk' : 'emb'};
    start = ref.index + ref[0].length;
  }
  yield* webParts(text.slice(start));
}
function* webParts(text) {
  let start = 0;
  const pattern = /https?:\/\/[!#$%&'()*+,/:;=?@A-Z0-9_.~\[\]-]+/gi;
  let m;
  while ((m = pattern.exec(text))) {
    let balance = 0, end = 0;
    for (const c of m[0]) {
      if (c === '(') balance++;
      if (c === ')' && --balance < 0) break;
      if (c === ',' && /^https?:\/\//i.test(m[0].slice(end + 1))) break;
      end++;
    }
    pattern.lastIndex = m.index + end;
    const raw = m[0].slice(0, end).replace(/[.,]+$/, '');
    if (!isWebUrl(raw)) continue;
    if (m.index > start) yield {raw:text.slice(start, m.index)};
    yield {raw, kind:'web'};
    start = m.index + raw.length;
  }
  if (start < text.length) yield {raw:text.slice(start)};
}
function webLabel(url) {
  const label = url.replace(/^https:\/\//i, '').replace(/^(http:\/\/)?www\./i, '$1');
  if (label.length <= 30) return label;
  const slash = label.lastIndexOf('/', 28);
  return label.slice(0, slash < 7 ? 29 : slash + 1) + '…';
}
function bindWebLink(el, url) {
  const open = () => {
    if (!isWebUrl(url)) return;
    for (const id of Object.keys(textTimers)) act(() => flushText(id));
    window.open(url, '_blank', 'noopener');
  };
  onOutlineClick(el, open);
  if (el.tagName === 'SPAN') {
    el.setAttribute('role', 'link');
    el.tabIndex = 0;
    el.onkeydown = e => {
      e.stopPropagation(); // The parent editor handles Tab and Backspace as row commands.
      if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) open(); }
    };
  }
}
function showResource(row, it) {
  row.querySelector('.resource')?.remove();
  const url = it?.contextUrl?.trim();
  if (!url || !isWebUrl(url) || /[,;|、，；]https?:\/\//i.test(url)) return;
  const key = url.replace(/\/$/, '');
  for (const part of parseTitle(it.title).parts) {
    if (part.kind === 'web' && part.raw.replace(/\/$/, '') === key) return;
  }
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'resource'; button.textContent = '↗';
  button.setAttribute('aria-label', '資料を開く');
  bindWebLink(button, url);
  row.append(button);
}
// Keep offsets in the stored string (UTF-16, as used by Range and slice).
const divider = text => /^-{3,}$/.test(text);
function lineFormat(text) {
  const prefix = /^(#{1,6}|>) (?=\s*\S)/.exec(text)?.[0] || '';
  const style = divider(text) ? 'rule' : !prefix ? '' :
    prefix === '> ' ? 'quote' : prefix === '# ' ? 'large' : 'small';
  return {prefix, style};
}
function parseTitle(text) {
  const {prefix, style} = lineFormat(text);
  const parts = [], pairs = [];
  let offset = prefix.length, open = -1;
  function add(raw, kind, id) {
    if (raw) parts.push({raw, kind, id, start:offset});
    offset += raw.length;
  }
  if (style === 'rule') return {prefix, style, parts, pairs};
  for (const part of titleParts(text.slice(offset))) {
    const {raw, kind, id} = part;
    if (kind) {
      // A final closing delimiter may be consumed by the URL tokenizer.
      if (kind === 'web' && open >= 0 && raw.endsWith('**') && isWebUrl(raw.slice(0,-2))) {
        add(raw.slice(0,-2), kind);
        pairs.push([open, offset]);
        add('**');
        open = -1;
      } else add(raw, kind, id);
      continue;
    }
    let from = 0;
    for (const m of raw.matchAll(/\[\[[^\n]*?\]\]|\(\([^\n]*?\)\)|\*\*|[\r\n]/g)) {
      add(raw.slice(from, m.index));
      if (m[0] === '**') {
        if (open < 0) open = offset;
        else {
          if (text.slice(open+2, offset).trim()) pairs.push([open, offset]);
          open = -1;
        }
      } else if (m[0].length === 1) open = -1;
      add(m[0]);
      from = m.index + m[0].length;
    }
    add(raw.slice(from));
  }
  let i = 0, bold = false;
  const visible = parts.filter(part => {
    const pair = pairs[i];
    if (pair && part.start === pair[bold ? 1 : 0]) {
      if (bold) i++;
      bold = !bold;
      return false;
    }
    part.bold = bold;
    return true;
  });
  return {prefix, style, pairs, parts:Tags.split(text, visible)};
}
function plainTitle(text) {
  if (!/^(?:#|>|---)|\*\*/.test(text)) return text;
  return parseTitle(text).parts.map(p => p.raw).join('');
}
// The name of a row seen from elsewhere (links, headers, breadcrumbs). Lines drawn on the canvas
// leave links at the end of a title: drop those, and never show a raw ID for the others.
const TAIL_LINKS = /(?:\s*\[\[I-[A-Za-z0-9-]+\]\])+\s*$/;
function linkLabel(title) {
  const short = text => { const s = text.replace(TAIL_LINKS, ''); return s.trim() ? s : text; };
  return short(plainTitle(title || '')).replace(REF, (_, a, b) => {
    const ref = items.get(a || b);
    return alive(ref) ? short(plainTitle(ref.title)).replace(REF, '…') || '（無題）' : '（削除済み）';
  }) || '（無題）';
}
const sourceOffsets = new WeakMap();
function paint(t, text, {refs = true, urls = true, styled = true} = {}) {
  delete t.dataset.painted;
  delete t.dataset.format;
  if (!/^(?:>|---)|[#＃]|\*\*|https?:\/\//i.test(text) && !text.match(REF)) { t.textContent = text; return; }
  const {parts, style, pairs} = parseTitle(text);
  if (!style && !pairs.length && !parts.some(part => part.kind)) { t.textContent = text; return; }
  if (styled && style) t.dataset.format = style;
  if (style || pairs.length) t.dataset.painted = '1';
  t.textContent = '';
  for (const {raw, id, kind, bold, start} of parts) {
    const sp = document.createElement('span');
    if (styled && bold) sp.classList.add('bold');
    sourceOffsets.set(sp, {start, length:raw.length, whole:!!kind});
    if (!kind) { sp.textContent = raw; t.append(sp); continue; }
    sp.classList.add(kind);
    if (kind === 'tag') {
      sp.textContent = raw;
      onOutlineClick(sp, () => Search.tag(raw));
    } else if (kind === 'web') {
      sp.textContent = webLabel(raw);
      if (urls) bindWebLink(sp, raw);
    } else {
      const ref = items.get(id);
      sp.textContent = alive(ref) ? linkLabel(ref.title) : '（削除済み）';
      if (refs) onOutlineClick(sp, () => {
        if (!alive(items.get(id))) return;
        SideEditor.visit(id);
        const heading = $('#panelTitle .t[data-id]');
        if (heading?.dataset.id === id) TitleFold.open(heading);
      });
    }
    t.appendChild(sp);
    t.dataset.painted = '1';
  }
}
// Measure before focus replaces the shortened labels with the original text.
function editPainted(t, e) {
  if (!t.dataset.painted || e.button !== 0 || e.target.closest('.web,.tag,.lnk,.emb')) return;
  const pos = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const range = pos ? null : document.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = pos?.offsetNode || range?.startContainer, offset = pos?.offset ?? range?.startOffset;
  if (!node || !t.contains(node)) return;
  const child = node === t ? t.childNodes[offset] : node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  const source = child && sourceOffsets.get(child);
  // A link's label is shorter than its source: go before or after it, never inside.
  const at = !source ? originalText.get(t).length
    : source.start + (node === t || !offset ? 0 : source.whole ? source.length : offset);
  e.preventDefault();
  focusItem(t.dataset.id, at);
}
function caret(t) { const sel = getSelection(); if (!sel.rangeCount) return 0; const r = sel.getRangeAt(0); const pre = r.cloneRange(); pre.selectNodeContents(t); pre.setEnd(r.startContainer, r.startOffset); return pre.toString().length; }
// Correct the caret after focus or keyboard resizing, without fighting manual scrolling.
function revealCaret() {
  const t = document.activeElement, sel = getSelection();
  if (!t?.matches('#list .row .t, #cardHeading .t') || !sel.rangeCount || !t.contains(sel.focusNode)) return;
  const range = document.createRange();
  range.setStart(sel.focusNode, sel.focusOffset);
  const rect = range.getClientRects()[0] || t.getBoundingClientRect();
  const frame = outlineFrame.getBoundingClientRect();
  const top = outlineFrame.parentNode === document.body ? Math.max(frame.top, safeTop()) : frame.top;
  const bottom = Math.min(frame.bottom, safeBottom());
  const margin = Cards.target() ? 12 : 6;
  if (rect.top < top) outlineFrame.scrollTop += rect.top - top - margin;
  else if (rect.bottom > bottom) outlineFrame.scrollTop += rect.bottom - bottom + margin;
}
let revealFrame, keyboardTimer;
function queueReveal() {
  cancelAnimationFrame(revealFrame);
  revealFrame = requestAnimationFrame(revealCaret);
}
function manualScroll() {
  cancelAnimationFrame(revealFrame);
  clearTimeout(keyboardTimer);
  keyboardTimer = 0;
}
for (const event of ['touchmove', 'wheel', 'pointerdown']) {
  outlineFrame.addEventListener(event, manualScroll, {passive:true});
}
document.addEventListener('focusin', e => {
  if (!restoringFocus && e.target.matches('.row .t')) queueReveal();
});
function focusItem(id, off) {
  const t = elOf(id); if (!t) return; t.focus({preventScroll:true});
  const len = t.textContent.length; off = Math.max(0, Math.min(off == null ? len : off, len));
  const r = document.createRange();
  const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
  let remaining = off, tn = walker.nextNode();
  while (tn && remaining > tn.length) { remaining -= tn.length; tn = walker.nextNode(); }
  if (tn) r.setStart(tn, remaining); else r.setStart(t, 0);
  r.collapse(true); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  focusId = id; focusOff = off;
}
function visibleOrder() { return [...document.querySelectorAll('#list .row')].map(r => r.dataset.id); }

// Measure the raw editor text after focus has expanded any link markup.
function caretPositions(t) {
  const positions = [];
  const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let offset = 0;
  for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
    const nodeStart = offset;
    for (const char of tn.data) {
      r.setStart(tn, offset - nodeStart);
      r.setEnd(tn, offset - nodeStart + char.length);
      const rect = r.getClientRects()[0];
      if (rect?.height) {
        positions.push({ offset, x: rect.left, y: rect.top });
        if (char !== '\n') positions.push({ offset: offset + char.length, x: rect.right, y: rect.top });
      }
      offset += char.length;
    }
  }
  return positions;
}
function moveBetweenRows(e, id, t) {
  const sel = getSelection();
  if (cmd || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !sel.isCollapsed || !sel.rangeCount || !t.contains(sel.anchorNode)) return;
  const direction = e.key === 'ArrowUp' ? -1 : 1;
  const here = sel.getRangeAt(0).getClientRects()[0];
  if (here?.height && caretPositions(t).some(p => (p.y - here.top) * direction > 1)) return;
  const order = visibleOrder();
  const nextId = order[order.indexOf(id) + direction];
  if (!nextId) return;
  e.preventDefault();
  const offset = caret(t);
  focusItem(nextId, offset);
  if (!here?.height) return;
  const positions = caretPositions(elOf(nextId));
  if (!positions.length) return;
  const edge = positions.reduce((y, p) => direction < 0 ? Math.max(y, p.y) : Math.min(y, p.y), positions[0].y);
  const nearest = positions.filter(p => Math.abs(p.y - edge) <= 1)
    .reduce((a, b) => Math.abs(b.x - here.left) < Math.abs(a.x - here.left) ? b : a);
  focusItem(nextId, nearest.offset);
}

// ---------- typing ----------
const textTimers = {};
// A pull can replace the item while the old text is still focused. A blur
// without an edit must not write that old text back over the remote change.
const originalText = new WeakMap();
const editorTitle = t => t.textContent.replace(/\u200b/g, '');
function onText(id, t) { // text edits: no re-render (keeps Japanese input intact)
  if (CanvasStage.input(t)) {
    clearTimeout(textTimers[id]);
    delete textTimers[id];
    return;
  }
  if (!CanvasStage.editor(id)) queueReveal();
  if (creating?.id === id && !creating.inline) flushText(id, t);
  if (SideEditor.active()) {
    if (!CanvasStage.editor(id)) CanvasStage.scheduleCards();
    if (SideEditor.editingTitle(id)) $('#panelPath').lastElementChild.textContent = linkLabel(editorTitle(t));
  }
  if (homeEditId !== id) finishHomeEdit(homeEditId);
  const it = editableItem(id);
  if (!SideEditor.target() && it && futureHomeDate({ ...it, title: editorTitle(t) })) homeEditId = id;
  clearTimeout(textTimers[id]);
  if (!$('#tasks').hidden) Tasks.changed();
  if (creating?.id === id && !creating.inline) return;
  textTimers[id] = setTimeout(() => { delete textTimers[id]; act(() => flushText(id, t)); }, 400);
}
function flushText(id, t = elOf(id)) {
  const it = editableItem(id);
  if (!t || !it || t.dataset.painted) return;
  clearTimeout(textTimers[id]); delete textTimers[id];
  if (t.textContent === originalText.get(t)) return;
  const v = editorTitle(t);
  if (v === originalText.get(t)) return;
  const editing = CanvasStage.editing();
  if (editing?.t === t && !editing.finishing && !v.trim() && !kids(id).length) return;
  const conflict = editing?.t === t && editing.source !== it && it.title !== originalText.get(t);
  originalText.set(t, v);
  if (v === it.title) return;
  if (editing?.t === t && (editing.rescue || conflict || Tasks.inTrash(it))) {
    // Preserve both versions if sync replaced the edited row before local save.
    if (v.trim()) {
      const copy = editing.rescue ||= blank(newId());
      copy.title = v;
      copy.parent = alive(items.get(it.parent)) && !Tasks.inTrash(items.get(it.parent)) ? it.parent : '';
      copy.order ||= String(num(kids(copy.parent).at(-1)?.order) + 1);
      touch(copy);
      save(copy);
      toast('別の端末で変更されたため、入力を別の行に保存しました');
    }
    return;
  }
  if (editing?.t === t) editing.source = it;
  if (creating?.id === id) { writeCard(v); return; }
  const write = () => { touch(it); it.title = v; save(it); };
  if (pending) write(); else act(write);
}
function siblingsOf(it) { return kids(it.parent); }
function renumber(list) { list.forEach((x, i) => { if (num(x.order) !== i + 1) { touch(x); x.order = String(i + 1); save(x); } }); }
function insertAfter(ref, it) { // place it right after ref among ref's siblings
  const sib = siblingsOf(ref); const i = sib.findIndex(x => x.id === ref.id); sib.splice(i + 1, 0, it); it.parent = ref.parent; renumber(sib);
}
function onKey(e, id, t) {
  if (e.isComposing || e.keyCode === 229 || CanvasStage.editing()?.composing) return;
  if (cmd && cmd.id === id) {
    const list = cmdMatches(cmdQuery(t) || '');
    const first = cmdQuery(t) ? -1 : list.findIndex(c => 'color' in c), onColor = first >= 0 && cmd.sel >= first; // the colours are one line in the open menu
    if (onColor && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); cmd.sel = Math.min(list.length - 1, Math.max(first, cmd.sel + (e.key === 'ArrowRight' ? 1 : -1))); fillCmd(''); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); const down = e.key === 'ArrowDown';
      if (onColor) cmd.sel = down ? 0 : first - 1;
      else if (first >= 0 && !down && cmd.sel === 0) cmd.sel = first;
      else cmd.sel = (cmd.sel + (down ? 1 : -1) + list.length) % Math.max(1, list.length);
      fillCmd(cmdQuery(t) || ''); return;
    }
    if (e.key === 'Enter') { e.preventDefault(); if (list[cmd.sel] && !list[cmd.sel].date) runCmd(list[cmd.sel]); return; }
    if (e.key === 'Escape') { e.preventDefault(); closeCmd(); return; }
  }
  if (CanvasStage.editor(id) === t) return CanvasStage.editKey(e);
  if (SideEditor.editingTitle(id)) {
    if (e.key === 'Enter') {
      e.preventDefault();
      flushText(id);
      if (Cards.target() && caret(t) === editorTitle(t).length) Cards.addLine(true);
      else if (creating?.id === id) SideEditor.close();
      else focusItem(visibleOrder()[0], 0);
    }
    return;
  }
  const it = editableItem(id);
  if (e.key === 'Enter' && !e.shiftKey) {
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !isDraft(id) && it.parent &&
        it.parent !== SideEditor.target() && !editorTitle(t).trim()) {
      e.preventDefault();
      doAction('out');
      return;
    }
    e.preventDefault(); const off = caret(t);
    act(() => {
      pending.lineCaret = {id, offset:off};
      flushText(id); const text = it.title; const nw = blank(newId()); touch(nw);
      nw.title = text.slice(Math.max(off, lineFormat(text).prefix.length)); touch(it); it.title = text.slice(0, off); save(it);
      if (off === text.length && hasKids(id) && !isCollapsed(it) && (SideEditor.target() || !futureHomeDate(it))) { nw.parent = id; const ks = kids(id); ks.unshift(nw); renumber(ks); }
      else insertAfter(it, nw);
      save(nw); focusId = nw.id; focusOff = 0;
    });
    if (homeEditId === id) homeEditId = null;
    if (!SideEditor.target() && futureHomeDate(items.get(focusId))) homeEditId = focusId;
    renderAfterHomeAction([id]); return;
  }
  if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); insertBreak(); return; }
  if (e.key === 'Tab') { e.preventDefault(); doAction(e.shiftKey ? 'out' : 'in'); return; }
  if (e.key === 'Backspace' && caret(t) === 0 && getSelection().isCollapsed) {
    if (isDraft(id)) return;
    const vis = visibleOrder(); const prevId = vis[vis.indexOf(id) - 1];
    if (hasKids(id) || !prevId) return;
    e.preventDefault(); const prev = items.get(prevId);
    act(() => { flushText(id); const pl = prev.title.length; touch(prev); prev.title += it.title.slice(lineFormat(it.title).prefix.length); save(prev); touch(it); it.deletedAt = nowIso(); save(it); focusId = prevId; focusOff = pl; });
    if (homeEditId === id) homeEditId = null;
    renderAfterHomeAction([prevId]); return;
  }
  if (e.key === 'ArrowUp' && e.altKey && e.shiftKey) { e.preventDefault(); doAction('up'); return; }
  if (e.key === 'ArrowDown' && e.altKey && e.shiftKey) { e.preventDefault(); doAction('down'); return; }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doAction('check'); return; }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') moveBetweenRows(e, id, t);
}
const imageNotice = '画像はまだ保存できません';
new MutationObserver(records => {
  let removed = false;
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const images = node.matches('img') ? [node] : node.querySelectorAll('img');
      for (const image of images) {
        if (!image.closest('.t')) continue;
        image.remove();
        removed = true;
      }
    }
  }
  if (removed) toast(imageNotice);
}).observe($('#list'), { childList: true, subtree: true });
function hasImage(data) {
  return Array.from(data?.items || []).some(item => item.type.startsWith('image/')) ||
    Array.from(data?.files || []).some(file => file.type.startsWith('image/')) ||
    /<img[\s/>]/i.test(data?.getData('text/html') || '');
}
function insertMapText(t,txt) {
  const range = getSelection().getRangeAt(0);
  range.deleteContents();
  const text = document.createTextNode(txt);
  range.insertNode(text);
  getSelection().collapse(text,text.length);
  t.dispatchEvent(new Event('input',{bubbles:true}));
}
function onPaste(e, id, t) {
  e.preventDefault();
  const data = e.clipboardData || window.clipboardData;
  if (hasImage(data)) toast(imageNotice);
  const txt = data?.getData('text/plain') || data?.getData('text');
  if (!txt) return;
  if (CanvasStage.editor(id) === t) { insertMapText(t,txt); return; }
  if (SideEditor.editingTitle(id) || !txt.includes('\n')) { document.execCommand('insertText', false, txt); return; }
  const lines = txt.replace(/\r/g, '').split('\n').filter(s => s.trim() !== '');
  if (!lines.length) return;
  act(() => {
    flushText(id); let ref = editableItem(id); const off = caret(t); const head = ref.title.slice(0, off), tail = ref.title.slice(off);
    pending.lineCaret = {id, offset:off};
    touch(ref); ref.title = head + lines[0]; save(ref);
    for (let i = 1; i < lines.length; i++) { const nw = blank(newId()); touch(nw); nw.title = lines[i]; insertAfter(ref, nw); save(nw); ref = nw; }
    if (tail) { touch(ref); ref.title += tail; save(ref); }
    focusId = ref.id; focusOff = ref.title.length - tail.length;
  });
  if (homeEditId === id && focusId !== id) homeEditId = null;
  if (!SideEditor.target() && futureHomeDate(items.get(focusId))) homeEditId = focusId;
  renderAfterHomeAction([id]);
}

// ---------- toolbar actions ----------
let toolbarRange;
function commandRange(t) {
  const sel = getSelection();
  if (!sel.rangeCount || !t.contains(sel.anchorNode) || !t.contains(sel.focusNode)) return;
  const start = caret(t);
  return {t, start, end:start + sel.getRangeAt(0).toString().length};
}
function doAction(a) {
  if (CanvasStage.editing() && ['kb','in','out','up','down','del'].includes(a)) {
    if (a === 'kb') { CanvasStage.finish(); render(); }
    return;
  }
  if (a === 'kb') { document.activeElement && document.activeElement.blur(); finishHomeEdit(homeEditId); showTb(false); return; }
  if (a === 'undo') { if (focusId) flushText(focusId); undo(); return; }
  if (a === 'redo') { if (focusId) flushText(focusId); redo(); return; }
  if (a === 'tag') return Tags.insert(focusId && elOf(focusId));
  if (a === 'br') { insertBreak(); return; }
  if (a === 'lnk' || a === 'emb') { openPicker(a); return; }
  if (a === 'cmd') {
    const t = focusId && elOf(focusId);
    if (!t) return;
    const range = toolbarRange?.t === t ? toolbarRange : commandRange(t);
    toolbarRange = null;
    const off = range?.start ?? (t.dataset.painted ? originalText.get(t).length : caret(t));
    if (t.dataset.painted) focusItem(focusId, off);
    t.textContent = t.textContent.slice(0, off) + '/' + t.textContent.slice(off);
    focusItem(focusId, off + 1);
    onText(focusId, t);
    openCmd(focusId, off);
    cmd.selectionEnd = range?.end;
    return;
  }
  const id = focusId; const it = editableItem(id); if (!it || (isDraft(id) && ['del', 'in', 'out', 'up', 'down'].includes(a))) return;
  const t = elOf(id); focusOff = t ? caret(t) : 0;
  if (a === 'del') { // the row and its children go to the trash; can be undone
    flushText(id); const vis = visibleOrder(); const prevId = vis[vis.indexOf(id) - 1] || vis[vis.indexOf(id) + 1] || null;
    act(() => trashTree(id));
    if (homeEditId === id) homeEditId = null;
    focusId = prevId; focusOff = null; render(); queueReveal();
    toast('ゴミ箱へ移しました', '元に戻す', undo); return;
  }
  act(() => {
    flushText(id);
    const sib = siblingsOf(it); const i = sib.findIndex(x => x.id === id);
    const visible = !SideEditor.target() && !it.parent ? new Set(visibleOrder()) : null;
    const shown = visible ? sib.filter(x => visible.has(x.id)) : sib;
    const at = shown.indexOf(it);
    if (a === 'in') {
      if (at <= 0) return; const prev = shown[at - 1]; const ks = kids(prev.id);
      touch(it); it.parent = prev.id; it.order = String(ks.length ? num(ks[ks.length - 1].order) + 1 : 1); save(it);
      if (isCollapsed(prev)) setCollapsed(prev, false);
    } else if (a === 'out') {
      if (!it.parent || it.parent === SideEditor.target()) return; const par = items.get(it.parent);
      const psib = siblingsOf(par); const pi = psib.findIndex(x => x.id === par.id);
      // Preserve preorder by adopting the following siblings after existing children.
      const following = sib.slice(i + 1);
      let order = num(kids(id).at(-1)?.order || 0);
      for (const child of following) {
        touch(child);
        child.parent = id;
        child.order = String(++order);
        save(child);
      }
      if (following.length && isCollapsed(it)) setCollapsed(it, false);
      touch(it); it.parent = par.parent; psib.splice(pi + 1, 0, it); renumber(psib); save(it);
      if (!it.parent && homeEditId === id) homeEditId = null;
    } else if (a === 'up' || a === 'down') {
      const target = shown[at + (a === 'up' ? -1 : 1)]; if (!target || at < 0) return;
      const j = sib.indexOf(target);
      sib.splice(i, 1); sib.splice(j, 0, it); renumber(sib);
    } else if (a === 'check') { touch(it); cycleCheck(it); save(it); }
  });
  renderAfterHomeAction([id]);
}
function insertBreak() { // a line break inside the same row (Logseq: soft line break)
  const t = focusId && elOf(focusId); if (!t) return;
  const off = caret(t); const cur = t.textContent; let nx = cur.slice(0, off) + '\n' + cur.slice(off);
  if (off === cur.length) nx += '\u200b'; // a line break at the very end needs a character after it, or the caret cannot go to the new line
  t.textContent = nx; focusItem(focusId, off + 1);
  onText(focusId, t);
}
// calendar button: a real date input lies over the button, so iPhone opens its own date picker
const dueInput = $('#dueIn');
dueInput.addEventListener('focus', () => { const it = editableItem(focusId); dueInput.dataset.id = focusId || ''; dueInput.value = it && it.due || ''; });
// Return to the card being written after choosing a date.
dueInput.addEventListener('keydown', e => {
  if (CanvasStage.editing() && !e.isComposing && ['Enter','Escape'].includes(e.key)) { e.preventDefault(); dueInput.blur(); }
});
dueInput.addEventListener('blur', () => setTimeout(() => {
  const edit = CanvasStage.editing();
  if (edit && document.activeElement === document.body) focusItem(edit.id, null);
}, 0));
dueInput.addEventListener('change', () => {
  const it = editableItem(dueInput.dataset.id); if (!it) return; const v = dueInput.value;
  if (!v && isDraft(it.id)) return;
  if (v && !/^(19|20|21)\d\d-\d\d-\d\d$/.test(v)) { toast('日付の形が正しくありません'); return; }
  act(() => { flushText(it.id); touch(it); setDue(it, v); save(it); });
  render(); toast(v ? '期日 ' + v.slice(5).replace('-', '/') + ' にしました' : '期日を消しました');
});
let pickerOpen = false, pickKind = '', pickFor = null, pickOff = 0;
function openPicker(kind) {
  const t = focusId && elOf(focusId); if (!t) return;
  flushText(focusId); pickFor = focusId; pickOff = caret(t); pickKind = kind; pickerOpen = true;
  $('#pkTitle').textContent = kind === 'lnk' ? '［ ］ リンクする行を選ぶ' : '（ ） 中身を表示する行を選ぶ';
  $('#pkQ').value = ''; fillPicker(); $('#picker').classList.add('on'); $('#pkQ').focus();
}
function closePicker(back) {
  $('#picker').classList.remove('on'); pickerOpen = false;
  if (back && pickFor) focusItem(pickFor, pickOff);
}
function fillPicker() {
  const q = $('#pkQ').value.trim().toLowerCase(), ul = $('#pkList'); ul.textContent = '';
  const list = [...items.values()].filter(x => {
    if (!alive(x) || x.id === pickFor || !x.title) return false;
    const title = plainTitle(x.title);
    return title.replace(REF, '').trim() && (!q || title.toLowerCase().includes(q));
  })
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 50);
  for (const x of list) {
    const li = document.createElement('li'); li.textContent = plainTitle(x.title).replace(REF, '…');
    const par = items.get(x.parent); if (par) { const sm = document.createElement('small'); sm.textContent = ' ‹ ' + plainTitle(par.title || '').replace(REF, '…'); li.appendChild(sm); }
    li.onclick = () => pickRow(x.id); /* click, not pointerdown: scrolling the list must not pick a row */ ul.appendChild(li);
  }
  if (!list.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = '見つかりません'; ul.appendChild(li); }
}
function pickRow(id) {
  const it = editableItem(pickFor); if (!it) { closePicker(false); return; }
  const tok = pickKind === 'lnk' ? '[[' + id + ']]' : '((' + id + '))';
  const start = CanvasStage.editor(it.id) && it.title.slice(0,pickOff).endsWith('[[') ? pickOff-2 : pickOff;
  act(() => { touch(it); it.title = it.title.slice(0, start) + tok + it.title.slice(pickOff); save(it); });
  const off = start + tok.length; closePicker(false); focusId = it.id; focusOff = off; CanvasStage.refreshEdit(); render(); queueReveal();
}
$('#pkQ').addEventListener('input', fillPicker);
$('#pkQ').addEventListener('keydown', e => {
  if (!CanvasStage.editing() || e.isComposing || e.keyCode === 229) return;
  const rows = [...document.querySelectorAll('#pkList li:not(.none)')];
  if (!['ArrowDown','ArrowUp','Escape','Enter','Tab'].includes(e.key)) return;
  e.preventDefault();
  if (e.key === 'Escape') return closePicker(true);
  const i = rows.findIndex(r=>r.classList.contains('sel'));
  if (e.key === 'Enter' || e.key === 'Tab') return rows[Math.max(0,i)]?.click();
  rows[i]?.classList.remove('sel');
  const row = rows[i<0 ? 0 : (i+rows.length+(e.key==='ArrowDown'?1:-1))%rows.length];
  row?.classList.add('sel');
  row?.scrollIntoView({block:'nearest'});
});
$('#pkClose').addEventListener('click', () => closePicker(true));
// ---------- ⌘ menu (slash menu) ----------
const CMDS = [
  ...[['見出し（大）','みだし','# '], ['見出し（小）','みだし','## '], ['太字','ふとじ','bold'],
      ['引用','いんよう','> '], ['区切り線','くぎりせん','rule']]
    .map(([label, keys, format]) => ({g:'書式', label, keys, format})),
  { g: '状態', label: StatusMenu.names.later, keys: 'later れいたー あとで つぎのいって 次の一手', run: it => setLater(it) },
  { g: '状態', label: StatusMenu.names.now, keys: 'now なう いま 進行中 しんこうちゅう', run: it => setNow(it) },
  { g: '状態', label: StatusMenu.names.done, keys: 'done かんりょう 完了 すみ', run: it => setDone(it) },
  { g: '状態', label: StatusMenu.names.review, keys: 'waiting さいけんとう 再検討 まち', run: setReview },
  { g: '状態', label: StatusMenu.names.cancel, keys: 'canceled cancel ちゅうし 中止', run: it => setCancel(it) },
  { g: '状態', label: StatusMenu.names.none, keys: 'none はずす 外す けす メモ', run: it => setNone(it) },
  { g: '期日', label: '今日', keys: 'today きょう 今日', run: it => { setDue(it, today()); } },
  { g: '期日', label: '明日', keys: 'tomorrow あした あす 明日', run: it => { const d = new Date(); d.setDate(d.getDate()+1); setDue(it, d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0')); } },
  { g: '期日', label: '日付を選ぶ', keys: 'date picker ひづけ 日付 えらぶ きじつ 期日', date: true },
  { g: '期日', label: '期日を消す', keys: 'clear けす 消す きじつ 期日', run: it => { setDue(it, ''); } },
  { g: 'リンク', label: '［ ］ リンク', keys: 'page reference link りんく リンク', pick: 'lnk' },
  { g: 'リンク', label: '（ ） 参照', keys: 'block reference さんしょう 参照', pick: 'emb' },
  { g: 'サイドバー', get label() { return cmd && Pins.has(cmd.id) ? 'ピン留めを外す' : 'ピン留め'; }, keys: 'pin ぴん ぴんどめ ピン ピンどめ ピン留め はずす 外す', pin: true },
  // Last in the list, so typed words still find the older commands first; the open menu shows them on top as one line.
  ...[['yellow', '黄', 'きいろ 黄色'], ['red', '赤', 'あか 赤色'], ['green', '緑', 'みどり 緑色'], ['blue', '青', 'あお 青色'], ['purple', '紫', 'むらさき 紫色'], ['gray', 'グレー', 'grey ぐれー はいいろ 灰色'], ['', '色を消す', 'いろをけす けす 消す']]
    .map(([color, label, keys]) => ({ g: '背景色', label, color, keys: color + ' ' + keys + ' いろ 色 はいけいしょく 背景色 color', run: it => { it.color = color; } })),
];
let cmd = null; // { id, start, end, sel, from: the last undo step before the menu opened }
function cmdQuery(t) { const off = caret(t); const txt = t.textContent; if (!cmd || off <= cmd.start || !/[\/／]/.test(txt[cmd.start] || '')) return null; const q = txt.slice(cmd.start + 1, off); return /[\s\n]/.test(q) ? null : q; }
function openCmd(id, start) { Tags.close(); cmd = { id, start, end: start + 1, sel: 0, from: cmd && cmd.id === id && cmd.start === start ? cmd.from : undoStack.at(-1) }; fillCmd(''); $('#cmd').classList.add('on'); }
function closeCmd() { cmd = null; $('#cmd').classList.remove('on'); }
function cmdMatches(q) { // best matches first: name, then a word that starts with q, then anything containing q
  q = (q || '').toLowerCase(); if (!q) return CMDS;
  const score = c => c.label.toLowerCase().includes(q) ? 0 : c.keys.toLowerCase().split(' ').some(w => w.startsWith(q)) ? 1 : c.keys.toLowerCase().includes(q) ? 2 : 9;
  return CMDS.map((c, i) => [score(c), i, c]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}
function swatch(color) { const m = document.createElement('span'); m.className = 'sw'; if (color) m.dataset.color = color; return m; }
function fillCmd(q) {
  const box = $('#cmd'); box.textContent = ''; const list = cmdMatches(q); let g = '';
  if (!list.length) { const d = document.createElement('div'); d.className = 'none'; d.textContent = '該当なし'; box.appendChild(d); return; }
  if (cmd.sel >= list.length) cmd.sel = 0;
  if (!q) {
    const h = document.createElement('div'); h.className = 'cg'; h.textContent = '背景色'; box.appendChild(h);
    const line = document.createElement('div'); line.className = 'cc'; box.appendChild(line); const now = colorOf(editableItem(cmd.id));
    list.forEach((c, i) => {
      if (!('color' in c)) return;
      const d = document.createElement('div'); d.className = 'cb' + (i === cmd.sel ? ' sel' : ''); d.setAttribute('role', 'button'); d.setAttribute('aria-label', c.color ? '背景色 ' + c.label : c.label);
      const m = swatch(c.color); if (!c.color) m.textContent = '×'; else if (c.color === now) { m.textContent = '✓'; m.classList.add('now'); }
      d.appendChild(m); d.addEventListener('mousedown', e => e.preventDefault()); d.addEventListener('click', () => runCmd(c)); line.appendChild(d);
    });
  }
  list.forEach((c, i) => {
    if (!q && 'color' in c) return;
    if (!q && c.g !== g) { g = c.g; const h = document.createElement('div'); h.className = 'cg'; h.textContent = g; box.appendChild(h); }
    const d = document.createElement('div'); d.className = 'ci' + (i === cmd.sel ? ' sel' : ''); d.textContent = c.color ? '背景色：' + c.label : c.label;
    if (c.color) d.prepend(swatch(c.color));
    d.addEventListener('mousedown', e => e.preventDefault());
    if (c.date) { // a real date input over the item, so iPhone opens its date picker
      const inp = document.createElement('input'); inp.type = 'date'; inp.className = 'cdate';
      inp.addEventListener('focus', () => { const id = cmd && cmd.id; if (id && !inp.dataset.id) { stripSlash(); inp.dataset.id = id; inp.value = editableItem(id).due || ''; } });
      inp.addEventListener('blur', () => setTimeout(() => { closeCmd(); render(); }, 300));
      inp.addEventListener('change', () => { const it = editableItem(inp.dataset.id); if (!it || !inp.value) return; act(() => { touch(it); setDue(it, inp.value); save(it); }); });
      d.appendChild(inp);
    } else d.addEventListener('click', () => runCmd(c));
    box.appendChild(d);
  });
}
function stripSlash() { // take the typed "/..." out of the row; returns where it started
  const t = elOf(cmd.id); const it = editableItem(cmd.id); const raw = it.title; const end = Math.max(cmd.end || 0, cmd.start + 1);
  const src = t.dataset.painted ? raw : t.textContent; const txt = src.slice(0, cmd.start) + src.slice(end);
  if (!t.dataset.painted) t.textContent = txt; clearTimeout(textTimers[cmd.id]); delete textTimers[cmd.id];
  const clean = txt.replace(/\u200b/g, '');
  // Pauses while typing "/..." saved it as steps of their own. Leave at most one: the words written before the slash.
  const at = cmd.from ? undoStack.lastIndexOf(cmd.from) + 1 : 0, typed = cmd.from && !at ? [] : undoStack.slice(at);
  if (typed.length && typed[0].has(cmd.id) && typed.every((s, i) => i === 0 || (s.size === 1 && s.has(cmd.id)))) {
    const first = typed[0], old = first.get(cmd.id);
    undoStack.splice(at, typed.length, ...(first.size === 1 && old && old.title === clean ? [] : [first]));
    if (it.title !== clean) { it.title = clean; save(it); }
  } else if (it.title !== clean) act(() => { touch(it); it.title = clean; save(it); });
  cmd.from = undoStack.at(-1);
  return cmd.start;
}
function formatRow(it, format, at, end) {
  const text = it.title;
  const {prefix, pairs} = parseTitle(text);
  let next;
  if (format === 'rule') {
    if (text && !divider(text)) {
      const line = blank(newId());
      touch(line);
      line.title = '---';
      insertAfter(it, line);
      save(line);
      return at;
    }
    next = text ? '' : '---';
    at = next.length;
  } else if (format === 'bold') {
    at = Math.max(at, prefix.length); // keep the line's own mark outside the bold
    end = Math.max(end, at);
    const pair = pairs.find(([a,b]) => at >= a && end <= b+2 && (at !== end || (at > a && at < b+2)));
    if (pair) {
      const [a,b] = pair;
      next = text.slice(0,a) + text.slice(a+2,b) + text.slice(b+2);
      at = Math.max(a, Math.min(at-2, b-2));
    } else {
      next = text.slice(0,at) + '**' + text.slice(at,end) + '**' + text.slice(end);
      at += 2;
    }
  } else {
    const old = prefix || /^(#{1,6}|>) $/.exec(text)?.[0] || '';
    const mark = old === format || (format === '## ' && old.startsWith('##')) ? '' : format;
    next = mark + text.slice(old.length);
    at = mark.length + Math.max(0, at - old.length);
  }
  touch(it);
  it.title = next;
  save(it);
  return at;
}
function runCmd(c) {
  if (!cmd) return;
  const id = cmd.id, at = stripSlash(), end = cmd.selectionEnd ?? at;
  closeCmd();
  const it = editableItem(id);
  if (c.format) {
    act(() => {
      focusOff = formatRow(it, c.format, at, end);
      pending.formatCaret = {id, before:at, after:focusOff};
    });
    focusId = id;
    CanvasStage.refreshEdit();
    render(false);
    queueReveal();
    return;
  }
  if (c.run === setReview) {
    focusItem(id, at);
    StatusMenu.open(id, elOf(id), true);
    return;
  }
  if (c.pick) { focusItem(id, at); openPicker(c.pick); return; }
  if (c.pin) { focusItem(id, at); Pins.toggle(id); return; }
  act(() => { touch(it); c.run(it); save(it); }); // a step of its own: 取消 takes back the command, not the words
  focusId = id; focusOff = at; render(false); queueReveal();
}
function showTb(on) {
  $('#tb').classList.toggle('on', on);
  $('#tb').classList.toggle('editing-title', on && (!!CanvasStage.editing() || SideEditor.editingTitle(focusId)));
}

if (window.visualViewport) {
  const vv = visualViewport;
  let keyboardOpen = false, panTimer;
  // Safari may pan the layout viewport during focus. Reset only the outer
  // viewport once the pan settles. Never move the editor's scroll frame.
  function settlePan() {
    clearTimeout(panTimer);
    if (vv.scale !== 1) return;
    if (!vv.offsetTop && !window.scrollY) {
      document.body.style.top = '';
      return;
    }
    if (!window.scrollY && document.body.style.top === vv.offsetTop + 'px') return;
    panTimer = setTimeout(() => {
      if (vv.scale !== 1) return;
      if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
      // Some keyboards keep a visual offset even at document scrollY zero.
      document.body.style.top = vv.offsetTop + 'px';
    }, 80);
  }
  function fitViewport() {
    if (vv.scale !== 1) return;
    document.body.style.setProperty('--visible-height', vv.height + 'px');
    settlePan();
    const open = document.documentElement.clientHeight - vv.height > 120;
    if (open && (!keyboardOpen || keyboardTimer)) {
      clearTimeout(keyboardTimer);
      keyboardTimer = setTimeout(() => {
        keyboardTimer = 0;
        queueReveal();
      }, 100);
    }
    if (!open) {
      clearTimeout(keyboardTimer);
      keyboardTimer = 0;
      if (keyboardOpen && homeEditId && document.activeElement === elOf(homeEditId)) document.activeElement.blur();
    }
    document.body.classList.toggle('keyboard-open', open);
    keyboardOpen = open;
  }
  vv.addEventListener('resize', fitViewport);
  vv.addEventListener('scroll', settlePan);
  fitViewport();
}
for (const b of document.querySelectorAll('#tb button')) {
  b.addEventListener('pointerdown', e => {
    if (b.dataset.a === 'cmd') toolbarRange = commandRange(document.activeElement);
    e.preventDefault(); // keep the keyboard open
  });
  b.addEventListener('mousedown', e => e.preventDefault());
  b.addEventListener('click', () => doAction(b.dataset.a));
}

// ---------- trash ----------
function countDesc(id) { let n = 0; for (const c of kids(id)) n += 1 + countDesc(c.id); return n; }
function trashTree(id) { for (const c of kids(id)) trashTree(c.id); const it = items.get(id); touch(it); it.deletedAt = nowIso(); save(it); }
window.addEventListener('hashchange', () => {
  finishNavigationEdit();
  if (!history.state?.indranoteTrail) newEntry();
  homeEditId = null;
  SideEditor.finish();
  const next = hashRoot();
  // Browser back/forward restores the trail saved on that entry.
  Search.restoreView();
  Cards.restoreView(next);
  if (history.state?.mapVersion === 47 && history.state.viewMode) CanvasStage.choose(next, history.state.viewMode);
  SideEditor.restoreMap(next);
  replaceRoot(next, history.state?.indranoteTrail ?? [...trail, root]);
  focusId = null; render();
});

// ---------- Store: Google Sheets (swap this section to change storage) ----------
let token = null, tokenClient = null, rowOf = {}, syncing = false, syncTimer = 0, syncAgain = false;
const API = 'https://sheets.googleapis.com/v4/spreadsheets/' + CONF.sheetId;
function setSync(s) {
  const el = $('#sync');
  const mark = s === '保存済み' ? '✓' : s === '同期中…' ? '↻' : '';
  el.textContent = mark || s;
  if (mark) {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', s.replace('…', ''));
  } else {
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
  }
}
async function api(path, opt) {
  if (!token) throw new Error('auth');
  const r = await fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  if (r.status === 401) { token = null; $('#btnConn').hidden = false; throw new Error('auth'); }
  if (!r.ok) throw new Error('http ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}
// An item kept by a version before colours has no color at all: null leaves the cell in the sheet as it is.
function toRow(it) { return COLS.map(c => it[c] == null ? (c === 'color' ? null : '') : String(it[c])); }
function fromRow(r) { const o = {}; COLS.forEach((c, i) => o[c] = r[i] == null ? '' : String(r[i])); return o; }
async function pull() {
  const j = await api('/values/' + encodeURIComponent(CONF.sheet + '!A2:' + LASTCOL), { method: 'GET' });
  const rows = j.values || []; rowOf = {};
  lsSet('in.pulled', true);
  const dayVersions = new Map();
  rows.forEach((r, i) => {
    const it = fromRow(r); if (!it.id) return;
    if (dateFromId(it.id)) {
      const previous = dayVersions.get(it.id);
      if (previous && previous > it.updatedAt) return;
      dayVersions.set(it.id, it.updatedAt);
    }
    rowOf[it.id] = i + 2;
    const loc = items.get(it.id);
    if (loc && loc.color == null) loc.color = it.color; // kept by a version before colours
    if (dirty.has(it.id)) return;                      // local change not sent yet wins
    if (!loc || (it.updatedAt || '') > (loc.updatedAt || '')) {
      items.set(it.id, it);
      Tags.invalidate();
    }
  });
  reviveDays();
  StatusMenu.validate();
  persist();
}

// Notes are written as child rows (decided 2026-12-21). Text left in the Body column is moved
// into child rows placed first under the item, one row per line, and the Body is cleared.
function moveBodiesToChildren() {
  const withBody = [...items.values()].filter(it => alive(it) && it.body && it.body.trim());
  if (!withBody.length) return false;
  for (const it of withBody) {
    const lines = it.body.replace(/\r/g, '').split('\n').filter(x => x.trim() !== '');
    const ks = kids(it.id); const made = [];
    for (const ln of lines) { const c = blank(newId()); c.parent = it.id; c.title = ln; made.push(c); }
    [...made, ...ks].forEach((x, i) => { x.order = String(i + 1); save(x); });
    it.body = ''; save(it);
  }
  return true;
}
async function push() {
  if ([...dirty].some(id => dateFromId(id) && !rowOf[id])) await pull();
  const ids = [...dirty]; if (!ids.length) return;
  const upd = [], add = [];
  for (const id of ids) { const it = items.get(id); if (!it) continue; (rowOf[id] ? upd : add).push(it); }
  const sent = new Map([...upd, ...add].map(it => [it.id, it.updatedAt])); // noted before sending: a row may be edited while it is on its way
  if (upd.length) await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: upd.map(it => ({ range: CONF.sheet + '!A' + rowOf[it.id] + ':' + LASTCOL + rowOf[it.id], values: [toRow(it)] })) }) });
  if (add.length) {
    const j = await api('/values/' + encodeURIComponent(CONF.sheet + '!A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: add.map(toRow) }) });
    const m = /!A(\d+)/.exec(j.updates && j.updates.updatedRange || ''); if (m) add.forEach((it, k) => rowOf[it.id] = +m[1] + k);
  }
  // only clear what was sent and not changed again meanwhile
  for (const [id, at] of sent) if (items.get(id).updatedAt === at) dirty.delete(id);
  persist();
}
const unsent = () => dirty.size + Pins.unsent();
function selectingDue() {
  return Tasks.swiping() || StatusMenu.active() || Tasks.picking() || document.activeElement?.matches('.cdate, #dueIn');
}
async function sync() {
  if (!token) return;
  if (syncing) { syncAgain=true; return; }
  syncing = true; setSync('同期中…');
  let failed = null;
  try {
    try { if (!Object.keys(rowOf).length) await pull(); if (moveBodiesToChildren() && !selectingDue()) CanvasStage.requestRender(); await push(); await pull(); }
    catch (e) { failed=e; if (e.message !== 'auth') console.warn(e); }
    try { await Pins.sync(); }
    catch (e) { failed=failed||e; if (e.message !== 'auth') console.warn(e); }
    setSync(!token ? '未接続' : failed ? '送信待ち（' + unsent() + '）' : unsent() ? '未送信 ' + unsent() : '保存済み');
    if (!Cards.afterSync() && !selectingDue()) {
      CanvasStage.requestRender();
      // An active editor skips render(). Refresh only the heading and keep the row in place.
      if (document.activeElement?.matches('#list .t')) {
        if (!$('#viewBar').hidden) {
          const height = pageTitle.offsetHeight;
          drawPageHeading(document.body.classList.contains('canvas-mode'), dateFromId(root) || dateOf(items.get(root)));
          const delta = pageTitle.offsetHeight - height;
          if (delta && outlineFrame.scrollTop > 0) outlineFrame.scrollTop += delta;
        }
        Tasks.draw();
      }
    }
    Pins.draw();
    Search.refresh();
  } finally { syncing = false; if (syncAgain) { syncAgain=false; clearTimeout(syncTimer); syncTimer=setTimeout(sync,1500); } }
}
function scheduleSync() { setSync(token ? '未送信 ' + unsent() : (unsent() ? '端末内に保存（' + unsent() + '）' : '')); clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1500); }
function login(prompt) {
  if (!window.google || !google.accounts) { toast('サインインの準備中です。少し待ってからもう一度押してください'); return; }
  if (!tokenClient) tokenClient = google.accounts.oauth2.initTokenClient({ client_id: CONF.clientId, scope: CONF.scope, callback: r => {
    if (r.error) { toast('サインインできませんでした：' + r.error); return; }
    token = r.access_token; lsSet('in.signedIn', true); $('#btnConn').hidden = true; $('#login').hidden = true; updateViewBar(document.body.classList.contains('canvas-mode')); Pins.draw(); sync();
    setTimeout(() => { token = null; $('#btnConn').hidden = false; setSync('再接続が必要'); }, (r.expires_in - 60) * 1000);
  } });
  tokenClient.requestAccessToken({ prompt: prompt || '' });
}
$('#btnLogin').onclick = () => login('select_account');
$('#btnConn').onclick = () => login('');
window.addEventListener('online', sync);
function rememberLeftDay() { lsSet('in.leftDay', today()); }
window.addEventListener('pagehide', () => {
  rememberLeftDay();
  if (!creating) return;
  if (SideEditor.active()) SideEditor.close();
  else Memo.closeCard();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { rememberLeftDay(); return; }
  const left = lsGet('in.leftDay', '');
  const day = today();
  if (!Cards.target() && left && left !== day) {
    for (const id of Object.keys(textTimers)) act(() => flushText(id));
    if (focusId) flushText(focusId);
    if (cmd) closeCmd();
    if (pickerOpen) closePicker(false);
    document.activeElement?.blur(); focusId = null; showTb(false);
    homeEditId = null;
    replaceRoot(findDay(day)?.id || dayId(day));
    rememberLeftDay();
    render();
  }
  sync();
});
setInterval(() => { if (!dirty.size) sync(); }, 60000);
setInterval(() => { for (const r of document.querySelectorAll('.row')) { const it = items.get(r.dataset.id); if (it && state(it) === 'now') { const e = r.querySelector('.el'); if (e) e.textContent = elapsed(it); } } }, 15000);

// ---------- start ----------
Pins.load();
Cards.init();
Search.init();
Memo.init();
const navigationType = performance.getEntriesByType('navigation')[0]?.type || 'navigate';
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
if ((!root && !history.state?.indranoteTrail) || (standalone && navigationType !== 'reload') ||
    (navigationType !== 'navigate' && lsGet('in.leftDay', today()) !== today())) {
  replaceRoot(findDay(today())?.id || dayId(today()));
}
replaceRoot(root);
if (!lsGet('in.signedIn', false) && !items.size) { $('#login').hidden = false; $('#list').hidden = true; $('#btnLogin').addEventListener('click', () => { $('#list').hidden = false; }); }
else { $('#btnConn').hidden = false; }
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
