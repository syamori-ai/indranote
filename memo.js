// Quick capture lives outside the outline so sync never replaces its editor.
'use strict';
const Memo = (() => {
  const box = document.getElementById('memo');
  const input = document.getElementById('memoInput');
  const task = document.getElementById('memoTask');
  const key = 'in.memoDraft';
  let composing = false, card = false, previous;
  function openCard() {
    previous = input.value;
    card = true;
    input.value = '';
    input.placeholder = 'カードを書く…';
    input.setAttribute('aria-label','カードを書く');
    task.hidden = true;
    box.classList.add('writing');
    CanvasStage.draw(root);
    resize();
    input.focus({preventScroll:true});
  }
  function closeCard() {
    if (!card) return;
    input.blur();
    writeCard(input.value);
    const id = creating.id;
    finishCard();
    card = false;
    input.value = previous;
    input.placeholder = 'メモを書く…';
    input.setAttribute('aria-label','メモを書く');
    task.hidden = false;
    composing = false;
    box.classList.remove('writing');
    if (alive(items.get(id))) {
      if (!$('#canvas').hidden && root === items.get(id).parent && CanvasStage.mode(root) === 'canvas') CanvasStage.draw(root);
      toast('カードを作りました', '元に戻す', () => {
        if (undoStack.at(-1)?.get(id) === null) undo();
        else remove(id);
      });
    }
  }

  function resize() {
    if (!box.offsetHeight) return; // hidden (search is open): measuring now would collapse the field to 0px
    input.style.height = 'auto';
    input.style.height = Math.min(120, input.scrollHeight) + 'px';
  }
  function remember() {
    if (card) { writeCard(input.value); resize(); return; }
    if (input.value) lsSet(key, input.value);
    else { try { localStorage.removeItem(key); } catch {} }
    resize();
  }
  function close() {
    if (card) return closeCard();
    if (!box.classList.contains('writing')) return;
    if (box.contains(document.activeElement)) document.activeElement.blur();
    box.classList.remove('writing');
    composing = false;
    remember();
  }
  function remove(id) {
    const it = items.get(id);
    if (!alive(it)) return;
    act(() => {
      touch(it);
      it.deletedAt = nowIso();
      save(it);
    });
    render();
  }
  function submit() {
    const title = input.value.trim();
    if (!title) return;
    const day = today();
    const note = blank(newId());
    act(() => {
      note.parent = (findDay(day) || createOrRestoreDay(day)).id;
      note.order = String(num(kids(note.parent).at(-1)?.order) + 1);
      note.title = title;
      if (task.ariaPressed === 'true') setLater(note);
      touch(note);
      save(note);
    });
    input.value = '';
    task.ariaPressed = 'false';
    remember();
    if (root === Cards.page) outlineFrame.scrollTop = 0;
    render();
    document.body.style.setProperty('--memo-height', box.offsetHeight + 'px');
    toast('今日のページに入れました', '元に戻す', () => remove(note.id));
    if (root === note.parent && !document.body.classList.contains('canvas-mode')) {
      const row = elOf(note.id);
      if (row) {
        const bottom = Math.min(outlineFrame.getBoundingClientRect().bottom, $('#toast').getBoundingClientRect().top);
        outlineFrame.scrollTop += Math.max(0, row.getBoundingClientRect().bottom - bottom + 12);
      }
    }
  }
  function init() {
    input.value = lsGet(key, '');
    input.onfocus = () => {
      focusId = null;
      showTb(false);
      box.classList.add('writing');
      resize();
    };
    input.oninput = remember;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; });
    input.addEventListener('beforeinput', e => {
      if (card && !composing && !e.isComposing && e.inputType === 'insertLineBreak') {
        e.preventDefault();
        closeCard();
      }
    });
    input.onkeydown = e => {
      e.stopPropagation();
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (card) closeCard(); else submit(); }
    };
    // Search processes its shortcut in window capture. Close on focus transfer.
    document.addEventListener('focusin', e => { if (!box.contains(e.target)) close(); });
    // Keep the undo button under the pointer until its click is delivered.
    document.addEventListener('pointerdown', e => {
      if (!box.contains(e.target) && !e.target.closest('#toast')) close();
    }, true);
    $('#toast').addEventListener('click', close, true);
    box.onmousedown = e => { if (e.target !== input) e.preventDefault(); };
    box.onclick = e => {
      if (e.target.closest('#memoClose')) { close(); return; }
      if (e.target === task) task.ariaPressed = String(task.ariaPressed !== 'true');
      input.focus({preventScroll:true});
    };
    let lastWidth;
    new ResizeObserver(() => {
      document.body.style.setProperty('--memo-height', box.offsetHeight + 'px');
      if (box.classList.contains('writing') && input.clientWidth !== lastWidth) {
        lastWidth = input.clientWidth;
        resize();
      }
    }).observe(box);
  }
  return {init,openCard,closeCard};
})();
