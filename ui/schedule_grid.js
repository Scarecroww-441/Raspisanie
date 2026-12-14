window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('schedule_grid.js'); console.log('[LOAD] schedule_grid.js executed');
let __schedState = null;
// Ф4+Ф6 диагностика доставки кода: маркеры в консоли F12 (вкл: window.__uiDebug = true, выкл: false).
window.__uiDebug = true;
if (window.__uiDebug) console.log('[ui] v1 schedule_grid.js LOADED (Ф4 фильтр физ.слотов, Ф6 пометка 2 смена)');
let __schedViewMode = 'school'; // 'school' | 'class' | 'teacher' | 'room'
let __schedClassId = null;
let __schedSelectedCell = null; // { classId, day, slot }
let __schedPlacementTarget = null; // { classId, day, slot }
let __schedBasketCollapsed = false;
let __schedCohort = 'all'; // 'all' | '5-6' | '7-8' | '9-11'
let __schedScale = '100'; // 'fit' | '70' | '80' | '90' | '100'
let __schedStatusMsg = '';
let __schedSolving = false;
let __schedHasGridCopy = false; // О5: в буфере есть копия сетки (для «Вставить»)
const SCHED_SOLVE_BTN_ID = 'schedSolveBasketBtn';
let __schedErrorMsg = '';
let __schedToastTimer = null;
// У9: баннер итогов автогенерации не висит вечно — порог (действий пользователя) задаётся константой,
// крестик скрывает немедленно, полный текст отчёта остаётся в консоли/логе.
const SCHED_TOAST_AUTO_ACTIONS = 3;
let __schedToastActionsLeft = 0;
let __schedToastActionUnlisten = null;

function schedToastHide() {
  const el = document.getElementById('schedToastBox');
  if (el) el.classList.remove('is-visible');
  if (__schedToastTimer) { clearTimeout(__schedToastTimer); __schedToastTimer = null; }
  if (__schedToastActionUnlisten) { try { __schedToastActionUnlisten(); } catch (e) {} __schedToastActionUnlisten = null; }
  __schedToastActionsLeft = 0;
}
// А10: окно прогресса на время решения — таймер/секундомер, пульс, token отмены (Стоп/крестик),
// лимит времени (15/30/60/120/300/600/900 c) из настроек приложения (window-свойство, переживает перезапуск).
// Самое большее время автогенерации на тестах — 15 минут (стресс-база «Титаник»); лимит = замер +15% подушки.
let __schedSolveTimer = null;
let __schedSolveStart = 0;
window.__schedSolveMaxTime = null;
let __schedSolveToken = null;
let __schedSolvePulsePhase = 0;
let __schedMoveSource = null; // { classId, day, slot, loadIds }
let __schedOccupiedMenu = null; // { classId, day, slot, mode: 'menu'|'room' }
let __schedArbitraryTarget = null; // { classId, day, slot } — «Другой урок...»

// Ф5 (v2): позиция прокрутки сетки (.ov-scroll, #content, window) не должна
// сбрасываться при открытии меню ячейки и любой перерисовке сетки. Запоминаем
// до DOM-мутации и восстанавливаем синхронно + в rAF (пост-раскладка), чтобы
// ни внутренний rebuild через innerHTML, ни поздний reflow не оставили контейнер
// у левого края. Снимки ключуются селектором+индексом, а НЕ ссылкой на элемент:
// .ov-scroll пересоздаётся при innerHTML-обновлении #content, поэтому на restore
// мы заново запрашиваем ЖИВОЙ элемент по селектору (иначе ссылка указывает на
// отсоединённый узел, isConnected === false и прокрутка никогда не возвращалась).
function schedCaptureScroll() {
  const snaps = [];
  const scope = document.getElementById('content') ? '#content .ov-scroll' : '.ov-scroll';
  const capSel = (sel) => document.querySelectorAll(sel).forEach((el, i) => {
    if (el) snaps.push({ sel, i, left: el.scrollLeft, top: el.scrollTop });
  });
  capSel(scope);
  const c = document.getElementById('content');
  if (c && !snaps.find(s => s.sel === '#content')) snaps.push({ sel: '#content', i: 0, left: c.scrollLeft, top: c.scrollTop });
  if (window.scrollX || window.scrollY) snaps.push({ sel: 'window', i: 0, left: window.scrollX, top: window.scrollY });
  return snaps;
}
function schedRestoreScroll(snaps) {
  if (!snaps || !snaps.length) return;
  const apply = () => {
    for (const s of snaps) {
      if (!s) continue;
      let el = null;
      if (s.sel === 'window' || s.el === null && !s.sel) { try { window.scrollTo({ left: s.left, top: s.top, behavior: 'auto' }); } catch (e) {} continue; }
      if (s.el && s.el.isConnected) { el = s.el; } // legacy-снимок с живой ссылкой
      else if (s.sel === '#content') el = document.getElementById('content');
      else if (s.sel) el = document.querySelectorAll(s.sel)[s.i];
      if (el) { try { el.scrollLeft = s.left; el.scrollTop = s.top; } catch (e) {} }
    }
    // Ф5v2: после возврата прокрутки открытые поповеры меню ячейки могут
    // оказаться уехавшими от ячейки (прокрутка контейнера сдвинула её).
    // Перепозиционируем синхронно здесь и в rAF ниже — на каждом проходе.
    if (typeof syncFloatingPlacementPopover === 'function') syncFloatingPlacementPopover();
    if (typeof __schedOccupiedMenu !== 'undefined' && __schedOccupiedMenu && typeof positionPopoverNearCell === 'function') {
      const pop = document.getElementById('schedOccupiedPopover');
      if (pop) {
        const cell = document.querySelector('.ov-cell.is-selected') ||
          document.querySelector(`.ov-cell[data-class-id="${__schedOccupiedMenu.classId}"][data-day="${__schedOccupiedMenu.day}"][data-slot="${__schedOccupiedMenu.slot}"]`);
        if (cell) positionPopoverNearCell(pop, __schedOccupiedMenu.classId, __schedOccupiedMenu.day, __schedOccupiedMenu.slot);
      }
    }
  };
  apply();
  requestAnimationFrame(apply);
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

async function reloadSchedState(cid) {
  const api = await waitForApi();
  if (!api || typeof api.get_schedule_class_state !== 'function') return;
  const prevLessons = (__schedState && Array.isArray(__schedState.lessons)) ? __schedState.lessons.length : -1;
  const res = await api.get_schedule_class_state(cid || __schedClassId);
  if (res) {
    const dbCount = (res && Array.isArray(res.lessons)) ? res.lessons.length : 0;
    // Ф3: источник правды сетки — БД. Если в памяти держалось другое число уроков, чем в БД,
    // это рассинхрон: не молчим, пишем в консоль и перечитываем БД.
    if (prevLessons >= 0 && prevLessons !== dbCount) {
      try { console.warn(`[sched] рассинхрон устранён: в памяти было ${prevLessons} уроков, в БД ${dbCount} — сетка перечитана из БД`); } catch (e) {}
    }
    __schedState = res;
  }
}

async function placeArbitraryLesson(cid, day, slot, payload) {
  pushSchedUndoSnapshot();
  const title = (payload && payload.lessonTitle) || '';
  if (!title.trim()) { showSchedToast('Введите название произвольного урока'); return; }
  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') { showSchedToast('Метод set_class_lessons недоступен'); return; }
  const loads = __schedState?.loads || [];
  const loadIds = new Set(loads.filter(l => Number(l.class_id) === cid).map(l => Number(l.id)));
  const classLessons = (__schedState?.lessons || []).filter(ls => schedLessonBelongsToClass(ls, cid, loadIds) || (ls.load_id == null && Number(ls.lesson_class_id) === cid));
  const entries = classLessons.map(ls => ({ load_id: ls.load_id == null ? null : Number(ls.load_id), day: Number(ls.day), slot: Number(ls.slot), room_id: ls.room_id == null ? null : Number(ls.room_id), lesson_title: ls.lesson_title || '', lesson_teacher: ls.lesson_teacher || '' }));
  entries.push({ load_id: null, day: Number(day), slot: Number(slot), room_id: payload.roomId == null ? null : Number(payload.roomId), lesson_title: title.trim(), lesson_teacher: (payload.lessonTeacher || '').trim() });
  const res = await api.set_class_lessons(cid, entries);
  if (!res || res.ok === false) { showSchedToast(res?.error || 'Не удалось поставить произвольный урок'); return; }
  __schedFreeSlots = [];
  __schedArbitraryTarget = null;
  const pop = document.getElementById('schedPlacementPopover');
  if (pop) pop.remove();
  await reloadSchedState(cid);
  renderScheduleView();
  showSchedToast('Произвольный урок поставлен');
}

function openArbitraryFormPopover() {
  const t = __schedArbitraryTarget || __schedPlacementTarget;
  if (!t) { showSchedToast('Сначала кликните по пустой ячейке в сетке'); return; }
  // У4: открытие произвольной формы закрывает предыдущее меню ячейки.
  closeSchedCellMenu();
  const cls = (__schedState?.classes || []).find(c => Number(c.id) === Number(t.classId));
  if (!cls) return;
  const teacherOpts = (__schedState?.teachers || []).map(x => `<option value="${esc(x.name)}">${esc(x.name)}</option>`).join('');
  const roomOpts = (__schedState?.rooms || []).map(r => `<option value="${Number(r.id)}">${esc(r.name)}</option>`).join('');
  let pop = document.getElementById('schedPlacementPopover');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'schedPlacementPopover';
    pop.className = 'ov-place-popover';
    document.body.appendChild(pop);
  }
  pop.innerHTML = `
    <div class="ov-pm-head">
      <span><strong>${esc(cls.label)}</strong> · ${esc(cfgDayLabel(t.day))}, ${t.slot} — произвольный урок</span>
      <button type="button" class="ov-pm-close" id="closePlacementPopoverBtn" title="Закрыть">✕</button>
    </div>
    <div class="ov-pm-list" style="padding:6px 4px;">
      <input id="schedArbTitle" type="text" placeholder="Название урока (вне плана)" style="width:100%;box-sizing:border-box;margin-bottom:6px;font-size:12.5px;padding:5px 7px;border:1px solid #d1d5db;border-radius:6px;" />
      <select id="schedArbTeacher" style="width:100%;box-sizing:border-box;margin-bottom:6px;font-size:12.5px;padding:5px 7px;border:1px solid #d1d5db;border-radius:6px;">
        <option value="">Учитель не назначен</option>
        ${teacherOpts}
      </select>
      <select id="schedArbRoom" style="width:100%;box-sizing:border-box;margin-bottom:6px;font-size:12.5px;padding:5px 7px;border:1px solid #d1d5db;border-radius:6px;">
        <option value="">Кабинет не выбран</option>
        ${roomOpts}
      </select>
      <button type="button" class="btn btn-primary btn-mini" data-arbitrary-place="1" style="width:100%">Поставить произвольный урок</button>
      <button type="button" class="btn-mini" data-arbitrary-close="1" style="width:100%;margin-top:4px;">Отмена</button>
    </div>
  `;
  positionPopoverNearCell(pop, t.classId, Number(t.day), Number(t.slot));
  __schedArbitraryTarget = { classId: t.classId, day: t.day, slot: t.slot };
  const ti = document.getElementById('schedArbTitle');
  if (ti) ti.focus({ preventScroll: true });
  const closeB = document.getElementById('closePlacementPopoverBtn');
  if (closeB) closeB.onclick = () => { clearSchedTransient(); renderScheduleView(); };
  const placeB = pop.querySelector('[data-arbitrary-place]');
  if (placeB) placeB.onclick = () => {
    const t2 = __schedArbitraryTarget; if (!t2) return;
    const titleEl = document.getElementById('schedArbTitle');
    const teacherSel = document.getElementById('schedArbTeacher');
    const roomSel = document.getElementById('schedArbRoom');
    const roomVal = roomSel ? roomSel.value : '';
    placeArbitraryLesson(t2.classId, t2.day, t2.slot, { lessonTitle: titleEl ? titleEl.value : '', lessonTeacher: teacherSel ? teacherSel.value : '', roomId: roomVal === '' ? null : Number(roomVal) });
  };
  const close2 = pop.querySelector('[data-arbitrary-close]');
  if (close2) close2.onclick = () => { clearSchedTransient(); renderScheduleView(); };
}
let __schedCellIssues = new Map(); // `${classId}:${day}:${slot}` -> { conflicts: [], clarifies: [] } (последний прогон проверок)
window.__schedCellIssues = __schedCellIssues;
// B20: ЕДИНЫЙ источник индикаторов панели (чипов) — те же проверки, что красят ячейки (__schedCellIssues из evaluateScheduleDiagnostics). Отдельного пересчёта конфликтов класса нет.
function schedClassChecks(classId) {
  const issues = (typeof __schedCellIssues !== 'undefined' && __schedCellIssues instanceof Map) ? __schedCellIssues : (window.__schedCellIssues instanceof Map ? window.__schedCellIssues : new Map());
  const cid = Number(classId);
  const prefix = String(cid) + ':';
  let conflicts = 0, clarifies = 0;
  for (const [key, bucket] of issues) {
    if (typeof key === 'string' && key.startsWith(prefix)) {
      const b = bucket || {};
      if ((b.conflicts || []).length > 0) conflicts += 1;
      if ((b.clarifies || []).length > 0) clarifies += 1;
    }
  }
  return { conflictCount: conflicts, clarifyCount: clarifies };
}
window.schedClassChecks = schedClassChecks;
let __schedFreeSlots = []; // [{ classId, day, slot }] — подсветка «свободных вариантов»
let __schedUndoStack = []; // снимки __schedState.lessons до каждого изменения (история, 50 шагов)
let __schedRedoStack = []; // снимки для «Вернуть» — повтор отменённого действия
const SCHED_UNDO_LIMIT = 50;
let __schedShiftView = 'both'; // 'both' | '1' | '2'
let __schedPersonalStripDays = 3; // полосы по дням в «Нагрузке»/«Кабинете»: 3 (Пн-Ср), при не влезании — 2
let __schedIssuesOpen = false;

// §3 drag&drop карточки урока: фантом + перенос слота внутри своего класса
let __schedDrag = null; // { cid, day, slot, rows:[lesson-buf], label }
let __schedDragSuppressClick = false;
let __schedDragRealMove = false; // true только после реального движения фантома (не после простого клика)

// §4 массовое удаление: выделение диапазона зажатием+протягиванием (рамка как в Excel)
// + мини-панель «Удалить». НЕ конфликтует с §3 drag&drop карточки: drag стартует на ЗАНЯТОЙ
// клетке, marquee — на ПУСТОЙ (развилка в schedStartDragFromCell).
let __schedMarquee = null;            // { cid, day, slot } якорь активной рамки (null = рамки нет)
let __schedMarqueeCells = new Set();  // ['cid:day:slot'] зафиксированное выделение (после pointerup)
let __schedMarqueeSuppressClick = false; // гасит клик-следствие pointerup рамки (иначе откроется поповер)
// §4 perf: кэш DOM-ячеек + rAF-цикл (не сканировать сетку на каждом pointermove — ФПС)
let __schedMarqueeNodes = null;   // [{ el, cid, cIdx, day, slot }] — кэш при старте/рендере
let __schedMarqueePrevKeys = [];  // последние подсвеченные ключи для дифф-подсветки
let __schedMarqueeRAF = 0;        // id rAF-цикла рамки
let __schedMarqueeLast = null;    // последний pointermove (для цикла)

// Принадлежность записи lessons классу: по load_id нагрузки класса ИЛИ по
// lesson_class_id для произвольных уроков «вне плана» (load_id NULL, ТЗ §11).
function schedLessonBelongsToClass(ls, cid, loadIdsSet) {
  const lid = ls.load_id == null ? null : Number(ls.load_id);
  if (lid != null && loadIdsSet && loadIdsSet.has(lid)) return true;
  if (lid == null && ls.lesson_class_id != null && Number(ls.lesson_class_id) === Number(cid)) return true;
  return false;
}

function schedClassLessonRows(cid) {
  const cLoads = (__schedState?.loads || []).filter(l => Number(l.class_id) === cid);
  const cLoadIds = new Set(cLoads.map(l => Number(l.id)));
  return (__schedState?.lessons || [])
    .filter(ls => {
      const lid = ls.load_id == null ? null : Number(ls.load_id);
      return (lid != null && cLoadIds.has(lid)) || (lid == null && Number(ls.lesson_class_id) === cid);
    })
    .map(ls => ({
      load_id: ls.load_id == null ? null : Number(ls.load_id),
      day: Number(ls.day),
      slot: Number(ls.slot),
      room_id: ls.room_id == null ? null : Number(ls.room_id),
      room_name: ls.room_name || '',
      lesson_title: ls.lesson_title || '',
      lesson_teacher: ls.lesson_teacher || '',
      lesson_class_id: Number(ls.lesson_class_id) || cid,
    }));
}

function schedLoadRootId(loadsById, lid) {
  if (lid == null) return null;
  let cur = loadsById.get(Number(lid));
  let guard = 0;
  while (cur && cur.parent_load_id != null && guard < 12) { cur = loadsById.get(Number(cur.parent_load_id)); guard++; }
  return cur ? Number(cur.id) : Number(lid);
}

function schedSlotLessonRows(cid, day, slot, extraRows) {
  const loadIds = new Set((__schedState?.loads || []).filter(l => Number(l.class_id) === cid).map(l => Number(l.id)));
  const rows = (__schedState?.lessons || []).filter(ls =>
    (ls.load_id != null ? schedLessonBelongsToClass(ls, cid, loadIds) : Number(ls.lesson_class_id) === cid) &&
    Number(ls.day) === Number(day) && Number(ls.slot) === Number(slot));
  (extraRows || []).filter(r => Number(r.day) === Number(day) && Number(r.slot) === Number(slot)).forEach(r => rows.push(r));
  return rows;
}

/* Алиас: drag-код (schedStartDragFromCell/finishDrag) вызывает по старому имени */
const schedCellLessonRows = schedSlotLessonRows;

function schedCellRowsCompat(rows, loadsById) {
  // Совместимость строк уроков ОДНОЙ ячейки (класс, день, слот). Половинки одного деления
  // (общий parent_load_id) — это ОДИН урок класса, а не «вместе нельзя» (В18). Две обычные
  // нагрузки одной «пары предметов» (общий pair_id) — можно: место под Д1.2, слот пары легален.
  // Иначе у класса в слоте больше одного урока — конфликт с нейтральной причиной (В13).
  if (!rows || rows.length <= 1) return { ok: true, reason: '' };
  const loadOf = (r) => (r.load_id != null ? loadsById.get(Number(r.load_id)) : null);
  const subs = rows.filter(r => loadOf(r)?.parent_load_id != null);
  if (subs.length === rows.length) {
    const parents = new Set(subs.map(r => Number(loadOf(r).parent_load_id)));
    if (parents.size === 1) return { ok: true, reason: '' }; // половины одного деления
  }
  const regulars = rows.filter(r => loadOf(r)?.parent_load_id == null && loadOf(r)?.pair_id != null);
  if (regulars.length === rows.length) {
    const pairs = new Set(regulars.map(r => Number(loadOf(r).pair_id)));
    if (pairs.size === 1) return { ok: true, reason: '' }; // пара предметов (Д1.2)
  }
  const rootOf = (r, i) => {
    if (r.load_id == null) return '@off' + i;
    let cur = loadOf(r); let g = 0;
    while (cur && cur.parent_load_id != null && g < 12) { cur = loadsById.get(Number(cur.parent_load_id)); g++; }
    return cur ? ('r' + Number(cur.id)) : ('r' + Number(r.load_id));
  };
  const roots = rows.map((r, i) => rootOf(r, i));
  if (new Set(roots).size === 1) return { ok: true, reason: '' };
  const names = Array.from(new Set(rows.map(r => {
    const ld = loadOf(r);
    return ld ? (ld.short_name || ld.subject_name || 'Урок') : (r.lesson_title || 'Урок');
  }))).filter(Boolean);
  return { ok: false, reason: 'в слоте уже: ' + (names.length ? names.join(', ') : 'другой урок') };
}

function schedSlotMultiLegal(cid, day, slot, extraRows) {
  const rows = schedSlotLessonRows(cid, day, slot, extraRows);
  if (rows.length <= 1) return { ok: true, reason: '' };
  const loadsById = new Map((__schedState?.loads || []).filter(l => Number(l.class_id) === cid).map(l => [Number(l.id), l]));
  return schedCellRowsCompat(rows, loadsById);
}

function schedEnsureDragDocListeners() {
  if (document.body.dataset.schedDragBound) return;
  document.body.dataset.schedDragBound = '1';
  document.addEventListener('pointermove', (e) => {
    if (__schedMarquee) { schedExtendMarquee(e); return; }
    if (!__schedDrag) return;
    __schedDrag.dragMoved = true;
    __schedDragRealMove = true;
    schedMovePhantom(e);
  });
  document.addEventListener('pointerup', (e) => {
    if (__schedMarquee) { schedFinishMarquee(e); return; }
    if (!__schedDrag) return;
    schedFinishDrag(e);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Esc') {
      if (__schedDrag) schedCancelDrag();
      schedClearMarquee();
    } else if ((e.key === 'Delete' || e.key === 'Del')
        && !(e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)))) {
      schedDeleteMarqueeSelection();
    }
  });
}

function schedRowPairLabel(r) {
  const loads = (__schedState?.loads || []);
  if (r.load_id == null) return { l1: r.lesson_title || 'Урок', l2: (r.lesson_teacher || '').trim() };
  const ld = loads.find(l => Number(l.id) === r.load_id);
  const tn = ld ? (ld.teacher_name || '').trim() : '';
  const rn = r.room_name || '';
  return { l1: ld ? (ld.short_name || ld.subject_name || 'Урок') : 'Урок', l2: [tn, rn].filter(Boolean).join(' · ') };
}

// поднагрузки root-нагрузки с pair_mode=2 («двойка») в тот же день переносим вместе
function schedPairFamilyLoadIds(loadId) {
  const loads = (__schedState?.loads || []);
  const start = loads.find(l => Number(l.id) === loadId);
  if (!start) return new Set();
  const rootId = start.parent_load_id != null ? Number(start.parent_load_id) : Number(start.id);
  const root = loads.find(l => Number(l.id) === rootId);
  if (!root || Number(root.pair_mode || 0) !== 2) return new Set();
  const fam = new Set();
  loads.filter(l => Number(l.id) === rootId || Number(l.parent_load_id) === rootId).forEach(l => fam.add(Number(l.id)));
  return fam;
}

function schedStartDragFromCell(cellEl, e) {
  schedClearMarquee(); // старт карточки/др. гасит рамку массового выделения
  const cid = parseInt(cellEl.dataset.classId, 10);
  const day = parseInt(cellEl.dataset.day, 10);
  const slot = parseInt(cellEl.dataset.slot, 10);
  if (isNaN(cid) || isNaN(day) || isNaN(slot)) return;
  if (__schedViewMode !== 'school' && __schedViewMode !== 'class') return;
  const rows = schedCellLessonRows(cid, day, slot);
  if (!rows.length) { schedStartMarquee(cellEl, e); return; }
  __schedDragSuppressClick = false;
  const labels = rows.map(r => {
    if (r.load_id == null) return r.lesson_title || 'Урок';
    const ld = (__schedState?.loads || []).find(l => Number(l.id) === r.load_id);
    return ld ? (ld.short_name || ld.subject_name || 'Урок') : 'Урок';
  }).slice(0, 2);
  __schedDrag = { cid, day, slot, rows, label: labels.join(' / '), pairLines: rows.map(r => schedRowPairLabel(r)) };
  schedEnsureDragDocListeners();
  const ph = document.createElement('div');
  ph.id = 'schedDragPhantom';
  ph.className = 'ov-drag-phantom';
  const pl = __schedDrag.pairLines || [];
  const l1 = pl.map(p => p.l1).slice(0, 2).join(' / ');
  const l2 = pl.map(p => p.l2).filter(Boolean).slice(0, 2).join(' / ');
  ph.innerHTML = `<div class="ov-phantom-line1">${esc(l1)}</div>` + (l2 ? `<div class="ov-phantom-line2">${esc(l2)}</div>` : '');
  document.body.appendChild(ph);
  schedMovePhantom(e);
  cellEl.classList.add('ov-drag-source');
  document.body.classList.add('ov-dragging');
  e.preventDefault();
}

function schedMovePhantom(e) {
  const ph = document.getElementById('schedDragPhantom');
  if (!ph) return;
  ph.style.left = (e.clientX + 14) + 'px';
  ph.style.top = (e.clientY + 14) + 'px';
  document.querySelectorAll('.ov-cell.ov-drag-over').forEach(el => el.classList.remove('ov-drag-over'));
  const t = document.elementFromPoint(e.clientX, e.clientY);
  const cell = t && t.closest ? t.closest('.ov-cell') : null;
  if (cell && __schedDrag && Number(cell.dataset.classId) === __schedDrag.cid) cell.classList.add('ov-drag-over');
}

function schedCancelDrag() {
  const ph = document.getElementById('schedDragPhantom');
  if (ph) ph.remove();
  document.querySelectorAll('.ov-cell.ov-drag-source, .ov-cell.ov-drag-over').forEach(el => el.classList.remove('ov-drag-source', 'ov-drag-over'));
  document.body.classList.remove('ov-dragging');
  __schedDrag = null;
  __schedDragSuppressClick = __schedDragRealMove;
  __schedDragRealMove = false;
  requestAnimationFrame(() => { __schedDragSuppressClick = false; });
}

function schedFinishDrag(e) {
  const src = __schedDrag;
  if (!src) return schedCancelDrag();
  const ph = document.getElementById('schedDragPhantom');
  if (ph) ph.remove();
  document.querySelectorAll('.ov-cell.ov-drag-source, .ov-cell.ov-drag-over').forEach(el => el.classList.remove('ov-drag-source', 'ov-drag-over'));
  document.body.classList.remove('ov-dragging');
  const moved = src.dragMoved === true;
  __schedDragRealMove = moved;
  __schedDragSuppressClick = moved;
  requestAnimationFrame(() => { __schedDragSuppressClick = false; __schedDragRealMove = false; });
  __schedDrag = null;
  if (!moved || !e) return;
  const t = e.target && e.target.closest ? e.target.closest('.ov-cell') : null;
  if (!t) return;
  const tcid = parseInt(t.dataset.classId, 10);
  const tday = parseInt(t.dataset.day, 10);
  const tslot = parseInt(t.dataset.slot, 10);
  if (isNaN(tcid) || isNaN(tday) || isNaN(tslot)) return;
  if (tcid !== src.cid) { showSchedToast('Перенос — только внутри своего класса'); return; }
  if (tday === src.day && tslot === src.slot) return;
  const loadsById = new Map((__schedState?.loads || []).map(l => [Number(l.id), l]));
  const classRows = schedClassLessonRows(src.cid);
  const srcCellRows = classRows.filter(r => Number(r.day) === src.day && Number(r.slot) === src.slot);
  let groupRows = srcCellRows.slice();
  const famIds = new Set();
  for (const r of srcCellRows) { const f = schedPairFamilyLoadIds(r.load_id); for (const x of f) famIds.add(x); }
  if (famIds.size) {
    for (const r of classRows) {
      if (Number(r.day) === src.day && famIds.has(Number(r.load_id)) && !groupRows.includes(r)) groupRows.push(r);
    }
  }
  const srcCellKeys = new Set(groupRows.map(r => `${Number(r.day)}:${Number(r.slot)}`));
  const targetRows = classRows.filter(r => Number(r.day) === tday && Number(r.slot) === tslot);
  const swapMode = targetRows.length > 0 && !srcCellKeys.has(`${tday}:${tslot}`);
  const kept = classRows.filter(r => !(srcCellKeys.has(`${Number(r.day)}:${Number(r.slot)}`) || (swapMode && Number(r.day) === tday && Number(r.slot) === tslot)));
  const placed = groupRows.map(r => ({ ...r, day: tday, slot: tslot }));
  const allRows = swapMode ? kept.concat(placed).concat(targetRows.map(r => ({ ...r, day: src.day, slot: src.slot }))) : kept.concat(placed);
  schedDoMoveLessons(src, allRows, tday, tslot, swapMode);
}

async function schedDoMoveLessons(src, allRows, tday, tslot, swapNow = false) {
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api || typeof api.set_class_lessons !== 'function') { showSchedToast('Перенос: метод недоступен — обновите приложение'); return; }
  try {
    const res = await api.set_class_lessons(src.cid, allRows);
    if (res && res.ok) {
      await reloadSchedState(src.cid);
      __schedSelectedCell = { classId: src.cid, day: tday, slot: tslot };
      clearSchedTransient();
      renderScheduleView();
      const srcLabel = (readSchoolSettings().days[src.day - 1] || String(src.day));
      const dayLabel = (readSchoolSettings().days[tday - 1] || String(tday));
      showSchedToast(swapNow
        ? `Поменяно местами: ${src.label} — ${dayLabel} ${src.slot} ↔ ${dayLabel} ${tslot}`
        : `Перенесено: ${src.label} — ${srcLabel} ${src.slot} → ${dayLabel} ${tslot}`);
    } else {
      showSchedToast('Перенос не сохранён: ' + (res && res.error ? res.error : 'ошибка'));
    }
  } catch (err) {
    showSchedToast('Перенос: ' + (err && err.message ? err.message : 'ошибка'));
  }
}

// О7: «замена из подсказки» — кандидатов программа находит сама по занятости (педагоги, свободные
// в этих слотах; первыми — ведущие тот же предмет). Клик по кандидату назначает замену в один клик
// (добавляет оперативное правило teacher_substitution); проверки и решатель уже считают по заместителю.
// Никакой молчаливой автопостановки. Меню ячейки (У1) не трогаем.
function schedIssueLoadIdsFor(cid, day, slot) {
  const loads = (__schedState?.loads || []);
  const loadsById = new Map(loads.map(l => [Number(l.id), l]));
  const loadIds = new Set(loads.filter(l => Number(l.class_id) === cid).map(l => Number(l.id)));
  const effTeacher = (loadId, d) => { try { return typeof schedEffectiveTeacher === 'function' ? schedEffectiveTeacher(loadsById, schedOpRules(__schedState), loadId, d) : null; } catch (e) { return null; } };
  const tOffMap = typeof schedTeacherOffMap === 'function' ? schedTeacherOffMap(__schedState) : null;
  const lsBelongs = (ls) => schedLessonBelongsToClass(ls, cid, loadIds);
  const cellLessons = (__schedState?.lessons || []).filter(ls => lsBelongs(ls) && Number(ls.day) === Number(day) && Number(ls.slot) === Number(slot));
  const effTidUnavailable = (ls) => {
    const ld = ls.load_id != null ? loadsById.get(Number(ls.load_id)) : null;
    const et = ls.load_id != null ? effTeacher(Number(ls.load_id), day) : null;
    const tid = et && et.id != null ? Number(et.id) : (ld && ld.teacher_id != null ? Number(ld.teacher_id) : null);
    if (tid == null) return false;
    const td = tOffMap ? tOffMap.get(tid) : null;
    const tdd = td ? td.get(Number(day)) : null;
    if (tdd && (tdd.wholeDay.has(Number(day)) || tdd.slots.has(Number(slot)))) return true;
    const opRules = schedOpRules(__schedState);
    const oTeach = opRules && opRules.teacher ? opRules.teacher.get(tid) : null;
    const oTd = oTeach ? oTeach.get(Number(day)) : null;
    if (oTd && (oTd.wholeDay.has(Number(day)) || oTd.slots.has(Number(slot)))) return true;
    return false;
  };
  const eligible = [];
  for (const ls of cellLessons) { if (ls.load_id == null) continue; if (effTidUnavailable(ls)) eligible.push(Number(ls.load_id)); }
  return Array.from(new Set(eligible));
}
window.schedIssueLoadIdsFor = schedIssueLoadIdsFor;

async function schedIssueShowReplace(btn) {
  const li = btn && btn.closest ? btn.closest('li[data-ri-cid]') : null;
  const cid = li ? parseInt(li.dataset.riCid, 10) : null;
  const day = li ? parseInt(li.dataset.riDay, 10) : null;
  const slot = li ? parseInt(li.dataset.riSlot, 10) : null;
  const box = li ? li.querySelector('.sched-issue-cands') : null;
  if (cid == null || day == null || slot == null || !box) { showSchedToast('Нет ячейки для подбора замены'); return; }
  const eligible = schedIssueLoadIdsFor(cid, day, slot);
  if (!eligible.length) { showSchedToast('В этой ячейке нет урока с недоступным педагогом'); return; }
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api || typeof api.get_substitution_candidates !== 'function') { showSchedToast('Метод get_substitution_candidates недоступен'); return; }
  let res;
  try { res = await api.get_substitution_candidates(eligible[0], [day]); } catch (e) { res = { ok: false, error: String(e) }; }
  if (!res || !res.ok) { showSchedToast((res && res.error) ? res.error : 'Не удалось подобрать кандидатов'); return; }
  const all = (res.candidates_same_subject || []).concat(res.candidates_other || []);
  const daysJson = JSON.stringify([day]);
  let html = '';
  if (!all.length) {
    html = '<span class="sched-issue-cands-empty">' + esc(res.no_candidates_reason || 'педагог недоступен, кандидатов нет: назначьте замену позже или снимите час') + '</span>';
  } else {
    (res.candidates_same_subject || []).forEach(c => { html += '<button type="button" class="sched-issue-cand-chip sched-cand-same" data-load="' + res.load_id + '" data-sub="' + c.teacher_id + '" data-days="' + esc(daysJson) + '" title="' + esc(c.teacher_name + ' — тот же предмет') + '">' + esc(c.teacher_name) + '</button>'; });
    (res.candidates_other || []).forEach(c => { html += '<button type="button" class="sched-issue-cand-chip" data-load="' + res.load_id + '" data-sub="' + c.teacher_id + '" data-days="' + esc(daysJson) + '">' + esc(c.teacher_name) + '</button>'; });
  }
  box.innerHTML = html;
  box.querySelectorAll('.sched-issue-cand-chip').forEach(chip => {
    chip.onclick = async () => {
      const api2 = typeof waitForApi === 'function' ? await waitForApi() : null;
      if (!api2 || typeof api2.add_operational_rule !== 'function') { showSchedToast('Метод add_operational_rule недоступен'); return; }
      let r;
      try { r = await api2.add_operational_rule('teacher_substitution', { load_id: parseInt(chip.dataset.load, 10), substitute_teacher_id: parseInt(chip.dataset.sub, 10), days: JSON.parse(chip.dataset.days || '[]') }); } catch (e) { r = { ok: false, error: String(e) }; }
      if (r && r.ok) {
        box.innerHTML = '';
        await reloadSchedState(__schedClassId);
        if (typeof renderScheduleView === 'function') renderScheduleView();
        showSchedToast('Замена назначена — проверки и решатель учитывают заместителя');
      } else { showSchedToast((r && r.error) ? r.error : 'Не удалось назначить замену'); }
    };
  });
}
window.schedIssueShowReplace = schedIssueShowReplace;

function schedSuppressDragClick() {
  if (__schedDragSuppressClick && __schedDragRealMove) { __schedDragSuppressClick = false; __schedDragRealMove = false; return true; }
  __schedDragSuppressClick = false;
  return false;
}

// §4 часть A: подвижная рамка выделения (start/extend/finish/column-order) ----------------

function schedClassColumnOrder() {
  const order = [];
  const seen = new Set();
  document.querySelectorAll('.ov-cell[data-class-id]').forEach(td => {
    const c = Number(td.dataset.classId);
    if (!seen.has(c)) { seen.add(c); order.push(c); }
  });
  return order.length ? order : (__schedClassId != null ? [Number(__schedClassId)] : []);
}

function schedClassColumnIndex(cid) {
  return schedClassColumnOrder().indexOf(Number(cid));
}

function schedRebuildMarqueeNodes() {
  const out = [];
  const order = schedClassColumnOrder();
  document.querySelectorAll('.ov-cell[data-class-id][data-day][data-slot]').forEach(td => {
    const cid = Number(td.dataset.classId);
    const ci = order.indexOf(cid);
    if (ci === -1) return;
    out.push({ el: td, cid, cIdx: ci, day: Number(td.dataset.day), slot: Number(td.dataset.slot) });
  });
  __schedMarqueeNodes = out.length ? out : null;
}

function schedMarqueeCellEl(k) {
  const parts = k.split(':');
  return document.querySelector(`.ov-cell[data-class-id="${parts[0]}"][data-day="${parts[1]}"][data-slot="${parts[2]}"]`);
}

function schedEnsureMarqueeLoop() {
  if (__schedMarquee && !__schedMarqueeRAF) __schedMarqueeRAF = requestAnimationFrame(schedMarqueeLoop);
}

function schedMarqueeLoop() {
  __schedMarqueeRAF = 0;
  if (!__schedMarquee) return;
  __schedMarqueeRAF = requestAnimationFrame(schedMarqueeLoop);
  const e = __schedMarqueeLast;
  if (!e) return;
  if (__schedMarquee.moved || e.clientX != null) schedMarqueeScrollStep(e);
  schedExtendMarqueeTo(e.clientX, e.clientY);
}

// плавный динамический авто-скролл: «зона» у края контейнера, скорость ~ (1 - дистанция/зона)^2 → мягко, ускоряется при приближении к краю
function schedMarqueeScrollStep(e) {
  if (!__schedMarquee) return;
  const x = e.clientX, y = e.clientY;
  document.querySelectorAll('.ov-scroll').forEach(el => {
    const r = el.getBoundingClientRect();
    if (x < r.left - 96 || x > r.right + 96 || y < r.top - 96 || y > r.bottom + 96) return;
    const zone = 72;
    let dx = 0, dy = 0;
    if (y > r.bottom - zone && y < r.bottom) { const t = Math.min(1, (r.bottom - y) / zone); dy = Math.round(2 + 15 * t * t); }
    if (y < r.top + zone && y > r.top) { const t = Math.min(1, (y - r.top) / zone); dy = -Math.round(2 + 15 * t * t); }
    if (x > r.right - zone && x < r.right) { const t = Math.min(1, (r.right - x) / zone); dx = Math.round(3 + 24 * t * t); }
    if (x < r.left + zone && x > r.left) { const t = Math.min(1, (r.left - x) / zone * -1 + 0); dx = -Math.round(3 + 24 * Math.min(1, (r.right - x) / zone) * 0); }
    // левая/правая зоны — корректно от знака
    if (x > r.right - zone && x < r.right) { const t = Math.min(1, (r.right - x) / zone); dx = Math.round(3 + 24 * t * t); }
    else if (x < r.left + zone && x > r.left) { const t = Math.min(1, (r.left - x + 0) / zone); dx = -Math.round(3 + 24 * t * t); }
    if (dx) el.scrollLeft += dx;
    if (dy) el.scrollTop += dy;
  });
}

// точка входа из pointermove — только записываем событие (тяжёлое делает rAF-цикл, не 60 раз/сек в DOM)
function schedExtendMarquee(e) {
  if (!__schedMarquee) return;
  __schedMarquee.moved = true;
  __schedMarqueeLast = e;
  schedEnsureMarqueeLoop();
}

// выделение = геометрическая полоса между якорем и курсором (колонки классов × видимые строки), не «слоты 1..N в каждом дне»
function schedExtendMarqueeTo(x, y) {
  if (!__schedMarquee) return;
  const t = document.elementFromPoint(x, y);
  const cell = t && t.closest ? t.closest('.ov-cell[data-class-id][data-day][data-slot]') : null;
  let cIdx = __schedMarquee.colIdx, cTop = __schedMarquee.top, cBot = __schedMarquee.bottom;
  if (cell) {
    cIdx = schedClassColumnIndex(Number(cell.dataset.classId));
    const r = cell.getBoundingClientRect();
    cTop = r.top; cBot = r.bottom;
    __schedMarquee.lastCell = { cid: Number(cell.dataset.classId), top: cTop, bottom: cBot };
  } else if (__schedMarquee.lastCell) {
    cIdx = schedClassColumnIndex(__schedMarquee.lastCell.cid);
    cTop = __schedMarquee.lastCell.top; cBot = __schedMarquee.lastCell.bottom;
  }
  const a = __schedMarquee;
  const minC = Math.min(a.colIdx, cIdx), maxC = Math.max(a.colIdx, cIdx);
  const minY = Math.min(a.top, cTop), maxY = Math.max(a.bottom, cBot);
  const keys = new Set();
  if (__schedMarqueeNodes) {
    for (const n of __schedMarqueeNodes) {
      if (n.cIdx < minC || n.cIdx > maxC) continue;
      const rc = n.el.getBoundingClientRect();
      if (rc.bottom <= minY + 1 || rc.top >= maxY - 1) continue;
      keys.add(`${n.cid}:${n.day}:${n.slot}`);
    }
  }
  if (keys.size !== __schedMarqueeCells.size || ![...keys].every(k => __schedMarqueeCells.has(k))) {
    __schedMarqueeCells = keys;
    schedApplyMarqueeHighlight();
  } else {
    __schedMarqueeCells = keys;
  }
}

function schedStartMarquee(cellEl, e) {
  const cid = parseInt(cellEl.dataset.classId, 10);
  const day = parseInt(cellEl.dataset.day, 10);
  const slot = parseInt(cellEl.dataset.slot, 10);
  if (isNaN(cid) || isNaN(day) || isNaN(slot)) return;
  if (__schedViewMode !== 'school' && __schedViewMode !== 'class') return;
  const rect = cellEl.getBoundingClientRect();
  __schedMarqueeSuppressClick = false;
  __schedMarqueeLast = e;
  __schedMarqueeRAF = 0;
  __schedMarqueePrevKeys = [];
  schedRebuildMarqueeNodes();
  // рамка — в ВИДИМЫХ координатах (работает и когда сетка прокручена): якорь ячейки + её колонка/полоса строк
  __schedMarquee = { cid, day, slot, moved: false, colIdx: schedClassColumnIndex(cid),
                     top: rect.top, bottom: rect.bottom,
                     lastCell: { cid, top: rect.top, bottom: rect.bottom } };
  schedEnsureDragDocListeners();
  document.body.classList.add('ov-marquee');
  schedClearMarqueeCells(false);
  schedEnsureMarqueeLoop();
  e.preventDefault();
}

function schedFinishMarquee(e) {
  if (!__schedMarquee) return;
  if (__schedMarqueeRAF) { cancelAnimationFrame(__schedMarqueeRAF); __schedMarqueeRAF = 0; }
  const moved = __schedMarquee.moved === true;
  const hadCells = __schedMarqueeCells.size > 0;
  document.body.classList.remove('ov-marquee');
  __schedMarquee = null;
  __schedMarqueeLast = null;
  if (moved && hadCells) { __schedMarqueeSuppressClick = true; schedShowMarqueePanel(); }
  else { schedClearMarqueeCells(true); }
  requestAnimationFrame(() => { __schedMarqueeSuppressClick = false; });
}

function schedSuppressMarqueeClick() {
  if (__schedMarqueeSuppressClick) { __schedMarqueeSuppressClick = false; return true; }
  return false;
}

// §4 часть B: подсветка рамки, мини-панель «Удалить», само удаление ------------------

function schedClearMarqueeCells(removePanel) {
  __schedMarqueeCells = new Set();
  __schedMarqueePrevKeys = [];
  document.querySelectorAll('.ov-cell.ov-marquee-selected').forEach(td => td.classList.remove('ov-marquee-selected'));
  if (removePanel) schedHideMarqueePanel();
}

function schedClearMarquee() {
  if (__schedMarqueeRAF) { cancelAnimationFrame(__schedMarqueeRAF); __schedMarqueeRAF = 0; }
  __schedMarquee = null;
  __schedMarqueeLast = null;
  __schedMarqueeNodes = null;
  schedClearMarqueeCells(true);
  document.body.classList.remove('ov-marquee');
}

// дифф-подсветка: тащим/снимаем класс только у изменившихся ячеек (не скан+переписывание всей сетки на каждый кадр)
function schedApplyMarqueeHighlight() {
  const cur = Array.from(__schedMarqueeCells);
  const prev = __schedMarqueePrevKeys;
  if (!prev || !prev.length) {
    document.querySelectorAll('.ov-cell.ov-marquee-selected').forEach(td => td.classList.remove('ov-marquee-selected'));
    for (const k of cur) { const el = schedMarqueeCellEl(k); if (el) el.classList.add('ov-marquee-selected'); }
    __schedMarqueePrevKeys = cur;
    schedPositionMarqueePanel();
    return;
  }
  const prevSet = new Set(prev);
  for (const k of prevSet) { if (!__schedMarqueeCells.has(k)) { const el = schedMarqueeCellEl(k); if (el) el.classList.remove('ov-marquee-selected'); } }
  for (const k of cur) { if (!prevSet.has(k)) { const el = schedMarqueeCellEl(k); if (el) el.classList.add('ov-marquee-selected'); } }
  __schedMarqueePrevKeys = cur;
  if (document.getElementById('schedMarqueePanel')) schedPositionMarqueePanel();
}

// для отладки/проверок: ключи выделенных ячеек
function schedMarqueeCellKeys() { return Array.from(__schedMarqueeCells); }

function schedShowMarqueePanel() {
  let panel = document.getElementById('schedMarqueePanel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'schedMarqueePanel';
    panel.innerHTML = `<span class="sched-marquee-count" id="schedMarqueeCount">0</span><button type="button" class="btn-marquee-del" data-sched-marquee-delete>Удалить</button><button type="button" class="btn-marquee-cross" data-sched-marquee-clear aria-label="Сбросить выделение">✕</button>`;
    document.body.appendChild(panel);
  }
  document.getElementById('schedMarqueeCount').textContent = `Ячейки: ${__schedMarqueeCells.size}`;
  schedPositionMarqueePanel();
}

function schedPositionMarqueePanel() {
  const panel = document.getElementById('schedMarqueePanel');
  if (!panel || !__schedMarqueeCells.size) { if (panel) panel.style.display = 'none'; return; }
  let top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity;
  for (const k of __schedMarqueeCells) {
    const parts = k.split(':');
    const cid = Number(parts[0]), day = Number(parts[1]), slot = Number(parts[2]);
    const el = document.querySelector(`.ov-cell[data-class-id="${cid}"][data-day="${day}"][data-slot="${slot}"]`);
    if (el) { const r = el.getBoundingClientRect(); top = Math.min(top, r.top); left = Math.min(left, r.left); right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom); }
  }
  if (!isFinite(top)) { panel.style.display = 'none'; return; }
  panel.style.display = 'inline-flex';
  panel.style.left = Math.max(4, Math.min(left, window.innerWidth - 200)) + 'px';
  panel.style.top = Math.max(4, top - 46) + 'px';
}

function schedHideMarqueePanel() {
  const p = document.getElementById('schedMarqueePanel');
  if (p) p.remove();
}

// снять уроки во всех выделенных ячейках; половины/пары — целиком по существующим правилам
async function schedDeleteMarqueeSelection() {
  const keys = Array.from(__schedMarqueeCells);
  if (!keys.length) { schedClearMarquee(); return; }
  const byClass = new Map();
  for (const k of keys) {
    const parts = k.split(':');
    const cid = Number(parts[0]), day = Number(parts[1]), slot = Number(parts[2]);
    if (isNaN(cid) || isNaN(day) || isNaN(slot)) continue;
    if (!byClass.has(cid)) byClass.set(cid, []);
    byClass.get(cid).push({ day, slot });
  }
  if (!byClass.size) { schedClearMarquee(); return; }

  pushSchedUndoSnapshot(); // ОДИН шаг отмены на всё массовое удаление
  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') { showSchedToast('Метод set_class_lessons недоступен'); return; }

  const allLessons = __schedState?.lessons || [];
  const allLoads = __schedState?.loads || [];
  const loadClassMap = new Map(allLoads.map(l => [Number(l.id), Number(l.class_id)]));
  const lsClass = ls => {
    if (!ls) return null;
    if (ls.load_id != null) { const c = loadClassMap.get(Number(ls.load_id)); if (c != null && c !== 0) return c; }
    if (ls.lesson_class_id != null && Number(ls.lesson_class_id) !== 0) return Number(ls.lesson_class_id);
    return null;
  };

  let clearedAny = false;
  for (const [cid, cells] of byClass) {
    const clearSlots = new Set(cells.map(c => `${Number(c.day)}:${Number(c.slot)}`));
    const classLessons = allLessons.filter(ls => lsClass(ls) === cid);
    // расширение пар-двойки (pair_mode=2 «обязательно двойкой»): снимаем оба слота двойки в тот же день
    for (const c of cells) {
      const at = classLessons.filter(ls => Number(ls.day) === Number(c.day) && Number(ls.slot) === Number(c.slot));
      for (const ls of at) {
        const fam = schedPairFamilyLoadIds(ls.load_id);
        if (!fam.size) continue;
        const sameDay = classLessons.filter(l2 => Number(l2.day) === Number(c.day) && fam.has(Number(l2.load_id)));
        const slots = Array.from(new Set(sameDay.map(l2 => Number(l2.slot)))).sort((a, b) => a - b);
        for (const s of slots) {
          if (s === Number(c.slot) - 1 || s === Number(c.slot) + 1) clearSlots.add(`${Number(c.day)}:${s}`);
        }
      }
    }
    const remainingClassLessons = classLessons.filter(ls => !clearSlots.has(`${Number(ls.day)}:${Number(ls.slot)}`));
    const res = await api.set_class_lessons(cid, remainingClassLessons);
    if (!res || res.ok === false) { showSchedToast(res?.error || 'Не удалось убрать уроки'); continue; }
    clearedAny = true;
  }

  const snaps = schedCaptureScroll(); // #4: не сбрасывать горизонтальную прокрутку сетки после удаления
  try {
    await reloadSchedState(__schedClassId);
    schedClearMarquee();
    renderScheduleView();
  } finally {
    schedRestoreScroll(snaps);
  }
  showSchedToast(clearedAny ? 'Удалено: уроки в выделенных ячейках сняты' : 'В выделенных ячейках нет уроков');
}

// О5: живое состояние «в буфере есть копия сетки» (для доступности «Вставить»).
async function schedRefreshGridCopyInfo() {
  try {
    const api = typeof waitForApi === 'function' ? await waitForApi() : null;
    if (api && typeof api.get_grid_copy_info === 'function') {
      const res = await api.get_grid_copy_info();
      __schedHasGridCopy = !!(res && res.has_buffer);
    }
  } catch (e) {
    __schedHasGridCopy = false;
  }
}

function pushSchedUndoSnapshot() {
  if (!__schedState || !Array.isArray(__schedState.lessons)) return;
  const snap = __schedState.lessons.slice();
  // Повторный снимок с тем же содержимым (без изменения) не тратит шаг истории
  if (__schedUndoStack.length && schedLessonsEqual(__schedUndoStack[__schedUndoStack.length - 1], snap)) { __schedRedoStack = []; return; }
  __schedUndoStack.push(snap);
  if (__schedUndoStack.length > SCHED_UNDO_LIMIT) __schedUndoStack.shift();
  __schedRedoStack = []; // новая операция сетки сбрасывает «Вернуть»
  // Ф3: любая новая операция сетки делает устаревшим сохранённый «пакет решателя»
  // (после ручных правок откатывать к до-состоянию решателя было бы нечестно).
  (async () => {
    try {
      const a = (typeof waitForApi === 'function') ? await waitForApi() : null;
      if (a && typeof a.clear_grid_undo === 'function') await a.clear_grid_undo();
    } catch (e) { /* не блокируем работу сетки */ }
  })();
}

function schedLessonKey(ls) {
  if (!ls) return '';
  return [ls.load_id == null ? '' : Number(ls.load_id), Number(ls.day || 0), Number(ls.slot || 0), ls.room_id == null ? '' : Number(ls.room_id), String(ls.lesson_title || ''), String(ls.lesson_teacher || ''), Number(ls.lesson_class_id || 0)].join('|');
}

function schedLessonsEqual(a, b) {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  const ka = new Set(a.map(schedLessonKey)), kb = new Set(b.map(schedLessonKey));
  if (ka.size !== kb.size) return false;
  for (const k of ka) if (!kb.has(k)) return false;
  return true;
}

// Полный откат lessons до снимка target: для каждого класса, затронутого текущим ИЛИ
// целевым состоянием, перезаписываем lessons полным списком класса из target (пустой
// список = удаление). Так отмена первого урока в пустом классе и произвольные уроки
// (load_id null, lesson_class_id) откатываются корректно, без дрейфа БД.
async function schedApplyLessonsState(target) {
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api || typeof api.set_class_lessons !== 'function') return false;
  const loads = __schedState?.loads || [];
  const loadClass = new Map();
  for (const l of loads) loadClass.set(Number(l.id), Number(l.class_id));
  const classIdOf = ls => {
    if (!ls) return null;
    if (ls.load_id != null) { const c = loadClass.get(Number(ls.load_id)); if (c != null && c !== 0) return c; }
    if (ls.lesson_class_id != null && Number(ls.lesson_class_id) !== 0) return Number(ls.lesson_class_id);
    return null;
  };
  const byClass = new Map();
  const touched = new Set();
  const touchCid = cid => { if (cid != null && cid !== 0) touched.add(cid); };
  for (const ls of target || []) { const cid = classIdOf(ls); if (cid != null && cid !== 0) { if (!byClass.has(cid)) byClass.set(cid, []); byClass.get(cid).push(ls); touched.add(cid); } }
  for (const ls of __schedState?.lessons || []) { const cid = classIdOf(ls); touchCid(cid); }
  for (const cid of touched) {
    const list = byClass.has(cid) ? byClass.get(cid) : [];
    const res = await api.set_class_lessons(cid, list);
    if (!res || res.ok === false) return false;
  }
  return true;
}

function popSchedUndoTarget() {
  return __schedUndoStack.length ? __schedUndoStack[__schedUndoStack.length - 1] : null;
}

// У4: единое закрытие «меню ячейки» (поповер постановки пустой ячейки, произвольная
// форма «Другой урок...» и поповер занятой ячейки). Открытие любого меню или уход
// с сетки/вида вызывает это, чтобы не плодить копии меню одно поверх другого.
function closeSchedCellMenu() {
  __schedPlacementTarget = null;
  __schedArbitraryTarget = null;
  __schedOccupiedMenu = null;
  removePlacementPopover();
  const occ = document.getElementById('schedOccupiedPopover');
  if (occ) occ.remove();
}
if (typeof window !== 'undefined') window.closeSchedCellMenu = closeSchedCellMenu;

function clearSchedTransient() {
  closeSchedCellMenu();
  __schedMoveSource = null;
  __schedFreeSlots = [];
  const issues = document.getElementById('schedIssuesPanel');
  if (issues) issues.remove();
  __schedIssuesOpen = false;
}

function removeOccupiedPopoverEl() {
  const el = document.getElementById('schedOccupiedPopover');
  if (el) el.remove();
}

function getTodayDayIndex() {
  const cfg = readSchoolSettings();
  const names = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
  const todayName = names[new Date().getDay()];
  const idx = cfg.days.indexOf(todayName);
  return idx >= 0 ? idx + 1 : null;
}

function schedResolvePlacementClass(classId) {
  const classes = __schedState?.classes || [];
  const cls = classes.find(c => Number(c.id) === Number(classId));
  if (!cls) return null;
  const cfg = readSchoolSettings();
  const cid = Number(cls.id);
  const classLoads = (__schedState?.loads || []).filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = (__schedState?.lessons || []).filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const basket = buildClassBasketItems(classLoads, classLessons);
  return { cls, cfg, cid, classLoads, loadIds, classLessons, basket };
}

function schedFreeSlotsFor(cls, cfg, item, asPair, excludeLessonEntries) {
  const out = [];
  if (!cls || !cfg || !item) return out;
  const allowed = Array.from(getClassShiftSlotSet(cls, cfg)).sort((a, b) => a - b);
  const excludeKeys = new Set((excludeLessonEntries || []).map(e => `${Number(e.day)}:${Number(e.slot)}`));
  const placedKeys = new Set(
    (__schedState?.lessons || [])
      .filter(ls => {
        const lid = Number(ls.load_id);
        return item.isSplit
          ? (item.subLoads || []).some(s => Number(s.id) === lid)
          : Number(item.rootLoad.id) === lid;
      })
      .map(ls => `${Number(ls.day)}:${Number(ls.slot)}`)
  );
  for (const dayNum of cfg.days.map((_, i) => i + 1)) {
    for (const slot of allowed) {
      const key = `${dayNum}:${slot}`;
      if (placedKeys.has(key) && !excludeKeys.has(key)) continue;
      let secondSlot = null;
      if (asPair) {
        const idx = allowed.indexOf(slot);
        if (idx === -1 || idx === allowed.length - 1) continue;
        secondSlot = allowed[idx + 1];
        if (Number(secondSlot) !== Number(slot) + 1) continue;
        const secondKey = `${dayNum}:${secondSlot}`;
        if (placedKeys.has(secondKey) && !excludeKeys.has(secondKey)) continue;
      }
      // «Бог битвы»: не блокируем, но свободные варианты не должны включать слоты с конфликтом
      if (schedPlacementConflictTexts(item, cls, dayNum, slot).length) continue;
      if (schedTeacherOffTexts(item, cls, dayNum, slot).length) continue;
      if (secondSlot != null && schedPlacementConflictTexts(item, cls, dayNum, secondSlot).length) continue;
      if (secondSlot != null && schedTeacherOffTexts(item, cls, dayNum, secondSlot).length) continue;
      if (schedSlotUnavailNow(Number(cls.id), dayNum, slot)) continue; // К6: помеченный «недоступный» слот не предлагаем
      if (secondSlot != null && schedSlotUnavailNow(Number(cls.id), dayNum, secondSlot)) continue; // К6
      out.push({ classId: Number(cls.id), day: dayNum, slot, color: '#16a34a' });
    }
  }
  return out;
}

// Причины конфликта при постановке нагрузки в слот: занятость учителя/кабинета
// другими уроками школы в этом же (day, slot). Возвращает массив строк — одна
// строка на группу однотипных причин (педагоги / кабинеты), без повторов и без рода.
// Занятость кабинета, уже покрытая занятостью педагога с тем же кабинетом, не дублируется.
function schedPlacementConflictTexts(item, cls, day, slot) {
  const out = [];
  const dayNum = Number(day);
  const slotNum = Number(slot);
  if (!item || !cls || isNaN(dayNum) || isNaN(slotNum)) return out;

  const placements = [];
  if (!item.isSplit && !item.isPair) {
    placements.push({ tid: item.teacherId != null ? Number(item.teacherId) : null, rid: item.autoRoomId != null ? Number(item.autoRoomId) : null, tname: item.teacherName || '', rname: item.roomLabel || '' });
  } else if (item.isPair) {
    for (const p of item.pairPartners || []) {
      placements.push({ lid: p.rootLoad && p.rootLoad.id != null ? Number(p.rootLoad.id) : null, tid: p.rootLoad.teacher_id != null ? Number(p.rootLoad.teacher_id) : null, rid: p.autoRoomId != null ? Number(p.autoRoomId) : null, tname: p.rootLoad.teacher_name || '', rname: '' });
    }
  } else {
    for (const h of item.halvesMeta || []) {
      placements.push({ lid: h.loadId != null ? Number(h.loadId) : null, tid: h.teacherId != null ? Number(h.teacherId) : null, rid: h.roomId != null ? Number(h.roomId) : null, tname: h.teacherName || '', rname: h.roomName || '' });
    }
  }
  placements.forEach(p => { if (p.lid == null) p.lid = item.rootLoad && item.rootLoad.id != null ? Number(item.rootLoad.id) : null; });
  if (!placements.length) return out;

  const allBySlot = new Map();
  for (const ls of (__schedState?.lessons || [])) {
    const k = `${Number(ls.day)}:${Number(ls.slot)}`;
    if (!allBySlot.has(k)) allBySlot.set(k, []);
    allBySlot.get(k).push(ls);
  }
  const sameSlot = allBySlot.get(`${dayNum}:${slotNum}`) || [];
  const loadByIdAll = new Map((__schedState?.loads || []).map(l => [Number(l.id), l]));
  const classByIdAll = new Map((__schedState?.classes || []).map(c => [Number(c.id), c]));
  // О3: оперативные правила для меню постановки — причины словами (бог битвы: не блокируем, объясняем).
  const opRules = schedOpRules(__schedState);
  const effTeacherOf = (lid) => schedEffectiveTeacher(loadByIdAll, opRules, lid, dayNum);
  const excludeCid = Number(cls.id);

  const byCls = new Map();
  for (const other of sameSlot) {
    const oLd = loadByIdAll.get(Number(other.load_id));
    if (!oLd) continue;
    if (excludeCid != null && Number(oLd.class_id) === excludeCid) continue;
    const oCls = classByIdAll.get(Number(oLd.class_id));
    const oClsLabel = oCls ? oCls.label : 'другом классе';
    if (!byCls.has(oClsLabel)) byCls.set(oClsLabel, { teachers: new Map(), rooms: new Map() });
    const bucket = byCls.get(oClsLabel);
    const bareRoom = (n) => String(n || '').replace(/^Кабинет\s+/i, '').replace(/\s+/g, ' ').trim();
    // О3: у «чужого» урока тоже учитываем замену — сравниваем эффективных педагогов.
    const oEff = effTeacherOf(Number(other.load_id));
    const oEffTid = oEff.id != null ? Number(oEff.id) : null;
    for (const p of placements) {
      const pEff = effTeacherOf(p.lid);
      const pSurname = String(pEff.name || p.tname || 'Учитель').trim().split(/\s+/)[0];
      const roomShow = (() => { const b = bareRoom(p.rname); return b && !b.toLowerCase().includes('кабинет') ? b : ''; })();
      if (pEff.id != null && oEffTid != null && Number(oEffTid) === Number(pEff.id)) {
        const key = `${pSurname}|${roomShow}`;
        if (!bucket.teachers.has(key)) bucket.teachers.set(key, { surname: pSurname, room: roomShow });
      }
      if (p.rid != null && other.room_id != null && Number(other.room_id) === p.rid) {
        const bn = bareRoom(other.room_name || p.rname || p.rid);
        const rk = bn.toLowerCase();
        if (rk && !bucket.rooms.has(rk)) bucket.rooms.set(rk, bn);
      }
    }
  }

  for (const [oClsLabel, bucket] of byCls) {
    const coveredRooms = new Set();
    for (const t of bucket.teachers.values()) if (t.room) coveredRooms.add(t.room.toLowerCase());
    const teacherPhrases = [...bucket.teachers.values()].map(t => t.room ? `${t.surname} (${t.room})` : t.surname);
    const roomPhrases = [...bucket.rooms.values()].filter(r => !coveredRooms.has(String(r).toLowerCase())).map(r => `Кабинет ${r}`);

    const renderGroup = (phrases) => {
      if (!phrases.length) return null;
      if (phrases.length >= 2) return `${phrases.join(' и ')} заняты у ${oClsLabel}`;
      return `${phrases[0]}: занято у ${oClsLabel}`;
    };
    const tLine = renderGroup(teacherPhrases);
    if (tLine) out.push(tLine);
    const rLine = renderGroup(roomPhrases);
    if (rLine) out.push(rLine);
  }

  // О3: оперативные правила для самой постановки в целевой слот — причины словами (бог битвы: не блокируем).
  const clsOp = opRules.class.get(Number(cls.id));
  const clsOpD = clsOp ? clsOp.get(dayNum) : null;
  if (clsOpD && (clsOpD.wholeDay.has(dayNum) || clsOpD.slots.has(slotNum))) {
    out.push('оперативное правило: класс недоступен в этот слот');
  }
  const schOpD = opRules.school.get(dayNum);
  if (schOpD && (schOpD.wholeDay.has(dayNum) || schOpD.slots.has(slotNum))) {
    out.push('оперативное правило: день/слот закрыт для всех');
  }
  for (const p of placements) {
    const pEff = effTeacherOf(p.lid);
    if (p.rid != null) {
      const oRoom = opRules.room.get(p.rid);
      const oRoomD = oRoom ? oRoom.get(dayNum) : null;
      if (oRoomD && (oRoomD.wholeDay.has(dayNum) || oRoomD.slots.has(slotNum))) {
        out.push(`оперативное правило: кабинет ${p.rname || p.rid} недоступен в этот слот`);
      }
    }
    if (pEff.id != null) {
      const oTeach = opRules.teacher.get(pEff.id);
      const oTeachD = oTeach ? oTeach.get(dayNum) : null;
      if (oTeachD && (oTeachD.wholeDay.has(dayNum) || oTeachD.slots.has(slotNum))) {
        const tsn = String(pEff.name || p.tname || 'Педагог').trim().split(/\s+/)[0];
        out.push(`оперативное правило: педагог ${tsn} недоступен в этот слот`);
      }
    }
  }

  return out;
}

// Недоступность педагога (teacher_off): teacherId -> Map(day -> {slots, wholeDay}).
// wholeDay — день «весь день»: недоступны все физические слоты 1..max1 или все слоты 2-й смены.
function schedTeacherOffMap(state) {
  const cfg = (typeof readSchoolSettings === 'function') ? readSchoolSettings() : {};
  const max1 = cfg.max1 || 8;
  const hasS2 = !!cfg.hasShift2;
  const s2 = cfg.shift2Start;
  const max2 = cfg.max2 || 0;
  const out = new Map();
  for (const t of (state && state.teacher_off) || []) {
    const tid = Number(t.teacher_id);
    const day = Number(t.day);
    const slot = Number(t.lesson_no);
    if (isNaN(tid) || isNaN(day) || isNaN(slot)) continue;
    if (!out.has(tid)) out.set(tid, new Map());
    let d = out.get(tid).get(day);
    if (!d) { d = { slots: new Set(), wholeDay: new Set() }; out.get(tid).set(day, d); }
    d.slots.add(slot);
  }
  for (const [tid, dmap] of out) {
    for (const [day, d] of dmap) {
      let all1 = true;
      for (let n = 1; n <= max1; n++) if (!d.slots.has(n)) { all1 = false; break; }
      if (all1) d.wholeDay.add(day);
      if (hasS2 && s2 != null && max2 > 0) {
        let all2 = true;
        for (let n = 0; n < max2; n++) if (!d.slots.has(s2 + n)) { all2 = false; break; }
        if (all2) d.wholeDay.add(day);
      }
    }
  }
  return out;
}

// О3: имя педагога по id из state.teachers.
function schedTeacherNameById(state, tid) {
  if (tid == null) return '';
  const t = (state && Array.isArray(state.teachers)) ? state.teachers.find(x => Number(x.id) === Number(tid)) : null;
  return t ? String(t.name || '').trim() : '';
}

// О3: оперативные правила — нормализованные карты для сетки (замены + недоступности + закрытые дни).
// wholeDay вычисляется по настройкам смен (как в schedTeacherOffMap): весь день 1-й смены / все слоты 2-й.
function schedOpRules(state) {
  const cfg = (typeof readSchoolSettings === 'function') ? readSchoolSettings() : {};
  const max1 = cfg.max1 || 8;
  const hasS2 = !!cfg.hasShift2;
  const s2 = cfg.shift2Start;
  const max2 = cfg.max2 || 0;
  const op = (state && state.operational_rules) || {};
  const subsByLoad = new Map();
  for (const s of op.substitutions || []) {
    const lid = Number(s.load_id);
    if (!subsByLoad.has(lid)) subsByLoad.set(lid, []);
    subsByLoad.get(lid).push({
      days: new Set((s.days || []).map(d => Number(d))),
      subId: Number(s.substitute_teacher_id),
      subName: schedTeacherNameById(state, Number(s.substitute_teacher_id)),
    });
  }
  const buildMap = (list) => {
    const m = new Map();
    for (const r of list || []) {
      const eid = Number(r.entity_id);
      if (!m.has(eid)) m.set(eid, new Map());
      let d = m.get(eid).get(Number(r.day));
      if (!d) { d = { slots: new Set(), wholeDay: new Set() }; m.get(eid).set(Number(r.day), d); }
      const slots = r.slots || [];
      if (!slots.length) {
        d.wholeDay.add(Number(r.day)); // пусто = весь день
      } else {
        for (const s of slots) d.slots.add(Number(s));
      }
    }
    for (const [, dmap] of m) {
      for (const [day, d] of dmap) {
        if (d.slots.size) {
          let all1 = true;
          for (let n = 1; n <= max1; n++) if (!d.slots.has(n)) { all1 = false; break; }
          if (all1) d.wholeDay.add(day);
          if (hasS2 && s2 != null && max2 > 0) {
            let all2 = true;
            for (let n = 0; n < max2; n++) if (!d.slots.has(s2 + n)) { all2 = false; break; }
            if (all2) d.wholeDay.add(day);
          }
        }
      }
    }
    return m;
  };
  const schoolMap = (() => {
    const m = new Map();
    for (const r of op.school || []) {
      let d = m.get(Number(r.day));
      if (!d) { d = { slots: new Set(), wholeDay: new Set() }; m.set(Number(r.day), d); }
      const slots = r.slots || [];
      if (!slots.length) {
        d.wholeDay.add(Number(r.day)); // пусто = весь день
      } else {
        for (const s of slots) d.slots.add(Number(s));
      }
    }
    for (const [day, d] of m) {
      if (d.slots.size) {
        let all1 = true;
        for (let n = 1; n <= max1; n++) if (!d.slots.has(n)) { all1 = false; break; }
        if (all1) d.wholeDay.add(day);
        if (hasS2 && s2 != null && max2 > 0) {
          let all2 = true;
          for (let n = 0; n < max2; n++) if (!d.slots.has(s2 + n)) { all2 = false; break; }
          if (all2) d.wholeDay.add(day);
        }
      }
    }
    return m;
  })();
  return { subsByLoad, room: buildMap(op.room || []), teacher: buildMap(op.teacher || []), class: buildMap(op.class || []), school: schoolMap };
}

// О3: эффективный педагог урока нагрузки в день (заместитель, если замена действует в этот день).
function schedEffectiveTeacher(loadByIdAll, opRules, loadId, day) {
  const ld = loadByIdAll && loadByIdAll.get ? loadByIdAll.get(Number(loadId)) : null;
  const baseId = ld && ld.teacher_id != null ? Number(ld.teacher_id) : null;
  const baseName = ld && ld.teacher_name ? String(ld.teacher_name).trim() : (baseId != null ? schedTeacherNameById(__schedState, baseId) : '');
  const subs = opRules && opRules.subsByLoad ? opRules.subsByLoad.get(Number(loadId)) : null;
  if (subs) {
    const d = Number(day);
    for (const s of subs) {
      if (s.days.has(d)) return { id: s.subId, name: s.subName };
    }
  }
  return { id: baseId, name: baseName };
}

// Причины недоступности педагога для пункта меню постановки (СЕРЫЕ, постановку НЕ блокируют):
// нейтрально, без рода; однотипные (несколько педагогов) — одной строкой через «и».
function schedTeacherOffTexts(item, cls, day, slot) {
  const out = [];
  const dayNum = Number(day), slotNum = Number(slot);
  if (!item || !cls || isNaN(dayNum) || isNaN(slotNum)) return out;
  const offMap = schedTeacherOffMap(__schedState);
  const cfg = (typeof readSchoolSettings === 'function') ? readSchoolSettings() : {};
  const placements = !item.isSplit
    ? [{ tid: item.teacherId != null ? Number(item.teacherId) : null, tname: item.teacherName || '' }]
    : (item.halvesMeta || []).map(h => ({ tid: h.teacherId != null ? Number(h.teacherId) : null, tname: h.teacherName || '' }));
  const byCond = new Map();
  for (const p of placements) {
    const tid = p.tid;
    if (tid == null) continue;
    const dmap = offMap.get(tid);
    const d = dmap ? dmap.get(dayNum) : null;
    if (!d) continue;
    const surname = String(p.tname || 'Учитель').trim().split(/\s+/)[0];
    let cond;
    if (d.wholeDay.has(dayNum)) {
      cond = 'весь день (' + (cfg.days[dayNum - 1] || 'День ' + dayNum) + ')';
    } else if (d.slots.has(slotNum)) {
      cond = 'в этот слот';
    } else {
      continue;
    }
    if (!byCond.has(cond)) byCond.set(cond, new Set());
    byCond.get(cond).add(surname);
  }
  for (const [cond, surnames] of byCond) {
    const names = [...surnames];
    out.push(`${names.join(' и ')}: недоступность ${cond}`);
  }
  return out;
}

const COHORT_GROUPS = {
  '1-4': new Set([1, 2, 3, 4]),
  '5-6': new Set([5, 6]),
  '7-8': new Set([7, 8]),
  '9-11': new Set([9, 10, 11]),
};

function removePlacementPopover() {
  const pop = document.getElementById('schedPlacementPopover');
  if (pop) pop.remove();
}

function showSchedToast(message, durationMs = 3000) {
  if (!message) return;
  // У9: полный текст отчёта не теряется — дублируется в консоль/лог (на backend решатель уже печатает его полностью).
  try { console.log('[sched-toast] ' + String(message).replace(/<br\s*\/?>/gi, '\n')); } catch (e) {}
  let el = document.getElementById('schedToastBox');
  let msgEl = document.getElementById('schedToastMsg');
  if (!el) {
    el = document.createElement('div');
    el.id = 'schedToastBox';
    el.className = 'ov-toast';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'schedToastClose';
    closeBtn.className = 'ov-toast-close';
    closeBtn.setAttribute('aria-label', 'Скрыть баннер итогов');
    closeBtn.title = 'Скрыть баннер итогов';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => schedToastHide();
    el.appendChild(closeBtn);
    msgEl = document.createElement('span');
    msgEl.id = 'schedToastMsg';
    el.appendChild(msgEl);
    document.body.appendChild(el);
  }
  if (!msgEl) msgEl = document.getElementById('schedToastMsg');
  if (String(message).includes('\n')) msgEl.innerHTML = String(message).replace(/\n/g, '<br>');
  else msgEl.textContent = String(message);
  el.classList.add('is-visible');

  if (__schedToastTimer) { clearTimeout(__schedToastTimer); __schedToastTimer = null; }
  __schedToastTimer = setTimeout(() => schedToastHide(), Math.max(800, Number(durationMs) || 3000));

  // У9: автоскрытие по действиям пользователя (правка сетки, переключение вкладки/вида и т.п.).
  // Повторный показ — счётчик сбрасывается, слушатели пересоздаются.
  __schedToastActionsLeft = SCHED_TOAST_AUTO_ACTIONS;
  if (__schedToastActionUnlisten) { try { __schedToastActionUnlisten(); } catch (e) {} __schedToastActionUnlisten = null; }
  const countAction = () => {
    if (__schedToastActionsLeft > 0) __schedToastActionsLeft -= 1;
    if (__schedToastActionsLeft <= 0) schedToastHide();
  };
  const onClick = (e) => { if (e && e.target && e.target.id === 'schedToastClose') return; countAction(); };
  const onKey = () => countAction();
  document.addEventListener('click', onClick, { capture: true });
  document.addEventListener('keydown', onKey, { capture: true });
  __schedToastActionUnlisten = () => {
    document.removeEventListener('click', onClick, { capture: true });
    document.removeEventListener('keydown', onKey, { capture: true });
  };
}

function readSchoolSettings() {
  const info = __schedState?.school_info || window.__gridMeta || {};
  const rawDays = info.study_days || info.school_days;
  const days = Array.isArray(rawDays) && rawDays.length
    ? rawDays
    : ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница'];

  const max1 = parseInt(info.max_lessons_1 ?? info.lessons_per_day, 10) || 8;
  const max2 = parseInt(info.max_lessons_2, 10) || 0;
  const rawStart = info.shift2_start;
  const parsedStart = (rawStart == null || String(rawStart).trim() === '')
    ? null
    : parseInt(rawStart, 10);

  const hasShift2 = max2 > 0 && parsedStart != null && !isNaN(parsedStart);
  // Ф4: стык (shift2_start) ДЕКАПЛИРОВАН от max_lessons_2 — школа может не вести max2,
  // но если стык задан, вид «2-я смена» обязан строить строки по физическим слотам >= стыка.
  const shift2Start = (parsedStart != null && !isNaN(parsedStart)) ? Math.max(1, parsedStart) : null;
  const shift2End = hasShift2 ? (shift2Start + max2 - 1) : null;
  const maxRow = hasShift2 ? Math.max(max1, shift2End) : max1;

  return { days, max1, max2, hasShift2, shift2Start, shift2End, maxRow };
}

function getClassShiftSlotSet(cls, cfg) {
  const allowed = new Set();
  if (Number(cls.shift) === 2 && cfg.hasShift2) {
    for (let i = 0; i < cfg.max2; i++) {
      allowed.add(cfg.shift2Start + i);
    }
  } else {
    for (let i = 1; i <= cfg.max1; i++) {
      allowed.add(i);
    }
  }
  return allowed;
}

function getClassShiftRows(cls, cfg) {
  if (Number(cls.shift) === 2 && cfg.hasShift2) {
    return Array.from({ length: cfg.max2 }, (_, i) => ({
      physSlot: cfg.shift2Start + i,
      lessonNo: i + 1,
    }));
  }
  return Array.from({ length: cfg.max1 }, (_, i) => ({
    physSlot: i + 1,
    lessonNo: i + 1,
  }));
}

function getFilteredClasses(classes) {
  if (__schedCohort === 'all') return classes;
  const allowedParallels = COHORT_GROUPS[__schedCohort];
  if (!allowedParallels) return classes;
  return classes.filter(c => allowedParallels.has(Number(c.parallel ?? c.grade)));
}

function schedOpenIssuesPanel() {
  __schedIssuesOpen = true;
  renderScheduleView();
}

function schedCloseIssuesPanel() {
  __schedIssuesOpen = false;
  const el = document.getElementById('schedIssuesPanel');
  if (el) el.remove();
  renderScheduleView();
}

function renderSchedIssuesPanelHtml(classes, cfg) {
  const rows = [];
  const classById = new Map((classes || []).map(c => [Number(c.id), c]));
  const issuesMap = __schedCellIssues instanceof Map ? __schedCellIssues : new Map();
  const queue = Array.from(issuesMap.entries()).sort((a, b) => a[0].localeCompare(b[0], 'ru'));
  for (const [key, bucket] of queue) {
    const parts = key.split(':');
    const cid = Number(parts[0]);
    const day = Number(parts[1]);
    const slot = Number(parts[2]);
    const cls = classById.get(cid);
    if (!cls) continue;
    const dayLabel = cfg.days[day - 1] || `День ${day}`;
    for (const msg of bucket.conflicts) rows.push({ cls, dayLabel, slot, kind: 'Конфликт', text: msg, clsKind: 'conflict' });
    for (const msg of bucket.clarifies) rows.push({ cls, dayLabel, slot, kind: 'Уточнить', text: msg, clsKind: 'clarify' });
  }
  // КЛ1: проверка «лимит дня» класса — если в день у класса больше уроков, чем его
  // максимум по смене (max_lessons_1/2 карточки или школьный max1/max2). Считаем по физическим
  // слотам смены (1-я — слоты < shift2_start, 2-я — >= shift2_start). Не бросаем (try/catch).
  try {
    const _lessons = (__schedState && __schedState.lessons) || [];
    const _s2start = (cfg.shift2_start != null ? Number(cfg.shift2_start) : (cfg.shift2Start != null ? Number(cfg.shift2Start) : null));
    const _n1 = Number(cfg.max_lessons_1 ?? cfg.max1) || 8;
    const _n2 = Number(cfg.max_lessons_2 ?? cfg.max2) || 0;
    const _dayCount1 = new Map(); // cid:day -> кол-во уроков в слотах 1-й смены
    const _dayCount2 = new Map();
    const _clsById = classById;
    for (const _ls of _lessons) {
      const _cid = Number(_ls.class_id || _ls.classId || 0);
      if (!_cid || !_clsById.has(_cid)) continue;
      const _d = Number(_ls.day || 0);
      const _s = Number(_ls.slot || _ls.lesson_no || _ls.lesson || 0);
      if (!_d || !_s) continue;
      const _isShift2 = _s2start != null && _s >= _s2start;
      const _m = _isShift2 ? _dayCount2 : _dayCount1;
      const _key = `${_cid}:${_d}`;
      _m.set(_key, (_m.get(_key) || 0) + 1);
    }
    for (const [_key, _cnt] of _dayCount1) {
      const [_cid, _d] = _key.split(':').map(Number);
      const _cls = _clsById.get(_cid);
      const _cap = (Number(_cls.max_lessons_1) || 0) || _n1;
      if (_cap && _cnt > _cap) {
        const _dayLabel = cfg.days[_d - 1] || `День ${_d}`;
        rows.push({ cls: _cls, dayLabel: _dayLabel, slot: 0, kind: 'Конфликт', text: `у ${_cls.label || cid2lbl(_cid)} лимит дня ${_cap} (в ${_dayLabel} ${_cnt} уроков в 1-ю смену)`, clsKind: 'conflict' });
      }
    }
    for (const [_key, _cnt] of _dayCount2) {
      const [_cid, _d] = _key.split(':').map(Number);
      const _cls = _clsById.get(_cid);
      const _cap = (Number(_cls.max_lessons_2) || 0) || _n2;
      if (_cap && _cnt > _cap) {
        const _dayLabel = cfg.days[_d - 1] || `День ${_d}`;
        rows.push({ cls: _cls, dayLabel: _dayLabel, slot: 0, kind: 'Конфликт', text: `у ${_cls.label || cid2lbl(_cid)} лимит дня ${_cap} (в ${_dayLabel} ${_cnt} уроков во 2-ю смену)`, clsKind: 'conflict' });
      }
    }
  } catch (e) { /* проверка КЛ1 не должна ломать панель */ }

  rows.sort((a, b) => `${a.cls.label}`.localeCompare(`${b.cls.label}`, 'ru') || a.dayLabel.localeCompare(b.dayLabel, 'ru') || a.slot - b.slot);

  const listHtml = rows.length
    ? rows.map(r => `
        <li data-jump-class-id="${Number(r.cls.id)}" data-jump-day="${cfg.days.indexOf(r.dayLabel) + 1}" data-jump-slot="${r.slot}" data-ri-cid="${Number(r.cls.id)}" data-ri-day="${Number(r.day)}" data-ri-slot="${Number(r.slot)}">
          <span class="ii-kind-${r.clsKind}">${esc(r.kind)}</span>
          <span>${esc(r.dayLabel)}, ${r.slot} — <strong>${esc(r.cls.label)}</strong>: ${esc(r.text)}</span>
          <button type="button" class="btn btn-mini sched-issue-repl" title="Подобрать замену из подсказки (кандидатов находит программа, один клик — назначено). Меню ячейки не трогается.">Замена…</button>
          <span class="sched-issue-cands" data-ri-key="${Number(r.cls.id)}:${Number(r.day)}:${Number(r.slot)}"></span>
        </li>
      `).join('')
    : `<p class="sched-issues-empty">Проблем нет — всё чисто.</p>`;

  return `
    <div class="sched-issues-panel" id="schedIssuesPanel">
      <div class="sched-issues-card">
        <div class="modal-top">
          <strong>Проверки сетки (${rows.length})</strong>
          <button type="button" class="modal-close" id="schedIssuesCloseBtn" title="Закрыть">✕</button>
        </div>
        <ul class="sched-issues-list">${listHtml}</ul>
        <div class="sched-issues-close"><button type="button" class="btn" id="schedIssuesCloseBtn2">Закрыть</button></div>
      </div>
    </div>
  `;
}

function cfgDayLabel(day) {
  const cfg = readSchoolSettings();
  return cfg.days[Number(day) - 1] || `День ${day}`;
}

function renderOccupiedPopover(cellEl) {
  console.log('[sched-occ] renderOccupiedPopover called cell=' + (cellEl ? (cellEl.tagName + ' cls=' + (cellEl.dataset ? cellEl.dataset.classId : '?') + ' day=' + (cellEl.dataset ? cellEl.dataset.day : '?') + ' slot=' + (cellEl.dataset ? cellEl.dataset.slot : '?')) : 'null'));
  try {
    // У4: открытие меню занятой ячейки закрывает любой предыдущий поповер
    // (постановки пустой ячейки / произвольной формы), чтобы не было двух меню.
    closeSchedCellMenu();
  const __occScrollSnaps = schedCaptureScroll();
  if (!cellEl) throw new Error('нет ячейки (renderOccupiedPopover)');
  const cid = parseInt(cellEl.dataset.classId, 10);
  const day = parseInt(cellEl.dataset.day, 10);
  const slot = parseInt(cellEl.dataset.slot, 10);
  if (isNaN(cid) || isNaN(day) || isNaN(slot)) return;
  const cls = (__schedState?.classes || []).find(c => Number(c.id) === cid);
  if (!cls) return;
  const classLoads = (__schedState?.loads || []).filter(l => Number(l.class_id) === cid);
  const loadById = new Map(classLoads.map(l => [Number(l.id), l]));
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const entries = (__schedState?.lessons || [])
    .filter(ls => schedLessonBelongsToClass(ls, cid, loadIds) && Number(ls.day) === day && Number(ls.slot) === slot);

  const parentById = new Map(classLoads.map(l => [Number(l.id), l.parent_load_id != null ? Number(l.parent_load_id) : null]));
  const groupLoadIds = new Set(entries.map(e => Number(e.load_id)));
  for (const lid of Array.from(groupLoadIds)) {
    const pid = parentById.get(lid);
    if (pid != null) groupLoadIds.add(pid);
    for (const l of classLoads) {
      const lp = l.parent_load_id != null ? Number(l.parent_load_id) : null;
      if (lp === lid || (pid != null && lp === pid)) groupLoadIds.add(Number(l.id));
    }
  }

  // У1: «Об уроке» — карточка записи занятой ячейки (предмет, педагог, кабинет, часы, принадлежность).
  const allClassLessons = (__schedState?.lessons || [])
    .filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const placedByLoad = new Map();
  for (const ls of allClassLessons) {
    if (ls.load_id == null) continue;
    const k = Number(ls.load_id);
    placedByLoad.set(k, (placedByLoad.get(k) || 0) + 1);
  }
  const teacherRoomsMap = __schedState?.teacher_rooms || {};
  const schedAboutRenderedDivisions = new Set();
  function schedAboutTeacher(entry, ld) {
    const base = (ld && ld.teacher_name) || '';
    const lt = (entry.lesson_teacher || '').trim();
    if (lt && lt !== base) return { name: lt, sub: true };
    return { name: base || 'не назначен', sub: false };
  }
  function schedAboutRoom(entry, ld) {
    const rn = entry.room_name || '';
    if (!rn) return { name: 'не выбран', kind: 'none' };
    const tid = ld && ld.teacher_id != null ? Number(ld.teacher_id) : null;
    const locked = tid != null ? ((teacherRoomsMap[String(tid)] || []).map(Number)) : [];
    const isManual = locked.includes(Number(entry.room_id));
    return { name: rn, kind: isManual ? 'manual' : 'auto' };
  }
  function schedAboutHours(entry, ld) {
    if (!ld) return null;
    let plan = Number(ld.hours) || 0;
    let placed = placedByLoad.get(Number(ld.id)) || 0;
    if (ld.parent_load_id != null) {
      const sibs = classLoads.filter(l => Number(l.parent_load_id) === Number(ld.parent_load_id));
      plan = sibs.reduce((s, l) => s + (Number(l.hours) || 0), 0);
      placed = sibs.reduce((s, l) => s + (placedByLoad.get(Number(l.id)) || 0), 0);
    }
    return { plan, placed, basket: Math.max(0, plan - placed) };
  }
  function schedAboutBelonging(entry, ld) {
    if (ld && ld.parent_load_id != null) {
      const parent = Number(ld.parent_load_id);
      const halves = entries.filter(e => { const l = loadById.get(e.load_id); return l && Number(l.parent_load_id) === parent; });
      const parts = halves.map(e => {
        const l = loadById.get(e.load_id);
        const subj = l ? (l.short_name || l.subject_name || (e.lesson_title) || 'урок') : (e.lesson_title || 'урок');
        return `${subj} · ${e.room_name || 'кабинет не выбран'}`;
      });
      return { kind: 'division', text: `Половина деления ${esc(ld.comp_key || '')} · половины: ${parts.join(' + ')}` };
    }
    if (ld && Number(ld.pair_mode) === 2 && entries.length > 1) {
      const others = entries.filter(e => e !== entry);
      if (others.length) {
        const o = others[0]; const ol = loadById.get(o.load_id);
        const subj = ol ? (ol.short_name || ol.subject_name || o.lesson_title || 'урок') : (o.lesson_title || 'урок');
        return { kind: 'pair', text: `Пара · напарник: ${subj} (${o.room_name || 'кабинет не выбран'})` };
      }
      return { kind: 'pair', text: 'Пара · напарник: в другой ячейке' };
    }
    return { kind: 'normal', text: 'Обычный урок' };
  }
  function schedAboutBlock(label, t, r, h, b) {
    const hoursLine = h ? `<div>Часы: план ${h.plan} · поставлено ${h.placed} · в корзине ${h.basket}</div>` : '';
    return `<div class="ov-pm-about" style="margin-bottom:6px;padding:6px 8px;background:rgba(15,23,42,.04);border:1px solid rgba(15,23,42,.12);border-radius:6px;font-size:12px;line-height:1.55;">
      <div style="font-weight:700;margin-bottom:3px;color:#0f172a;">Об уроке</div>
      <div>Предмет: ${esc(label)}</div>
      <div>Педагог: ${esc(t.name)}${t.sub ? ' <span style="color:#b45309;font-weight:600;">(замена)</span>' : ''}</div>
      <div>Кабинет: ${r.kind === 'none' ? 'не выбран' : esc(r.name) + (r.kind === 'manual' ? ' <span style="color:#475569;">(ручной)</span>' : ' <span style="color:#475569;">(авто)</span>')}</div>
      ${hoursLine}
      <div>Принадлежность: ${esc(b.text)}</div>
    </div>`;
  }

  const rooms = __schedState?.rooms || [];
  const whoByRoom = new Map();
  for (const ls of (__schedState?.lessons || [])) {
    if (Number(ls.day) !== day || Number(ls.slot) !== slot || ls.room_id == null) continue;
    const ld = loadById.get(Number(ls.load_id)) || {};
    const owner = ld.teacher_name || ld.subject_name || 'занят';
    if (!whoByRoom.has(Number(ls.room_id))) whoByRoom.set(Number(ls.room_id), owner);
  }

  const noneRoomBtn = `<button type="button" class="ov-pm-subj-btn" data-occ-room-clear="1" data-occ-day="${day}" data-occ-slot="${slot}" title="Убрать кабинет у этого урока (пусто)">Не назначен</button>`;
  const roomButtonsHtml = rooms.map(r => {
    const rid = Number(r.id);
    const occupier = whoByRoom.get(rid);
    const occupiedHere = occupier != null;
    return `<button type="button" class="ov-pm-subj-btn ${occupiedHere ? 'ov-room-disabled' : ''}"
      data-occ-room="${rid}" data-occ-day="${day}" data-occ-slot="${slot}"
      ${occupiedHere ? `title="Кабинет ${esc(r.name)} занят (${esc(String(occupier))})"` : `title="Кабинет ${esc(r.name)}"`}
      ${occupiedHere ? 'disabled' : ''}>${esc(r.name)}${occupiedHere ? '*' : ''}</button>`;
  }).join('');
  const visibleRooms = noneRoomBtn + roomButtonsHtml;

  const rowsHtml = entries.length
    ? entries.map(e => {
        const ld = loadById.get(Number(e.load_id)) || {};
        const isHalf = ld.parent_load_id != null;
        const label = (e.lesson_title && e.load_id == null) ? e.lesson_title : (ld.short_name || ld.subject_name || 'Урок');
        const roomAssigned = Boolean(e.room_name);
        // У1: карточка «Об уроке» для записи занятой ячейки.
        const aboutT = schedAboutTeacher(e, ld);
        const aboutR = schedAboutRoom(e, ld);
        const aboutH = schedAboutHours(e, ld);
        const aboutB = schedAboutBelonging(e, ld);
        let aboutHtml = '';
        if (aboutB.kind === 'division') {
          if (!schedAboutRenderedDivisions.has(Number(ld.parent_load_id))) {
            schedAboutRenderedDivisions.add(Number(ld.parent_load_id));
            aboutHtml = schedAboutBlock(label, aboutT, aboutR, aboutH, aboutB);
          }
        } else {
          aboutHtml = schedAboutBlock(label, aboutT, aboutR, aboutH, aboutB);
        }
        return `
          <div class="ov-pm-block">
            ${aboutHtml}
            <div class="ov-pm-row" style="font-weight:600;">
              <span>${esc(label)}${isHalf ? ` · ${esc(ld.comp_key || '')} пол.${ld.half_no != null ? ld.half_no : ''}` : ''}</span>
              <span class="ov-pm-rem">${esc(e.room_name || 'кабинет не выбран')}</span>
            </div>
            <div class="ov-pm-row ov-pm-actions">
              <button type="button" class="btn-mini" data-occ-remove="1" data-occ-entry="${Number(e.load_id)}" data-occ-lesson="${Number(e.id || 0)}">Убрать</button>
              <button type="button" class="btn-mini" data-occ-move="1" data-occ-entry="${Number(e.load_id)}" data-occ-lesson="${Number(e.id || 0)}">Переместить</button>
              <button type="button" class="btn-mini" data-occ-room-list="1" data-occ-entry="${Number(e.load_id)}">Сменить кабинет</button>
              ${roomAssigned ? `<button type="button" class="btn-mini" data-occ-room-clear="1" data-occ-entry="${Number(e.load_id)}">Снять кабинет</button>` : ''}
            </div>
            <div class="ov-pm-room-list" data-room-list="${Number(e.load_id)}" style="margin-top:4px;">${visibleRooms}
            </div>
          </div>
        `;
      }).join('')
    : `<div class="ov-pm-empty">Нет записей в ячейке.</div>`;

  let pop = document.getElementById('schedOccupiedPopover');
  if (pop) { pop.remove(); pop = null; }
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'schedOccupiedPopover';
    pop.className = 'ov-place-popover';
    document.body.appendChild(pop);
  }
  pop.innerHTML = `
    <div class="ov-pm-head">
      <span><strong>${esc(cls.label)}</strong> · ${esc(cfgDayLabel(day))}, ${slot}</span>
      <button type="button" class="ov-pm-close" id="closeOccupiedPopoverBtn" title="Закрыть">✕</button>
    </div>
    <div class="ov-pm-list">${rowsHtml}</div>
    ${schedUnavailBlockHtml(cid, day, slot)}
    <div class="ov-pm-empty" style="margin-top:6px;color:#64748b;">Убрать — снимает один урок (запись lessons); половинки деления в ячейке — вместе. «×2» не склеивается: по ячейке снимается один слот.<br>Кабинет звёздочкой — занят; смена кабинета у половинки — отдельно по строке.</div>
  `;
  pop.style.visibility = 'visible';
  if (!document.body.contains(pop)) document.body.appendChild(pop);
  positionPopoverNearCell(pop, cid, day, slot);
  console.log('[sched-occ] panel fresh inDOM=' + document.body.contains(pop) + ' offsetW=' + (pop.offsetWidth || -1) + ' offsetH=' + (pop.offsetHeight || -1) + ' class=' + pop.className);
  __schedOccupiedMenu = { classId: cid, day, slot };

  const closeBtn = document.getElementById('closeOccupiedPopoverBtn');
  if (closeBtn) closeBtn.onclick = () => { clearSchedTransient(); renderScheduleView(); };

  const wire = (sel, fn) => pop.querySelectorAll(sel).forEach(b => { b.onclick = (ev) => { fn(ev); }; });
  wire('[data-occ-room-list]', (ev) => {
    const bt = ev.currentTarget;
    const entry = Number(bt.dataset.occEntry);
    const el = pop.querySelector(`[data-room-list="${entry}"]`);
    if (el) {
      const opening = !el.classList.contains('is-open');
      el.classList.toggle('is-open', opening);
      // подсветка кнопки: активный класс при открытом списке кабинетов
      bt.classList.toggle('active', opening);
    }
  });
  const occEntryOf = (bt) => Number(bt.dataset.occEntry) || Number(bt.closest?.('[data-room-list]')?.dataset?.roomList) || 0;
  wire('[data-occ-remove]', async (ev) => { const bt = ev.currentTarget; await removeCellLessonGroup(cid, day, slot, Number(bt.dataset.occLesson || 0), Number(bt.dataset.occEntry || 0)); });
  wire('[data-occ-move]', (ev) => { const bt = ev.currentTarget; startMoveLessonAt(cid, day, slot, Number(bt.dataset.occLesson || 0), Number(bt.dataset.occEntry || 0)); });
  wire('[data-occ-room]', async (ev) => { const bt = ev.currentTarget; await setCellRoom(cid, day, slot, Number(bt.dataset.occRoom), occEntryOf(bt)); });
  wire('[data-occ-room-clear]', async (ev) => { const bt = ev.currentTarget; await setCellRoom(cid, day, slot, null, occEntryOf(bt)); });
  // К6: пометка/снятие «класс недоступен в слот» из поповера занятой ячейки.
  wire('[data-sched-unavail-set]', async (ev) => {
    const bt = ev.currentTarget;
    const spreadBox = pop.querySelector('[data-sched-unavail-spread-box]');
    const res = await schedToggleClassUnavail(Number(bt.dataset.cid), Number(bt.dataset.day), Number(bt.dataset.slot), true, !!spreadBox && spreadBox.checked);
    if (res && res.ok) { await reloadSchedState(cid); renderScheduleView(); const el = document.querySelector(`.ov-cell[data-class-id="${cid}"][data-day="${day}"][data-slot="${slot}"]`); if (el) renderOccupiedPopover(el); showSchedToast('К6: слот помечен как недоступный'); }
    else { showSchedToast((res && res.error) || 'Не удалось пометить слот'); }
  });
  wire('[data-sched-unavail-clear]', async (ev) => {
    const bt = ev.currentTarget;
    const res = await schedToggleClassUnavail(Number(bt.dataset.cid), Number(bt.dataset.day), Number(bt.dataset.slot), false, false);
    if (res && res.ok) { await reloadSchedState(cid); renderScheduleView(); const el = document.querySelector(`.ov-cell[data-class-id="${cid}"][data-day="${day}"][data-slot="${slot}"]`); if (el) renderOccupiedPopover(el); showSchedToast('К6: слот снова доступен'); }
    else { showSchedToast((res && res.error) || 'Не удалось снять пометку'); }
  });
  schedRestoreScroll(__occScrollSnaps);
  } catch (pe) {
    console.error('[sched-occ-render]', pe && pe.stack ? pe.stack : pe);
    if (typeof showSchedToast === 'function') showSchedToast('Меню не открылось: ' + (pe && pe.message ? pe.message : 'ошибка рендера'));
  }
}

// Повторный рендер открытого меню занятой ячейки (после смены/снятия кабинета),
// чтобы меню не закрывалось и можно было продолжать работать с той же ячейкой.
function refreshSchedOccupiedPopover() {
  if (!__schedOccupiedMenu) return;
  const cell = document.querySelector('.ov-cell.is-selected') ||
    document.querySelector(`.ov-cell[data-class-id="${__schedOccupiedMenu.classId}"][data-day="${__schedOccupiedMenu.day}"][data-slot="${__schedOccupiedMenu.slot}"]`);
  if (cell) renderOccupiedPopover(cell);
}

async function doSchedUndo() {
  const current = __schedState && Array.isArray(__schedState.lessons) ? __schedState.lessons : [];
  let target = null;
  while (__schedUndoStack.length) {
    const cand = __schedUndoStack[__schedUndoStack.length - 1];
    if (!schedLessonsEqual(cand, current)) { target = cand; break; }
    __schedUndoStack.pop(); // снимок равен текущему состоянию — пропускаем, не тратим шаг
  }
  // Ф3: история отмены переживает перезапуск. Если стек в памяти пуст (вкладку только открыли /
  // перезапустили программу), но в app_state.json лежит «до-снимок» последнего пакета решателя —
  // применяем его как один шаг отмены (удаляет из БД уроки решателя) и чистим сохранённый пакет.
  if (!target) {
    const fallbackApi = (typeof waitForApi === 'function') ? await waitForApi() : null;
    if (fallbackApi && typeof fallbackApi.get_grid_undo === 'function') {
      let pkg = null;
      try { const r = await fallbackApi.get_grid_undo(); pkg = (r && r.ok && Array.isArray(r.snapshot)) ? r.snapshot : null; } catch (e) { pkg = null; }
      if (pkg && pkg.length && !schedLessonsEqual(pkg, current)) {
        const ok = await schedApplyLessonsState(pkg);
        if (ok) {
          __schedRedoStack.push(current.slice());
          await reloadSchedState(__schedClassId);
          try { await fallbackApi.clear_grid_undo(); } catch (e) {}
          clearSchedTransient();
          showSchedToast('Отменено');
          renderScheduleView();
        } else {
          showSchedToast('Не удалось отменить последний пакет решателя');
        }
      } else {
        if (pkg && pkg.length) { try { await fallbackApi.clear_grid_undo(); } catch (e) {} }
        showSchedToast('Нет действий для отмены');
      }
    } else {
      showSchedToast('Нет действий для отмены');
    }
    return;
  }
  __schedUndoStack.pop(); // снимаем применяемый снимок со стека
  const ok = await schedApplyLessonsState(target);
  if (!ok) { __schedUndoStack.push(target); showSchedToast('Не удалось отменить действие'); return; }
  // Ф3: шаг отмены применён — сохранённый пакет решателя больше не нужен (не применять повторно).
  const undoApi = (typeof waitForApi === 'function') ? await waitForApi() : null;
  if (undoApi && typeof undoApi.clear_grid_undo === 'function') { try { await undoApi.clear_grid_undo(); } catch (e) {} }
  const prevState = current.slice();
  __schedRedoStack.push(prevState);
  __schedState.lessons = target; // немедленно согласуем память с применённым снимком
  // Ф3: после отката сетка рендерится из БД (источник правды), а не из снимка в памяти.
  await reloadSchedState(__schedClassId);
  clearSchedTransient();
  showSchedToast('Отменено');
  renderScheduleView();
}

async function doSchedRedo() {
  const current = __schedState && Array.isArray(__schedState.lessons) ? __schedState.lessons : [];
  let target = null;
  while (__schedRedoStack.length) {
    const cand = __schedRedoStack[__schedRedoStack.length - 1];
    if (!schedLessonsEqual(cand, current)) { target = cand; break; }
    __schedRedoStack.pop();
  }
  if (!target) { showSchedToast('Нечего возвращать'); return; }
  __schedRedoStack.pop();
  const ok = await schedApplyLessonsState(target);
  if (!ok) { __schedRedoStack.push(target); showSchedToast('Не удалось вернуть'); return; }
  const prevState = current.slice();
  __schedUndoStack.push(prevState);
  if (__schedUndoStack.length > SCHED_UNDO_LIMIT) __schedUndoStack.shift();
  __schedState.lessons = target; // немедленно согласуем память с применённым снимком
  // Ф3: после возврата сетка рендерится из БД (источник правды).
  await reloadSchedState(__schedClassId);
  clearSchedTransient();
  showSchedToast('Возвращено');
  renderScheduleView();
}
// А6/А10: постоянная кнопка «Составить расписание (авто)» — решить (backend, read-only) и применить
// ЕДИНЫМ путём set_class_lessons (тот же код, что ручная постановка) с автокабинетом и снимком для
// «Отмены». Пока решается — поверх сетки окно прогресса (А10): секундомер, живой пульс (не полоса —
// прогресс заранее неизвестен), «лучший результат: N часов», кнопка «Стоп» (применить лучшее
// найденное). Статус экспериментальной функции — в справке; на кнопке слова «эксперимент» нет.
async function runSchedSolveBasket() {
  // У4: запуск робота (кнопка тулбара) закрывает меню ячейки.
  closeSchedCellMenu();
  const btn = document.getElementById(SCHED_SOLVE_BTN_ID);
  if (__schedSolving || (btn && btn.disabled)) return;
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api) { showSchedToast('API недоступен — обновите приложение'); return; }
  if (typeof api.solve_basket_start !== 'function' || typeof api.solve_basket_state !== 'function') {
    showSchedToast('Метод фоновой расстановки недоступен — обновите приложение'); return;
  }
  let maxTime = window.__schedSolveMaxTime;
  if (maxTime == null && typeof api.get_solve_time_limit === 'function') {
    try { maxTime = await api.get_solve_time_limit(); } catch (e) { maxTime = null; }
  }
  maxTime = (__clampSolveTime(maxTime) || 900);
  window.__schedSolveMaxTime = maxTime;

  __schedSolving = true;
  __schedStatusMsg = '';
  if (btn) btn.disabled = true;
  document.body.style.cursor = 'wait';
  const token = { cancelled: false };
  __schedSolveToken = token;
  window.__schedSolveToken = token;
  if (!window.__schedSolveInWindow) { schedSolveOpenModal(token, maxTime); } else if (typeof schedSolveTimerStart === 'function') { schedSolveTimerStart(); }
  let finalSt = null;
  let lastPlacements = [];
  try {
    const policySel = document.getElementById('schedSolvePolicy');
    const policy = (policySel && policySel.value) || 'spread';
    const modeSel = document.getElementById('schedSolveMode');
    const modeVal = (modeSel && modeSel.value) ? modeSel.value : (window.__schedSolveMode || 'quality');
    const roomsCb = document.getElementById('schedSolveRooms');
    const withRooms = roomsCb ? !!roomsCb.checked : !!window.__schedSolveRooms;
    const startRes = await api.solve_basket_start(maxTime, policy, modeVal, withRooms);
    if (typeof schedSolveUpdateModeNote === 'function') schedSolveUpdateModeNote();
    if (startRes && startRes.closed_day_report && typeof schedSolveUpdatePolicyNote === 'function') {
      schedSolveUpdatePolicyNote(startRes.closed_day_report);
    }
    if (!startRes || !startRes.ok) {
      if (!window.__schedSolveInWindow) { schedSolveCloseModal(); }
      if (typeof schedSolveTimerStop === 'function') schedSolveTimerStop();
      const errMsg = (startRes && startRes.message) ? String(startRes.message) : 'Не удалось запустить расстановку';
      if (window.__schedSolveInWindow && typeof window.__schedSolveOnError === 'function') { window.__schedSolveOnError(errMsg); }
      else showSchedToast(errMsg, 6000);
      if (typeof renderScheduleView === 'function') renderScheduleView();
      __schedSolving = false; if (btn) btn.disabled = false; if (window.__schedSolveRunBtn) window.__schedSolveRunBtn.disabled = false; document.body.style.cursor = ''; __schedSolveToken = null; window.__schedSolveToken = null;
      return;
    }
    for (;;) {
      let st = null;
      try { st = await api.solve_basket_state(); } catch (e) { st = { running: false, placements: [], placed_hours: 0, message: 'Ошибка опроса решателя' }; }
      if (st && st.placements) lastPlacements = st.placements;
      if (typeof schedSolveUpdateModal === 'function') schedSolveUpdateModal(st, token);
      if (!st || !st.running || token.cancelled) break;
      await schedSleep(400);
    }
    try { finalSt = await api.solve_basket_state(); } catch (e) { finalSt = null; }
    if (finalSt && finalSt.running) { try { finalSt = await api.solve_basket_stop(); } catch (e) { finalSt = null; } }
    if (finalSt == null) finalSt = { running: false, placements: lastPlacements, placed_hours: 0, message: '', ok: false };
    const placedHours = finalSt.placed_hours || 0;
    const hasPlacements = (finalSt.placements || []).length > 0;
    let lastAppliedCount = -1;
    const applyBest = async (st) => {
      const pl = st.placements || [];
      if (pl.length === 0) return false;
      // Ф3: источник правды — БД. Перед снимком «Отмены» и слиянием с существующими уроками
      // перечитываем сетку из БД, чтобы (1) снимок отмены = реальное состояние БД, и (2) merge
      // не затирал ручные/прежние часы, которых не было в памяти вкладки.
      await reloadSchedState(__schedClassId);
      if (typeof pushSchedUndoSnapshot === 'function') pushSchedUndoSnapshot(); // снимок берется из БД-правды
      // Ф3: снимок «до» последнего пакета решателя переживает перезапуск (app_state.json по пути школы).
      if (typeof api?.save_grid_undo === 'function') {
        try { await api.save_grid_undo(__schedState && Array.isArray(__schedState.lessons) ? __schedState.lessons.slice() : []); } catch (e) { console.warn('[sched] persist undo package skipped:', e); }
      }
      const applied = await applySchedSolvePlacements(pl, withRooms);
      if (applied >= 0) { lastAppliedCount = applied; await reloadSchedState(__schedClassId); }
      return applied >= 0;
    };
    const finish = (msg, ms) => {
      if (typeof renderScheduleView === 'function') renderScheduleView();
      if (window.__schedSolveInWindow && typeof window.__schedSolveOnFinish === 'function') {
        try { window.__schedSolveOnFinish({ finalSt: finalSt || null, message: msg || (finalSt && finalSt.message) || '', appliedCount: lastAppliedCount }); } catch (e) { console.error('[autogen] onFinish:', e); }
      } else if (msg) { showSchedToast(msg, ms || 6000); }
    };
    const appliedMsg = (base) => lastAppliedCount >= 0 ? `${base} (${lastAppliedCount} новых часов легло в БД)` : base;
    if (!token.cancelled && !finalSt.running) {
      if (!finalSt.ok && placedHours === 0) finish(finalSt.message || 'Расставлять нечего', 6000);
      else if (placedHours > 0 && hasPlacements) {
        if (await applyBest(finalSt)) { finish(appliedMsg(finalSt.message || `Размещено ${placedHours} часов.`) , 8000); }
        else showSchedToast('Ошибка применения результата.', 6000);
      } else finish(finalSt.message || 'Расстановка завершена.', 6000);
    } else if (token.cancelled) {
      if (placedHours > 0 && hasPlacements) {
        if (await applyBest(finalSt)) { finish(appliedMsg(finalSt.message || `Применено лучшее найденное: ${placedHours} часов.`) , 8000); }
        else showSchedToast('Не удалось применить лучшее найденное.', 6000);
      } else showSchedToast('Расстановка остановлена — размещённых часов не было, сетка не менялась.', 6000);
    }
  } catch (e) {
    console.error('[cp-sat-debug] решение:', e);
    if (window.__schedSolveInWindow && typeof window.__schedSolveOnError === 'function') { try { window.__schedSolveOnError('Ошибка решения: ' + (e && e.message ? e.message : String(e))); } catch (_) {} }
    else showSchedToast('Ошибка решения: ' + (e && e.message ? e.message : String(e)));
  } finally {
    if (typeof schedSolveTimerStop === 'function') schedSolveTimerStop();
    if (!window.__schedSolveInWindow) { schedSolveCloseModal(); }
    if (btn) { btn.disabled = false; schedSolveSyncButton(btn); }
    if (window.__schedSolveRunBtn) window.__schedSolveRunBtn.disabled = false;
    if (typeof window.__schedSolveOnFinally === 'function') { try { window.__schedSolveOnFinally(); } catch (_) {} }
    document.body.style.cursor = '';
    __schedSolving = false;
    __schedSolveToken = null;
    window.__schedSolveToken = null;
  }
}

// А10: лимит (15/30/60/120/300/600/900) из настройки приложения; null/невалидное → null (caller ставит 900-мин по умолчанию).
function __clampSolveTime(v) { const n = parseInt(v, 10); return [15, 30, 60, 120, 300, 600, 900].includes(n) ? n : null; }
function schedSleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// А10: окно прогресса поверх сетки. Не полоса — живой пульс + секундомер; «лучший результат: N часов».
// А16 (окно автогенерации): таймер/секундомер вынесен из schedSolveOpenModal, чтобы прогресс в окне
// переиспользовал pulse/секундомер (id schedSolveElapsed/schedSolveDot/schedSolveLimit) без отдельного модального слоя.
function schedSolveTimerStart() {
  __schedSolveStart = Date.now();
  __schedSolvePulsePhase = 0;
  if (__schedSolveTimer) { clearInterval(__schedSolveTimer); __schedSolveTimer = null; }
  __schedSolveTimer = setInterval(() => schedSolveUpdateTimer(), 250);
  schedSolveUpdateTimer();
}
function schedSolveTimerStop() {
  if (__schedSolveTimer) { clearInterval(__schedSolveTimer); __schedSolveTimer = null; }
}

function schedSolveOpenModal(token, maxTime) {
  schedSolveCloseModal();
  __schedSolveStart = Date.now();
  __schedSolvePulsePhase = 0;
  const html = `
    <div id="schedSolveBackdrop" class="modal-backdrop sched-solve-backdrop">
      <div class="modal-card sched-solve-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong id="schedSolveHead">Составляю расписание…</strong>
          <button type="button" class="modal-close" id="schedSolveCloseBtn" title="Закрыть (Esc)">✕</button>
        </div>
        <div class="sched-solve-body">
          <div class="sched-solve-status" id="schedSolveStatus">Робот расставляет недостающие уроки по правилам школы</div>
          <div class="sched-solve-row">
            <span>Политика закрытого дня (О4):</span>
            <select id="schedSolvePolicy" class="sched-solve-policy" title="Праздник до генерации: как распорядиться часами закрытого дня">
              <option value="spread">Разложить по оставшимся дням (в пределах лимитов класса)</option>
              <option value="basket">Не добивать: обычная плотность, часы в корзину</option>
            </select>
          </div>
          <div class="sched-solve-row sched-solve-policy-note" id="schedSolvePolicyNote"></div>
          <div class="sched-solve-row sched-solve-mode-note">
            <span>Режим:</span><strong id="schedSolveModeNote">—</strong>
            <span style="margin-left:10px">Кабинеты:</span><strong id="schedSolveRoomsNote">—</strong>
          </div>
          <div class="sched-solve-row">
            <span class="sched-solve-dot" id="schedSolveDot"></span>
            <span>Работаем: <strong id="schedSolveElapsed">0:00</strong> из ~<strong id="schedSolveLimit">${maxTime || 30}</strong> с</span>
          </div>
          <div class="sched-solve-best" id="schedSolveBest">Пока ничего не разместилось…</div>
          <button type="button" class="btn btn-primary" id="schedSolveStopBtn">Стоп — применить найденное</button>
          <div class="sched-solve-hint">«Стоп» останавливает решатель и применяет лучший найденный вариант. Техничка (CP-SAT, версии, статусы) — в консоли.</div>
          <div class="sched-solve-hint" id="schedSolveWorstTime">Самое большее время автогенерации на тестах — 15 минут.</div>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', html);
  const closeBtn = document.getElementById('schedSolveCloseBtn');
  if (closeBtn) closeBtn.onclick = () => { if (__schedSolveToken) __schedSolveToken.cancelled = true; };
  const stopBtn = document.getElementById('schedSolveStopBtn');
  if (stopBtn) stopBtn.onclick = () => { if (__schedSolveToken) __schedSolveToken.cancelled = true; };
  __schedSolveTimer = setInterval(() => schedSolveUpdateTimer(), 250);
  schedSolveUpdateTimer();
}

// А10: тик секундомера + живой индикатор (пульс).
function schedSolveUpdateTimer() {
  const el = document.getElementById('schedSolveElapsed');
  if (el) {
    const s = Math.floor((Date.now() - __schedSolveStart) / 1000);
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  const dot = document.getElementById('schedSolveDot');
  if (dot) { dot.classList.toggle('is-pulse', (__schedSolvePulsePhase % 2) === 0); __schedSolvePulsePhase++; }
}

// О4: показать «цену праздника до генерации» в окне решения (часы в корзине по параллелям, закрытые дни).
function schedSolveUpdatePolicyNote(report) {
  const el = document.getElementById('schedSolvePolicyNote');
  if (!el) return;
  if (!report || !report.closed_days_count) { el.textContent = ''; el.classList.remove('is-visible'); return; }
  const days = (report.closed_days || []).map(d => String(d)).join(', ');
  const parts = (report.per_parallel || []).filter(p => p.hours_in_basket > 0)
    .map(p => `${p.parallel} кл. — ${p.hours_in_basket} ч (${p.loads} нагр.)`).slice(0, 12);
  el.textContent = `Закрытые дни: ${days}. Часы в корзине по параллелям: ${parts.length ? parts.join('; ') : 'нет'}`;
  el.classList.add('is-visible');
}

// А10: обновить окно из состояния решателя (статус, лучший результат, состояние «Стоп»/завершения).
function schedSolveUpdateModal(st, token) {
  if (!st) return;
  const running = !!st.running;
  if (token && token.cancelled) {
    const head = document.getElementById('schedSolveHead');
    if (head) head.textContent = 'Останавливаюсь…';
    const statusEl = document.getElementById('schedSolveStatus');
    if (statusEl) statusEl.textContent = 'Применяю лучшее найденное…';
    const stopBtn = document.getElementById('schedSolveStopBtn');
    if (stopBtn) stopBtn.disabled = true;
    return;
  }
  const head = document.getElementById('schedSolveHead');
  if (head) head.textContent = running ? 'Составляю расписание…' : 'Расстановка завершена';
  const statusEl = document.getElementById('schedSolveStatus');
  if (statusEl) statusEl.textContent = (st.message || (running ? 'Решаю…' : 'Готово.'));
  const bestEl = document.getElementById('schedSolveBest');
  if (bestEl) {
    // Ф3: «лучший результат» = сколько часов РЕАЛЬНО ляжет в БД по «Стоп» (applicable_hours из
    // решателя: placements, которых ещё нет среди уже поставленных уроков). placed_hours включал
    // бы уже стоящие часы и завышал бы число.
    const ph = (st.applicable_hours != null ? st.applicable_hours : (st.placed_hours || 0));
    const total = (st.placements || []).length;
    bestEl.textContent = ph > 0 ? `Лучший результат: ${ph} часов` : (total > 0 ? 'Лучший результат: 0 часов (всё уже стоит в БД)' : 'Пока ничего не разместилось…');
  }
  const stopBtn = document.getElementById('schedSolveStopBtn');
  if (stopBtn) stopBtn.disabled = !running;
}

function schedSolveCloseModal() {
  if (__schedSolveTimer) { clearInterval(__schedSolveTimer); __schedSolveTimer = null; }
  const el = document.getElementById('schedSolveBackdrop');
  if (el) el.remove();
}

// А10: человеческая подпись на кнопке (без слова «эксперимент»). После каждой перерисовки.
function schedSolveSyncButton(btn) {
  const b = btn || document.getElementById(SCHED_SOLVE_BTN_ID);
  if (!b) return;
  b.textContent = 'Авто-расстановка';
  b.title = 'Робот расставит недостающие уроки по правилам школы';
  b.classList.remove('btn-mini');
  b.classList.add('btn-mini');
  b.setAttribute('aria-label', b.title);
  // А15: синхронизировать селектор режима и чекбокс «Кабинеты» (после каждой перерисовки).
  if (typeof schedSolveSyncControls === 'function') { schedSolveSyncControls(); }
}

// А15: текущий выбор режима/кабинетов (источник истины — window globals; fallback на качество/ВКЛ).
window.__schedSolveMode = window.__schedSolveMode || 'quality';
window.__schedSolveRooms = (window.__schedSolveRooms === undefined || window.__schedSolveRooms === null) ? true : !!window.__schedSolveRooms;
function schedSolveCurrentMode() {
  const sel = document.getElementById('schedSolveMode');
  const v = sel && sel.value ? sel.value : window.__schedSolveMode || 'quality';
  window.__schedSolveMode = ['fast', 'balance', 'quality'].includes(v) ? v : 'quality';
  return window.__schedSolveMode;
}
function schedSolveCurrentRooms() {
  const cb = document.getElementById('schedSolveRooms');
  window.__schedSolveRooms = cb ? !!cb.checked : !!window.__schedSolveRooms;
  return window.__schedSolveRooms;
}
// А15: подпись «Режим / Кабинеты» в окне прогресса.
function schedSolveUpdateModeNote() {
  const modeNames = { fast: 'Быстрый', balance: 'Баланс', quality: 'Качество' };
  const el = document.getElementById('schedSolveModeNote');
  if (el) el.textContent = modeNames[schedSolveCurrentMode()] || '—';
  const rel = document.getElementById('schedSolveRoomsNote');
  if (rel) rel.textContent = schedSolveCurrentRooms() ? 'расставлять' : 'не расставлять';
}
// А15: запомнить выбор в настройках приложения (переживает перезапуск).
async function schedSolveSavePrefs(mode, rooms) {
  window.__schedSolveMode = mode;
  window.__schedSolveRooms = !!rooms;
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  try { if (api && typeof api.set_solver_mode === 'function') await api.set_solver_mode(mode); } catch (e) {}
  try { if (api && typeof api.set_solver_rooms === 'function') await api.set_solver_rooms(rooms); } catch (e) {}
}
// А15: подтянуть запомненный выбор из настроек при первом рендере + перепривязать контролы (после каждой перерисовки).
let __schedSolvePrefsLoaded = false;
async function schedSolveSyncControls() {
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!__schedSolvePrefsLoaded) {
    __schedSolvePrefsLoaded = true;
    try { if (api && typeof api.get_solver_mode === 'function') { const m = await api.get_solver_mode(); if (m && ['fast','balance','quality'].includes(m)) window.__schedSolveMode = m; } } catch (e) {}
    try { if (api && typeof api.get_solver_rooms === 'function') { const r = await api.get_solver_rooms(); if (typeof r === 'boolean') window.__schedSolveRooms = r; } } catch (e) {}
  }
  const sel = document.getElementById('schedSolveMode');
  if (sel) {
    sel.value = window.__schedSolveMode || 'quality';
    if (!sel._schedBound) { sel._schedBound = true; sel.addEventListener('change', async () => { await schedSolveSavePrefs(schedSolveCurrentMode(), schedSolveCurrentRooms()); schedSolveUpdateModeNote(); }); }
  }
  const cb = document.getElementById('schedSolveRooms');
  if (cb) {
    cb.checked = !!window.__schedSolveRooms;
    if (!cb._schedBound) { cb._schedBound = true; cb.addEventListener('change', async () => { await schedSolveSavePrefs(schedSolveCurrentMode(), schedSolveCurrentRooms()); schedSolveUpdateModeNote(); }); }
  }
  schedSolveUpdateModeNote();
}

// А10: лимит времени из настроек приложения (15/30/60/120, по умолчанию 30) — переживает перезапуск.
async function schedSolveFetchLimit() {
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (api && typeof api.get_solve_time_limit === 'function') {
    try { const v = await api.get_solve_time_limit(); if (v != null) return v; } catch (e) {}
  }
  return 900;
}
async function schedSolvePutLimit(v) {
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api || typeof api.set_solve_time_limit !== 'function') return null;
  try { return await api.set_solve_time_limit(v); } catch (e) { return null; }
}
// room_id — через существующий автокабинет (pickHalfAutoRoom). Руками поставленные не сдвигаются.
async function applySchedSolvePlacements(placements, autoRooms = true) {
  if (!placements || !placements.length) return 0;
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (!api || typeof api.set_class_lessons !== 'function') { showSchedToast('Метод set_class_lessons недоступен'); return -1; }
  const loadsById = new Map(((__schedState && __schedState.loads) || []).map(l => [Number(l.id), l]));
  const roomsList = (__schedState && __schedState.rooms) || [];
  const teacherRoomsMap = (__schedState && __schedState.teacher_rooms) || {};
  const existingByLoad = new Map();
  for (const ls of (__schedState && __schedState.lessons) || []) {
    if (ls.load_id != null) { const k = Number(ls.load_id); if (!existingByLoad.has(k)) existingByLoad.set(k, []); existingByLoad.get(k).push(ls); }
  }
  const byClass = new Map();
  let applicableCount = 0;
  const alreadyPlacedKeys = new Set(((__schedState && __schedState.lessons) || []).map(ls => `${ls.load_id != null ? Number(ls.load_id) : ''}:${Number(ls.day || 0)}:${Number(ls.slot || 0)}`));
  for (const p of placements) {
    const ld = loadsById.get(Number(p.load_id));
    if (!ld) continue;
    const cid = Number(ld.class_id); if (!cid) continue;
    if (!byClass.has(cid)) byClass.set(cid, []);
    let roomId = p.room_id != null ? Number(p.room_id) : null;
    if (autoRooms && roomId == null && typeof pickHalfAutoRoom === 'function') {
      const alreadyPlaced = (existingByLoad.get(Number(p.load_id)) || []).map(ls => ({ room_id: ls.room_id }));
      const rm = pickHalfAutoRoom(ld.short_name || ld.subject_name || '', ld.teacher_id != null ? Number(ld.teacher_id) : null, roomsList, teacherRoomsMap, alreadyPlaced);
      roomId = rm.roomId != null ? Number(rm.roomId) : null;
    }
    const entry = { load_id: Number(p.load_id), day: Number(p.day), slot: Number(p.slot), room_id: roomId, lesson_title: '', lesson_teacher: '' };
    byClass.get(cid).push(entry);
    if (!alreadyPlacedKeys.has(`${Number(p.load_id)}:${Number(p.day)}:${Number(p.slot)}`)) applicableCount += 1;
  }
  let writtenAny = false;
  for (const [cid, entries] of byClass) {
    const classLoadIds = new Set(((__schedState && __schedState.loads) || []).filter(l => Number(l.class_id) === cid).map(l => Number(l.id)));
    const existingClass = ((__schedState && __schedState.lessons) || []).filter(ls => (ls.load_id != null && classLoadIds.has(Number(ls.load_id))) || (ls.lesson_class_id != null && Number(ls.lesson_class_id) === cid));
    const merged = existingClass.map(ls => ({ load_id: ls.load_id != null ? Number(ls.load_id) : null, day: Number(ls.day), slot: Number(ls.slot), room_id: ls.room_id != null ? Number(ls.room_id) : null, lesson_title: ls.lesson_title || '', lesson_teacher: ls.lesson_teacher || '', lesson_class_id: ls.lesson_class_id != null ? Number(ls.lesson_class_id) : null }));
    const existingKeys = new Set(existingClass.map(ls => `${ls.load_id}:${ls.day}:${ls.slot}`));
    for (const e of entries) { const k = `${e.load_id}:${e.day}:${e.slot}`; if (!existingKeys.has(k)) { merged.push(e); existingKeys.add(k); } }
    const res = await api.set_class_lessons(cid, merged);
    if (!res || res.ok === false) { showSchedToast((res && res.error) || 'Не удалось применить расстановку'); return -1; }
    writtenAny = true;
  }
  // Ф3-контроль: если часть placements не легла (нет нагрузки/класса или уже стояли) — говорим в консоль, не молчим.
  if (applicableCount < (placements || []).length) {
    try { console.warn(`[sched] применено ${applicableCount} из ${(placements || []).length} размещений решателя — остальные уже в БД или без нагрузки/класса`); } catch (e) {}
  }
  return applicableCount;
}



function getClassPlanStats(classLoads, classLessons) {
  const rootById = new Map();
  const childToParent = new Map();
  let mHours = 0;

  for (const l of (classLoads || [])) {
    if (l.parent_load_id == null) {
      rootById.set(Number(l.id), l);
      if (Number(l.is_extra || 0) === 0) {
        mHours += parseInt(l.hours, 10) || 0;
      }
    } else {
      childToParent.set(Number(l.id), Number(l.parent_load_id));
    }
  }

  const slotParents = new Set();
  let singlePlaced = 0;
  for (const ls of (classLessons || [])) {
    const lid = Number(ls.load_id);
    if (childToParent.has(lid)) {
      slotParents.add(`${ls.day}:${ls.slot}:${childToParent.get(lid)}`);
    } else if (rootById.has(lid)) {
      const rl = rootById.get(lid);
      if (Number(rl.is_extra || 0) === 0) singlePlaced += 1;
    }
  }

  let splitPlaced = 0;
  for (const key of slotParents) {
    const pid = Number(key.split(':')[2]);
    const pr = rootById.get(pid);
    if (pr && Number(pr.is_extra || 0) === 0) splitPlaced += 1;
  }

  const rHours = singlePlaced + splitPlaced;
  let status = 'gray';
  if (rHours > 0 && mHours > 0 && rHours >= mHours) status = 'green';
  else if (rHours > 0) status = 'yellow';

  return { mHours, rHours, status };
}

function subjectSlotCountsBySubject(classLoads, classLessons) {
  // Число СЛОТОВ (ячеек day:slot), в которых предмет присутствует у класса:
  // ячейка деления даёт +1 к предмету КАЖДОЙ половины (англ/англ = 1 слоту англ,
  // англ/нем = по 1 слоту каждому), одиночный урок — +1 к своему предмету.
  const loadSubject = new Map();
  for (const l of (classLoads || [])) {
    const sid = Number(l.subject_id);
    if (!isNaN(sid)) loadSubject.set(Number(l.id), sid);
  }
  const bySlot = new Map();
  for (const ls of (classLessons || [])) {
    const sid = loadSubject.get(Number(ls.load_id));
    if (sid == null) continue;
    const key = `${ls.day}:${ls.slot}`;
    if (!bySlot.has(key)) bySlot.set(key, new Set());
    bySlot.get(key).add(sid);
  }
  const counts = new Map();
  for (const sids of bySlot.values()) {
    for (const sid of sids) counts.set(sid, (counts.get(sid) || 0) + 1);
  }
  return counts;
}

function pickHalfAutoRoom(subjectName, teacherId, roomsList, teacherRoomsMap, halfPlacedLessons) {
  // Д3 «умный автокабинет» половины (минимальная версия): приоритет —
  //   1) уже закреплённый вручную кабинет половины (из поставленных уроков этой половины),
  //   2) профильный кабинет предмета половины (specialization кабинета == предмет),
  //   3) закреплённый кабинет педагога половины (если ровно один),
  //   4) обычный автоподбор (null — как раньше).
  // Ручной кабинет половины всегда важнее автоподбора.
  const roomsMap = new Map((roomsList || []).map(r => [Number(r.id), r]));
  const roomNameOf = rid => rid != null ? (roomsMap.get(Number(rid)) || {}).name || '' : '';
  const normalize = s => String(s || '').trim().toLowerCase();

  // 1) ручной/устоявшийся кабинет половины из уже поставленных её уроков
  if (halfPlacedLessons && halfPlacedLessons.length) {
    const roomCounts = new Map();
    for (const ls of halfPlacedLessons) {
      if (ls.room_id != null) { const k = Number(ls.room_id); roomCounts.set(k, (roomCounts.get(k) || 0) + 1); }
    }
    let bestRoom = null, bestN = 0;
    for (const [k, v] of roomCounts) if (v > bestN) { bestN = v; bestRoom = k; }
    if (bestRoom != null) return { roomId: bestRoom, roomName: roomNameOf(bestRoom) };
  }

  const halfSubj = normalize(subjectName);

  // 2) профильный кабинет предмета половины
  const profileMatch = (roomsList || []).find(r => {
    const prof = normalize(r.specialization || r.subject_profile || '');
    if (!prof) return false;
    return prof === halfSubj || prof === normalize(r.short_name) || prof === String(subjectName).trim();
  });
  if (profileMatch) return { roomId: Number(profileMatch.id), roomName: profileMatch.name || '' };

  // 3) закреплённый кабинет педагога половины (ровно один)
  const tRooms = teacherId != null ? (teacherRoomsMap[String(teacherId)] || []) : [];
  const fixedRid = tRooms.length === 1 ? Number(tRooms[0]) : null;
  if (fixedRid != null) return { roomId: fixedRid, roomName: roomNameOf(fixedRid) };

  // 4) обычный автоподбор — как раньше (null)
  return { roomId: null, roomName: '' };
}

function buildClassBasketItems(classLoads, classLessons) {
  const placedCountByLoad = new Map();
  for (const ls of (classLessons || [])) {
    const lid = Number(ls.load_id);
    placedCountByLoad.set(lid, (placedCountByLoad.get(lid) || 0) + 1);
  }

  const childrenByParent = new Map();
  for (const l of (classLoads || [])) {
    if (l.parent_load_id != null) {
      const pid = Number(l.parent_load_id);
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(l);
    }
  }

  const roomsMap = new Map((__schedState?.rooms || []).map(r => [Number(r.id), r.name]));
  const teacherRoomsMap = __schedState?.teacher_rooms || {};
  const roots = (classLoads || []).filter(l => l.parent_load_id == null);
  const items = [];

  const subjectSlotsPlaced = subjectSlotCountsBySubject(classLoads, classLessons);

  for (const root of roots) {
    const rid = Number(root.id);
    const totalHours = parseInt(root.hours, 10) || 0;
    const subs = childrenByParent.get(rid) || [];
    const isSplit = subs.length > 0;

    if (!isSplit) {
      const used = placedCountByLoad.get(rid) || 0;
      const remaining = Math.max(0, totalHours - used);
      if (remaining <= 0) continue;

      const tid = root.teacher_id != null ? Number(root.teacher_id) : null;
      const assignedRoomIds = tid != null ? (teacherRoomsMap[String(tid)] || []) : [];
      const autoRoomId = assignedRoomIds.length === 1 ? Number(assignedRoomIds[0]) : null;
      const roomLabel = autoRoomId != null
        ? (roomsMap.get(autoRoomId) || 'кабинет не выбран')
        : 'кабинет не выбран';

      items.push({
        key: `single:${rid}`,
        isSplit: false,
        rootLoad: root,
        subLoads: [],
        subjectName: root.short_name || root.subject_name || 'Предмет',
        color: '',
        teacherId: tid,
        teacherName: root.teacher_name || '',
homeroomUnresolved: !!root.homeroom_unresolved,
        remaining,
        pairMode: Number(root.pair_mode || 0),
        compKey: '',
        autoRoomId,
        roomLabel,
      });
    } else {
      const maxSubPlaced = subs.reduce(
        (m, s) => Math.max(m, placedCountByLoad.get(Number(s.id)) || 0),
        0
      );

      // Д2: у половин деления могут быть свои предметы. Остаток корзины по предмету =
      // часы плана по предмету минус число слотов, где этот предмет присутствует
      // (ячейка деления даёт +1 к предмету каждой половины; одиночный урок — +1 к своему).
      const halfSubjects = subs.map(s => Number(s.subject_id)).filter(s => !isNaN(s));
      const distinctSubjIds = [...new Set(halfSubjects)];
      const perSubject = distinctSubjIds.map(sid => {
        const placed = subjectSlotsPlaced.get(sid) || 0;
        const budget = totalHours; // часы ЭТОГО деления — предмет каждой половины расходуется ячейкой деления
        const rem = Math.max(0, budget - placed);
        const name = (subs.find(s => Number(s.subject_id) === sid) || {}).subject_name
          || root.short_name || root.subject_name || 'Предмет';
        return { subjectId: sid, name, budget, placed, remaining: rem };
      });
      // Д1.1: деление однопредметное — половина ВСЕГДА предмет родителя. «Различие
      // предметов» включаем только для старых делений, где предмет какой-то половины
      // не совпадает с предметом родителя (тестовое Био/История): их показываем как есть.
      const subjectsDifferRoot = Number(root.subject_id);
      const subjectsDiffer = subs.length > 0
        && (Number.isNaN(subjectsDifferRoot) || halfSubjects.some(sid => sid !== subjectsDifferRoot));
      const caption = subjectsDiffer
        ? perSubject.map(p => p.name).join(' / ')
        : (root.short_name || root.subject_name || 'Предмет');
      const splitRemaining = perSubject.length ? Math.max(0, Math.min(...perSubject.map(p => p.remaining))) : 0;
      const remaining = Math.max(0, Math.min(totalHours - maxSubPlaced, splitRemaining));
      if (remaining <= 0) continue;

      const pairMode = subs.reduce(
        (m, s) => Math.max(m, Number(s.pair_mode || 0)),
        Number(root.pair_mode || 0)
      );

      const halvesMeta = subs.map((s, idx) => {
        const tid = s.teacher_id != null ? Number(s.teacher_id) : null;
        const halfPlaced = (classLessons || []).filter(ls => Number(ls.load_id) === Number(s.id));
        const autoRoom = pickHalfAutoRoom(s.subject_name, tid, __schedState?.rooms, teacherRoomsMap, halfPlaced);
        return {
          loadId: Number(s.id),
          halfNo: Number(s.half_no || idx + 1),
          teacherId: tid,
homeroomUnresolved: !!s.homeroom_unresolved,
          teacherName: s.teacher_name || '',
          roomId: autoRoom.roomId != null ? Number(autoRoom.roomId) : null,
          roomName: autoRoom.roomName || '',
        };
      });

      items.push({
        key: `split:${rid}`,
        isSplit: true,
        rootLoad: root,
        subLoads: subs,
        halvesMeta,
        subjectName: caption,
        subjectsDiffer,
        perSubjectRemaining: perSubject,
        color: '',
        remaining,
        pairMode,
        compKey: root.comp_key || 'Общий',
        teacherSummary: halvesMeta.map(h => h.teacherName || 'учитель не назначен').join(' / '),
        roomSummary: halvesMeta.map(h => h.roomName || 'кабинет не выбран').join(' / '),
      });
    }
  }

  // Д1.2: «пара предметов» — совместная постановка двух РАЗНЫХ обычных нагрузок
  // одного класса в один слот (эталон «Био/Геом»). Каждая нагрузка остаётся
  // обычной карточкой (свои часы/списание); карточка пары отдаёт совместную
  // постановку «вместе по умолчанию», пока у обоих есть остаток.
  const pairMembers = new Map();
  for (const l of (classLoads || [])) {
    if (l.pair_id != null) {
      const k = Number(l.pair_id);
      if (!pairMembers.has(k)) pairMembers.set(k, []);
      pairMembers.get(k).push(l);
    }
  }
  const byRootId = new Map(items.map(i => [Number(i.rootLoad.id), i]));
  // Д3: «умный автокабинет» пары/половины — приоритет: 1) ручной кабинет из поставленных
  // уроков нагрузки, 2) профильный кабинет предмета (specialization кабинета == предмет),
  // 3) закреплённый кабинет педагога (ровно один). Ручной всегда важнее автоподбора.
  const roomProfileFor = (ld) => {
    const tid = ld.teacher_id != null ? Number(ld.teacher_id) : null;
    const placed = (classLessons || []).filter(ls => Number(ls.load_id) === Number(ld.id));
    const r = pickHalfAutoRoom(ld.subject_name, tid, __schedState?.rooms, teacherRoomsMap, placed);
    return r.roomId != null ? Number(r.roomId) : null;
  };
  for (const [pid, members] of pairMembers) {
    if (members.length !== 2) continue;
    const [ra, rb] = members;
    const ia = byRootId.get(Number(ra.id));
    const ib = byRootId.get(Number(rb.id));
    if (!ia || !ib) continue;
    const joint = Math.min(ia.remaining, ib.remaining);
    if (joint <= 0) continue;
    const sa = ra.short_name || ra.subject_name || 'Предмет';
    const sb = rb.short_name || rb.subject_name || 'Предмет';
    items.push({
      key: `pair:${pid}`,
      isPair: true,
      pairId: pid,
      rootLoad: ra,
      pairPartners: [
        { rootLoad: ra, autoRoomId: roomProfileFor(ra) },
        { rootLoad: rb, autoRoomId: roomProfileFor(rb) },
      ],
      subjectName: `${sa} / ${sb} (пара)`,
      pairSubjects: [sa, sb],
      color: '',
      remaining: joint,
      pairMode: undefined,
      compKey: '',
      teacherSummary: `${ra.teacher_name || 'учитель не назначен'} / ${rb.teacher_name || 'учитель не назначен'}`,
      roomSummary: `${(ra.short_name) ? '' : ''}`,
    });
  }

  return items.sort((a, b) => b.remaining - a.remaining || a.subjectName.localeCompare(b.subjectName, 'ru'));
}

function classLessonMax(cls, cfg) {
  const isShift2 = Number(cls.shift) === 2 && cfg.hasShift2;
  const perShift = isShift2 ? parseInt(cls.max_lessons_2, 10) : parseInt(cls.max_lessons_1, 10);
  if (!isNaN(perShift) && perShift > 0) return perShift;
  const legacy = parseInt(cls.max_lessons_per_day, 10);
  if (!isNaN(legacy) && legacy > 0) return legacy;
  return isShift2 ? cfg.max2 : cfg.max1;
}
function physSlotForRow(cls, cfg, row) {
  // Ф4: «строка N -> физический слот» для 2-й смены работает по стыку shift2_start,
  // даже если школа не ведёт max_lessons_2 (cfg.hasShift2 может быть false при заданном стыке).
  return (Number(cls.shift) === 2 && cfg.shift2Start != null) ? cfg.shift2Start + row - 1 : row;
}
// Ф4: подпись строки сетки по физическому слоту: стыковые «7|1»/«8|2», иначе просто номер слота.
function schedPhysSlotLabel(cfg, physSlot) {
  if (cfg.shift2Start != null && physSlot >= cfg.shift2Start) {
    const s2 = physSlot - cfg.shift2Start + 1;
    const s1 = (physSlot <= cfg.max1) ? physSlot : null;
    return s1 != null ? `${s1}|${s2}` : String(s2);
  }
  return String(physSlot);
}
function visibleClassOrder(visibleClasses, shiftView) {
  return [...(visibleClasses || [])]
    .filter(c => shiftView === '2' ? Number(c.shift) === 2 : shiftView === '1' ? Number(c.shift) !== 2 : true)
    .sort((a, b) => (Number(a.shift) === 2) - (Number(b.shift) === 2) || Number(a.grade) - Number(b.grade) || String(a.label).localeCompare(String(b.label), 'ru'));
}

let __schedUnavailMap = new Map();
function schedUnavailKey(cid, day, slot) { return `${Number(cid)}:${Number(day)}:${Number(slot)}`; }
function schedSlotIsUnavail(cid, day, slot) { return __schedUnavailMap.has(schedUnavailKey(cid, day, slot)); }
// К6: прямой (без карты) признак пометки «класс недоступен» из актуального состояния.
function schedSlotUnavailNow(cid, day, slot) {
  return (__schedState?.class_unavailability || []).some(u => Number(u.class_id) === Number(cid) && Number(u.day) === Number(day) && Number(u.lesson_no) === Number(slot));
}
// К6: (не)доступность класса в день+слот; spread — «Распространить на параллель».
async function schedToggleClassUnavail(cid, day, slot, set, spread) {
  const api = await waitForApi();
  if (!api || typeof api.set_class_unavailability !== 'function') { showSchedToast('API недоступно'); return null; }
  try { return await api.set_class_unavailability(Number(cid), Number(day), Number(slot), !!set, '', !!spread); }
  catch (e) { showSchedToast('Ошибка: ' + (e && e.message ? e.message : 'сбой')); return null; }
}
// К6: блок поповера для пустой/занятой клетки: пометка «Не давать уроки» / снятие «Разрешить».
function schedUnavailBlockHtml(cid, day, slot) {
  const t = `${Number(cid)}:${Number(day)}:${Number(slot)}`;
  if (schedSlotUnavailNow(cid, day, slot)) {
    return `<div class="ov-pm-row" style="margin-top:6px;border-top:1px solid #e2e8f0;padding-top:5px;">
      <button type="button" class="btn-mini" data-sched-unavail-clear="1" data-cid="${Number(cid)}" data-day="${Number(day)}" data-slot="${Number(slot)}" style="width:100%">Разрешить</button>
    </div>`;
  }
  return `<div class="ov-pm-row" style="margin-top:6px;border-top:1px solid #e2e8f0;padding-top:5px;">
    <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:#334155;margin-bottom:4px;cursor:pointer;">
      <input type="checkbox" data-sched-unavail-spread-box="${esc(t)}" style="margin:0;"> <span>Распространить на параллель</span>
    </label>
    <button type="button" class="btn-mini" data-sched-unavail-set="1" data-cid="${Number(cid)}" data-day="${Number(day)}" data-slot="${Number(slot)}" style="width:100%">Не давать уроки</button>
  </div>`;
}
function classUnavailCount(cid) {
  return (__schedState?.class_unavailability || []).filter(u => Number(u.class_id) === Number(cid)).length;
}
function classUnavailSummaryText(cid, cfg) {
  const entries = (__schedState?.class_unavailability || []).filter(u => Number(u.class_id) === Number(cid));
  if (!entries.length) return '';
  const parts = entries.map(u => {
    const d = (cfg.days && cfg.days[Number(u.day) - 1]) || String(u.day);
    return `${d} ${Number(u.lesson_no)}`;
  });
  return `Недоступные слоты (К6): ${parts.join(', ')}`;
}
function buildSchedUnavailMap(state) {
  const m = new Map();
  for (const u of (state && state.class_unavailability) || []) {
    if (u.class_id != null && u.day != null && u.lesson_no != null && Number(u.lesson_no) >= 1) {
      m.set(schedUnavailKey(u.class_id, u.day, u.lesson_no), true);
    }
  }
  return m;
}

function canPlacePairAt(cls, day, slot, cfg, classLessons, classLoads) {
  const shiftSlots = Array.from(getClassShiftSlotSet(cls, cfg)).sort((a, b) => a - b);
  const idx = shiftSlots.indexOf(Number(slot));
  if (idx === -1) return { ok: false, reason: 'слот вне смены класса' };
  if (idx === shiftSlots.length - 1) {
    return { ok: false, reason: 'последний урок смены — двойки нет' };
  }
  const secondSlot = shiftSlots[idx + 1];
  if (Number(secondSlot) !== Number(slot) + 1) {
    return { ok: false, reason: 'стык смен — двойка запрещена' };
  }

  const loadById = new Map((classLoads || []).map(l => [Number(l.id), l]));
  const occupied = (classLessons || []).filter(
    ls => Number(ls.day) === Number(day) && (Number(ls.slot) === Number(slot) || Number(ls.slot) === Number(secondSlot))
  );
  if (occupied.length) {
    const first = occupied[0];
    const firstLd = loadById.get(Number(first.load_id)) || {};
    const firstName = firstLd.short_name || firstLd.subject_name || 'урок';
    const names = occupied.map(ls => {
      const ld = loadById.get(Number(ls.load_id)) || {};
      return `${ld.short_name || ld.subject_name || 'урок'} (слот ${ls.slot})`;
    });
    return { ok: false, reason: `слот занят: ${names.join(', ')}`, blockedSlot: Number(first.slot), blockedName: firstName };
  }

  return { ok: true, secondSlot };
}

async function placeBasketItem(itemKey, asPair, targetOverride = null) {
  const target = targetOverride || __schedPlacementTarget || __schedSelectedCell;
  if (!target) {
    showSchedToast('Сначала кликните по пустой ячейке в сетке');
    return;
  }

  const classes = __schedState?.classes || [];
  const cls = classes.find(c => Number(c.id) === Number(target.classId));
  if (!cls) return;

  const cfg = readSchoolSettings();
  const cid = Number(cls.id);
  const classLoads = (__schedState?.loads || []).filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = (__schedState?.lessons || []).filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const basket = buildClassBasketItems(classLoads, classLessons);
  const item = basket.find(x => x.key === itemKey);
  if (!item) return;

  const slotsToFill = [Number(target.slot)];
  if (asPair) {
    if (item.remaining < 2) {
      showSchedToast(`Двойка требует 2 ч, осталось ${item.remaining}`);
      return;
    }
    const pairCheck = canPlacePairAt(cls, target.day, target.slot, cfg, classLessons, classLoads);
    if (!pairCheck.ok) {
      showSchedToast(`Постановка двойкой недоступна: ${pairCheck.reason}`);
      return;
    }
    slotsToFill.push(Number(pairCheck.secondSlot));
  }

  const roomsMap = new Map((__schedState?.rooms || []).map(r => [Number(r.id), r.name]));
  const newEntries = [];

  for (const sl of slotsToFill) {
      if (!item.isSplit && !item.isPair) {
        newEntries.push({
          load_id: Number(item.rootLoad.id),
          day: Number(target.day),
          slot: sl,
          room_id: item.autoRoomId,
          room_name: item.autoRoomId != null ? (roomsMap.get(item.autoRoomId) || '') : '',
        });
      } else if (item.isPair) {
        // Д1.2: совместная постановка — уроки ОБЕИХ нагрузок пары в ОДИН физический слот.
        for (const p of item.pairPartners) {
          newEntries.push({
            load_id: Number(p.rootLoad.id),
            day: Number(target.day),
            slot: sl,
            room_id: p.autoRoomId,
            room_name: p.autoRoomId != null ? (roomsMap.get(p.autoRoomId) || '') : '',
          });
        }
      } else {
        for (const h of item.halvesMeta) {
          newEntries.push({
            load_id: Number(h.loadId),
            day: Number(target.day),
            slot: sl,
            room_id: h.roomId,
            room_name: h.roomId != null ? (roomsMap.get(h.roomId) || '') : '',
          });
        }
      }
    }

  for (const sl of slotsToFill) {
    const leg = schedSlotMultiLegal(cid, Number(target.day), sl, newEntries);
    if (!leg.ok) { showSchedToast('Нельзя поставить: ' + leg.reason); return; }
  }

  pushSchedUndoSnapshot();

  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') {
    showSchedToast('Метод set_class_lessons недоступен');
    return;
  }

  const otherClassLessons = (__schedState?.lessons || []).filter(ls => !schedLessonBelongsToClass(ls, cid, loadIds));
  const mergedClassLessons = [...classLessons, ...newEntries];
  const res = await api.set_class_lessons(cid, mergedClassLessons);
  if (!res || res.ok === false) {
    showSchedToast(res?.error || 'Не удалось сохранить расписание');
    return;
  }

  __schedFreeSlots = [];
  __schedPlacementTarget = null;
  __schedState.lessons = [...otherClassLessons, ...mergedClassLessons];
  // Ф3: сетка рендерится из БД (источник правды), а не из накопленных событий в памяти.
  await reloadSchedState(cid);
  __schedPlacementTarget = null;
  showSchedToast(`Поставлено: ${item.subjectName}${asPair ? ' (двойкой)' : ''}`);
  renderScheduleView();
}

function formatTwoLineCell(entries, loadById, opts) {
  const classView = !!(opts && opts.classView);
  const lines = entries.map(ls => {
    const isOff = ls.load_id == null;
    const ld = isOff ? {} : (loadById.get(Number(ls.load_id)) || {});
    const subj = (isOff && (ls.lesson_title || '')) ? ls.lesson_title : (ld.short_name || ld.subject_name || 'Урок');
    const teacherRaw = String(isOff ? (ls.lesson_teacher || '') : (ld.teacher_name || '')).trim();
    const surname = teacherRaw ? teacherRaw.split(/\s+/)[0] : '';
    const room = String(ls.room_name || '').trim();
    const roomId = ls.room_id != null ? Number(ls.room_id) : null;
    const parentId = ld.parent_load_id != null ? Number(ld.parent_load_id) : null;
    const rootId = parentId != null ? parentId : (isOff ? null : Number(ls.load_id));
    const secondLine = [surname, room].filter(Boolean).join(' · ');
    return { subj, room, roomId, loadId: ls.load_id != null ? Number(ls.load_id) : null, surname, teacher: teacherRaw, rootId, secondLine, offplan: isOff };
  });

  const anyOff = lines.some(x => x.offplan);

  // Д2: соло-случай «пары предметов» — урок нагрузки из пары стоит в слоте БЕЗ напарника.
  // Не блокируем (бог битвы), просто помечаем в ячейке мелко «занята полгруппы».
  const loadsArr2 = Array.from(loadById.values());
  const cellLoadIds2 = new Set(lines.map(x => x.loadId != null ? Number(x.loadId) : null).filter(Boolean));
  const partnerOf2 = (lid) => { const ld = loadById.get(lid); if (!ld || ld.pair_id == null) return null; const o = loadsArr2.find(x => x !== ld && Number(x.pair_id) === Number(ld.pair_id)); return o ? Number(o.id) : null; };
  const soloPairMark = lines.some(x => { if (x.loadId == null) return false; const p = partnerOf2(x.loadId); return p != null && !cellLoadIds2.has(p); });
  const soloMarkHtml = soloPairMark ? '<span style="font-size:10px;color:#b45309"> · занята полгруппы</span>' : '';

  // B11: если в ячейке несколько записей одного предмета (половины одного деления),
  // предмет показываем ОДИН раз («Английский», не «Английский/Английский»).
  const subjsArr = lines.map(x => x.subj);
  const sameSubj = lines.length >= 2 && new Set(subjsArr).size === 1;
  const subjText = lines.length >= 2
    ? (sameSubj ? subjsArr[0] : subjsArr.slice(0, 2).join('/') + (lines.length > 2 ? ' +' + (lines.length - 2) : ''))
    : subjsArr[0];
  const roomsArr = [...new Set(lines.map(x => x.room).filter(Boolean))];
  const roomsText = roomsArr.join(' / ');
  const teachersArr = [...new Set(lines.map(x => x.surname).filter(Boolean))];
  const teachersText = teachersArr.join(' / ');
  const titleParts = [subjText];
  if (roomsText) titleParts.push(roomsText);
  if (teachersText) titleParts.push(teachersText);
  if (soloPairMark) titleParts.push('занята полгруппы');
  const titleText = titleParts.join(' — ');

  const soloMarkText = soloPairMark ? ' · занята полгруппы' : '';

  // B15: подпись кабинета существует в ДВУХ формах, не путаем их:
  //  - line2 / line2text — ЧИСТЫЙ ТЕКСТ «Предмет Кабинет» (+ «· занята полгруппы» текстом) для
  //    title/data-атрибутов, списков, меню постановки, причин конфликтов, личных видов;
  //  - soloHtml — ЖИВАЯ разметка метки «занята полгруппы», вставляется ТОЛЬКО в innerHTML ячейки
  //    сетки (ниже), кабинет там экранируется на месте вставки. HTML-форма никогда не уходит в текст.
  if (classView) {
    // Вид «Класс»: предмет строкой, кабинет(ы) — мелкой строкой под ним (или без второй строки).
    const textLine2 = roomsText + soloMarkText;
    return { line1: subjText, line2: textLine2, line2text: textLine2, soloHtml: soloMarkHtml, subj: subjText, rooms: roomsText, title: titleText, offplan: anyOff };
  }

  // Вид «Школа» и прочие: предмет (дедуплицированный) + кабинет в одной строке (правый край).
  const schoolLine2 = lines.length === 1
    ? (lines[0].secondLine || '—')
    : lines.slice(0, 2).map(x => x.secondLine || '—').join(' / ');
  const textLine2 = schoolLine2 + soloMarkText;
  return { line1: subjText, line2: textLine2, line2text: textLine2, soloHtml: soloMarkHtml, subj: subjText, rooms: roomsText, title: titleText, offplan: anyOff };
}

function countVisibleLegend(visibleClasses, allLoads, allLessons) {
  // B20: единый прогон проверок для ВСЕХ классов сразу, чтобы чипы в любом виде (Класс/Школа/Нагрузка) читали один источник __schedCellIssues без отдельного пересчёта.
  const allClasses = (__schedState && __schedState.classes) || visibleClasses;
  const diag = evaluateScheduleDiagnostics(allClasses, allLoads, allLessons);
  __schedCellIssues = diag.cellIssues || new Map();
  window.__schedCellIssues = __schedCellIssues;
  // легенда — счётчики только по видимым классам из той же карты
  const visibleClassIds = new Set((visibleClasses || []).map(c => Number(c.id)));
  let conflictCells = 0, clarifyCells = 0;
  for (const [key, bucket] of (__schedCellIssues || new Map())) {
    const cid = Number((key + '').split(':')[0]);
    if (!visibleClassIds.has(cid)) continue;
    const b = bucket || {};
    if ((b.conflicts || []).length > 0) conflictCells += 1;
    else if ((b.clarifies || []).length > 0) clarifyCells += 1;
  }
  const visibleLoadIds = new Set(
    (allLoads || []).filter(l => visibleClassIds.has(Number(l.class_id))).map(l => Number(l.id))
  );
  const totalPlaced = (allLessons || []).filter(ls => visibleLoadIds.has(Number(ls.load_id))).length;
  return {
    totalPlaced,
    canPlace: Math.max(0, totalPlaced - conflictCells - clarifyCells),
    clarify: clarifyCells,
    conflict: conflictCells,
  };
}

function openClassScheduleView(classId) {
  __schedClassId = Number(classId);
  __schedViewMode = 'class';
  // У4: открытие вида класса закрывает меню ячейки из предыдущего вида.
  closeSchedCellMenu();
  renderScheduleView();
}

function positionPopoverNearCell(pop, classId, day, slot, evt) {
  const cellEl = document.querySelector(`.ov-cell[data-class-id="${classId}"][data-day="${day}"][data-slot="${slot}"]`) || document.querySelector('.ov-cell.is-selected');
  pop.style.position = 'fixed';
  pop.style.zIndex = '9999';
  pop.style.width = 'max-content';
  pop.style.maxWidth = '240px';
  pop.style.visibility = 'hidden';
  pop.style.display = 'block';
  const lc = window.__schedLastClick || evt;
  const iw = (typeof window !== 'undefined' && window.innerWidth) || 10000;
  const ih = (typeof window !== 'undefined' && window.innerHeight) || 10000;
  function offscreen(rect) { return rect.left < 0 || rect.top < 0 || rect.right > iw || rect.bottom > ih; }
  if (!cellEl || (lc && lc.clientX != null && offscreen(cellEl.getBoundingClientRect()))) {
    const px = (lc && lc.clientX != null) ? lc.clientX + 14 : 12;
    const py = (lc && lc.clientY != null) ? lc.clientY + 14 : 12;
    pop.style.left = px + 'px';
    pop.style.top = py + 'px';
    pop.style.visibility = 'visible';
    return;
  }
  const r = cellEl.getBoundingClientRect(), pr = pop.getBoundingClientRect();
  const gap = 3, pad = 6;
  let left = r.right + gap;
  if (left + pr.width > window.innerWidth - pad) left = r.left - pr.width - gap;
  if (left < pad) left = pad;
  let top = r.top;
  if (top + pr.height > window.innerHeight - pad) top = window.innerHeight - pr.height - pad;
  if (top < pad) top = pad;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
  pop.style.visibility = 'visible';
}

function syncFloatingPlacementPopover() {
  let pop = document.getElementById('schedPlacementPopover');

  // Контекстное окошко показываем в обоих видах (один код клеток)
  if (!__schedPlacementTarget || !__schedState) {
    if (pop) pop.remove();
    return;
  }

  const classes = __schedState.classes || [];
  const cls = classes.find(c => Number(c.id) === Number(__schedPlacementTarget.classId));
  if (!cls) {
    if (pop) pop.remove();
    return;
  }

  const cid = Number(cls.id);
  const cellEl = document.querySelector(
    `.ov-cell[data-class-id="${cid}"][data-day="${Number(__schedPlacementTarget.day)}"][data-slot="${Number(__schedPlacementTarget.slot)}"]`
  );
  if (!cellEl) {
    if (pop) pop.remove();
    return;
  }

  const cfg = readSchoolSettings();
  const allLoads = __schedState.loads || [];
  const allLessons = __schedState.lessons || [];
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const basket = buildClassBasketItems(classLoads, classLessons);
  const pairCheck = canPlacePairAt(cls, __schedPlacementTarget.day, __schedPlacementTarget.slot, cfg, classLessons, classLoads);
  const dayLabel = cfg.days[Number(__schedPlacementTarget.day) - 1] || `День ${__schedPlacementTarget.day}`;

  // «Бог битвы»: постановку не блокируем, но пункты с конфликтом (учитель/кабинет занят,
  // педагог недоступен по справочникам) показываем НИЖЕ неконфликтных пунктов меню.
    const rowsData = basket.map(it => {
    const conflictTexts = schedPlacementConflictTexts(it, cls, __schedPlacementTarget.day, __schedPlacementTarget.slot);
    const offTexts = schedTeacherOffTexts(it, cls, __schedPlacementTarget.day, __schedPlacementTarget.slot);
    // «Слот занят» для одиночки: класс уже стоит урок в целевом слоте (честная красная причина).
    const occHere = (classLessons || []).filter(ls => Number(ls.day) === Number(__schedPlacementTarget.day) && Number(ls.slot) === Number(__schedPlacementTarget.slot));
    const occNames = occHere.map(ls => { const ld = (classLoads || []).find(l => Number(l.id) === Number(ls.load_id)) || {}; return ld.short_name || ld.subject_name || 'урок'; });
    const occTexts = occNames.length ? [`слот занят: ${occNames.join(', ')}`] : [];
    const singleTexts = [...conflictTexts, ...offTexts, ...occTexts];
    const singleReason = singleTexts.length ? singleTexts.join(' · ') : '';
    const requiredPair = it.pairMode === 2;
    const isPairItem = !!it.isPair;
    const canPair = it.remaining >= 2 && pairCheck.ok; // поведение «×2» не трогаем: disabled как раньше
    const pairModeBlock = it.pairMode === 1; // «нельзя сдваивать» — двойки предмету не нужны, «×2» гасим всегда
    const mechReason = canPair ? '' : getPairAvailabilityReason(it, pairCheck, cls, __schedPlacementTarget.day, __schedPlacementTarget.slot, cfg, classLessons, classLoads);
    // В19: жёлтая метка ТОЛЬКО когда двойка ОБЯЗАТЕЛЬНА (pair_mode=2) и её сейчас не поставить.
    // «можно» (0) — двойка разрешена, но не обязательна: невозможность её поставить особое выделение не красит (зелёная, если одиночку можно).
    // «нельзя» (1) — двойки не нужны: невозможность их поставить метку не красит (зелёная, если одиночку можно).
    const pairProblem = requiredPair && !canPair;
    const pairBtnDisabled = pairModeBlock || !canPair; // «нельзя» — «×2» погашена всегда; «можно»/«обязательно» — как раньше (по canPair)
    const pairReason = pairModeBlock
      ? 'предмет не бывает двоек'
      : (it.pairMode === 2 && !canPair ? 'двойка обязательна, но ' + mechReason : mechReason);
    const pairCls = requiredPair ? 'ov-pm-x2 is-pair-priority' : 'ov-pm-x2';
    // В19: зелёный — одиночку можно (двойки не обязательны или ставятся); жёлтый — двойка ОБЯЗАТЕЛЬНА, но её не поставить; красный — одиночку нельзя.
    const statusColor = singleTexts.length ? '#dc2626' : (pairProblem ? '#f59e0b' : '#16a34a');
    return { it, conflictTexts, offTexts, singleTexts, singleReason, pairReason, mechReason, canPair, pairModeBlock, requiredPair, isPairItem, pairCls, pairBtnDisabled, statusColor, hasIssue: conflictTexts.length > 0 || offTexts.length > 0 };
  });
  rowsData.sort((a, b) => {
    if (a.hasIssue !== b.hasIssue) return a.hasIssue ? 1 : -1;
    return b.it.remaining - a.it.remaining || String(a.it.subjectName).localeCompare(String(b.it.subjectName), 'ru');
  });

  const rowsHtml = rowsData.length
    ? rowsData.map(({ it, singleReason, statusColor, pairReason, pairBtnDisabled, pairCls }) => {
        return `
          <div class="ov-pm-block">
            <div class="ov-pm-row">
              <button type="button" class="ov-pm-subj-btn" data-place-key="${esc(it.key)}" data-place-pair="0" title="${esc(singleReason || 'Поставить: ' + it.subjectName)}"
                <span class="ov-pm-dot" style="background:${esc(statusColor)}; border:1px solid rgba(15,23,42,.35)"></span>
                <span class="ov-pm-name">${esc(it.subjectName)}</span>
                <span class="ov-pm-rem">${it.remaining}ч</span>
              </button>
              <button
                type="button"
                class="${pairCls}"
                data-place-key="${esc(it.key)}"
                data-place-pair="1"
                title="${esc(pairReason || 'Поставить двойкой')}"
                ${pairBtnDisabled ? 'disabled' : ''}
              >х2</button>
            </div>
          </div>
        `;
      }).join('')
    : `<div class="ov-pm-empty">Нет часов</div>`;

  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'schedPlacementPopover';
    pop.className = 'ov-place-popover';
    document.body.appendChild(pop);
  }

  pop.innerHTML = `
    <div class="ov-pm-head">
      <span><strong>${esc(cls.label)}</strong> · ${esc(dayLabel)}, ${esc(__schedPlacementTarget.slot)}</span>
      <button type="button" class="ov-pm-close" id="closePlacementPopoverBtn" title="Закрыть">✕</button>
    </div>
    <div class="ov-pm-list">${rowsHtml}</div>
    <div class="ov-pm-statusline" id="schedPmReason" style="min-height:14px;font-size:11px;color:#64748b;padding:2px 2px 0;"></div>
      ${schedUnavailBlockHtml(cid, Number(__schedPlacementTarget.day), Number(__schedPlacementTarget.slot))}
      <div class="ov-pm-row" style="margin-top:4px;border-top:1px solid #e2e8f0;padding-top:5px;">
        <button type="button" class="btn-mini" data-arbitrary-open="1" style="width:100%">Другой урок…</button>
      </div>
  `;

  // Позиционирование — общий хелпер: вплотную справа от выбранной ячейки (оба вида)
  positionPopoverNearCell(pop, Number(cls.id), Number(__schedPlacementTarget.day), Number(__schedPlacementTarget.slot));

  const closeBtn = document.getElementById('closePlacementPopoverBtn');
  if (closeBtn) {
    closeBtn.onclick = () => {
      __schedPlacementTarget = null;
      syncFloatingPlacementPopover();
    };
  }

  pop.querySelectorAll('[data-place-key][data-place-pair]').forEach(btn => {
    if (btn.disabled) return;
    btn.onclick = async () => {
      await placeBasketItem(btn.dataset.placeKey, btn.dataset.placePair === '1');
    };
  });
  // К6: пометка/снятие «класс недоступен в слот» из поповера постановки.
  pop.querySelectorAll('[data-sched-unavail-set]').forEach(b => {
    b.onclick = async () => {
      const t = __schedPlacementTarget; if (!t) return;
      const spreadBox = pop.querySelector('[data-sched-unavail-spread-box]');
      const res = await schedToggleClassUnavail(Number(t.classId), Number(t.day), Number(t.slot), true, !!spreadBox && spreadBox.checked);
      if (res && res.ok) {
        await reloadSchedState(Number(t.classId));
        renderScheduleView();
        syncFloatingPlacementPopover();
        const d = (readSchoolSettings().days || [])[Number(t.day) - 1] || String(t.day);
        showSchedToast(spreadBox && spreadBox.checked ? `К6: слот помечен у параллели (${d}, слот ${t.slot})` : `К6: класс не даёт урок (${d}, слот ${t.slot})`);
      } else { showSchedToast((res && res.error) || 'Не удалось пометить слот'); }
    };
  });
  pop.querySelectorAll('[data-sched-unavail-clear]').forEach(b => {
    b.onclick = async () => {
      const res = await schedToggleClassUnavail(Number(b.dataset.cid), Number(b.dataset.day), Number(b.dataset.slot), false, false);
      if (res && res.ok) {
        await reloadSchedState(Number(b.dataset.cid));
        renderScheduleView();
        syncFloatingPlacementPopover();
        showSchedToast('К6: слот снова доступен');
      } else { showSchedToast((res && res.error) || 'Не удалось снять пометку'); }
    };
  });

  // В17: одна строка-причина внизу меню (фолбэк тултипов) + «Показать свободные варианты» при конфликте.
  // Пункты не блокируются (бог битвы): это только подсказка. Наведение на пункт = причина одиночки,
  // наведение на «×2» = честная причина двойки.
  pop.__pmRows = rowsData;
  const pmReasonLine = document.getElementById('schedPmReason');
  const pmFreeBtn = (key, asPair) => `<button type="button" class="btn-mini" data-show-free="${esc(key)}" data-show-pair="${asPair ? 1 : 0}" style="margin-left:6px;">Показать свободные варианты</button>`;
  const pmSetReason = html => { if (pmReasonLine) pmReasonLine.innerHTML = html || ''; };
  if (!pop.__pmReasonBound) {
    pop.__pmReasonBound = true;
    pop.addEventListener('mouseover', e => {
      if (e.target.closest('#schedPmReason')) return;
      const rows = pop.__pmRows || [];
      const subj = e.target.closest('.ov-pm-subj-btn');
      if (subj) {
        const d = rows.find(r => r.it.key === subj.dataset.placeKey);
        if (!d) { pmSetReason(''); return; }
        pmSetReason(`<span style="color:${d.statusColor}">${esc(d.singleReason || 'Поставить: ' + d.it.subjectName)}</span>${d.conflictTexts.length ? pmFreeBtn(d.it.key, false) : ''}`);
        return;
      }
      const x2 = e.target.closest('.ov-pm-x2');
      if (x2) {
        const d = rows.find(r => r.it.key === x2.dataset.placeKey);
        if (!d) { pmSetReason(''); return; }
        pmSetReason(`<span>${esc(d.pairReason || 'Поставить двойкой')}</span>${d.pairReason ? pmFreeBtn(d.it.key, true) : ''}`);
        return;
      }
      pmSetReason('');
    });
    pop.addEventListener('mouseleave', () => pmSetReason(''));
  }
}

function renderBasketPanel(classes, allLoads, allLessons) {
  const cls = classes.find(c => Number(c.id) === Number(__schedClassId)) || classes[0];
  if (!cls) return '';
  const cid = Number(cls.id);
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const items = buildClassBasketItems(classLoads, classLessons);

  const cardsHtml = items.length
    ? items.map(it => {
        const splitBadge = it.isSplit
          ? (it.subjectsDiffer
              ? `<div class="ov-bcard-sub">делится: ${esc(it.subjectName)}, ${esc(it.teacherSummary)}</div>`
              : `<div class="ov-bcard-sub">делится, состав ${esc(it.compKey)}</div>`)
          : '';
        const teacherUnresolved = it.homeroomUnresolved
          || (it.halvesMeta && it.halvesMeta.some(h => h.homeroomUnresolved));
        const teacherHtml = it.isSplit
          ? `<div class="ov-bcard-line">${esc(it.teacherSummary)}</div>`
          : (teacherUnresolved
              ? `<div class="ov-bcard-line is-err">назначь классрука класса</div>`
              : (it.teacherName
                ? `<div class="ov-bcard-line">${esc(it.teacherName)}</div>`
                : `<div class="ov-bcard-line is-muted">учитель не назначен</div>`));
        const roomHtml = it.isSplit
          ? `<div class="ov-bcard-line">кабинет: ${esc(it.roomSummary)}</div>`
          : `<div class="ov-bcard-line ${it.autoRoomId == null ? 'is-muted' : ''}">кабинет: ${esc(it.roomLabel)}</div>`;
        const remText = (it.isSplit && it.subjectsDiffer && Array.isArray(it.perSubjectRemaining) && it.perSubjectRemaining.length)
          ? it.perSubjectRemaining.map(p => `${esc(p.name)} ${p.remaining}ч`).join(' · ')
          : (it.isSplit ? `${it.remaining} ч. (общ.)` : `${it.remaining} ч`);

        return `
          <div class="ov-bcard" data-basket-key="${esc(it.key)}" style="border-left:4px solid #94a3b8;">
            <div class="ov-bcard-top">
              <strong>${esc(it.subjectName)}</strong>
              <span class="ov-bcard-rem">${remText}</span>
            </div>
            ${splitBadge}
            ${teacherHtml}
            ${roomHtml}
          </div>
        `;
      }).join('')
    : `<div class="msg-muted">Нет нерасставленных часов для ${esc(cls.label)}.</div>`;

  return `
    <div class="ov-basket ${__schedBasketCollapsed ? 'is-collapsed' : ''}" id="schedBasketPanel">
      <div class="ov-basket-head" id="toggleBasketBtn">
        <span>Корзина часов — <strong>${esc(cls.label)}</strong> (${items.length})</span>
        <span class="class-meta">${__schedBasketCollapsed ? 'Развернуть ▾' : 'Свернуть ▴'}</span>
      </div>
      ${__schedBasketCollapsed ? '' : `<div class="ov-basket-grid">${cardsHtml}</div>`}
    </div>
  `;
}

// У5: ФИО классрука класса — резолвнутое (единая точка: classes[].homeroom_teacher_name из
// get_classes JOIN classes↔teachers). У класса без классрука — прочерк «—». Без слова «Кл.рук.».
function schedHomeroomName(c) {
  const raw = (c && c.homeroom_teacher_name) ? String(c.homeroom_teacher_name) : '';
  const name = raw.trim();
  if (!name || name.toLowerCase().indexOf('класс.рук') !== -1) return '—';
  return name;
}
function schedHomeroomFooterHtml(classes) {
  if (!classes || !classes.length) return '';
  const cells = classes.map(c => {
    const full = schedHomeroomName(c);
    const parts = full.split(/\s+/).filter(Boolean);
    // «—» уже отдано schedHomeroomName для пустого/маркера — фамилию не разбираем.
    if (full === '—') return `<td class="ov-cell ov-homeroom-cell" title="Классный руководитель не назначен">—</td>`;
    const surname = parts[0] || '';
    const rest = parts.slice(1).join(' ');
    const text = `<strong>${esc(surname)}</strong>${rest ? ' ' + esc(rest) : ''}`;
    return `<td class="ov-cell ov-homeroom-cell" title="${esc(full)}">${text}</td>`;
  }).join('');
  return `<tfoot class="ov-homeroom-foot"><tr><th class="ov-corner-day"></th><th class="ov-corner-num"></th>${cells}</tr></tfoot>`;
}

function renderMatrixGrid(visibleClasses, allLoads, allLessons, cfg) {
  if (!visibleClasses.length) {
    return `<div class="empty-box">В выбранной группе параллелей нет классов.</div>`;
  }
  if (window.__uiDebug) console.log('[ui] renderMatrixGrid classes=%d shiftView=%s', visibleClasses.length, __schedShiftView);

  const orderedVisible = visibleClassOrder(visibleClasses, __schedShiftView || 'both');
  const firstShift2Idx = orderedVisible.findIndex(c => Number(c.shift) === 2);

  const classContexts = orderedVisible.map(cls => {
    const cid = Number(cls.id);
    const cLoads = allLoads.filter(l => Number(l.class_id) === cid);
    const loadById = new Map(cLoads.map(l => [Number(l.id), l]));
    const loadIds = new Set(cLoads.map(l => Number(l.id)));
    const cellMap = new Map();

    for (const ls of allLessons) {
      if (!schedLessonBelongsToClass(ls, cid, loadIds)) continue;
      const key = `${Number(ls.day)}:${Number(ls.slot)}`;
      if (!cellMap.has(key)) cellMap.set(key, []);
      cellMap.get(key).push(ls);
    }

    return {
      cid,
      cls,
      lessonMax: classLessonMax(cls, cfg),
      loadById,
      cellMap,
    };
  });

  const dayMaxRow = Math.max(1, ...classContexts.map(ctx => ctx.lessonMax));

  const classHeadersHtml = orderedVisible
    .map((c, cIdx) => {
      const isCurrent = Number(c.id) === Number(__schedClassId);
      const isDividerCol = cIdx === firstShift2Idx && orderedVisible.some(x => Number(x.shift) !== 2);
      const k6n = classUnavailCount(c.id);
      const k6Badge = k6n > 0
        ? `<span class="ov-k6-badge" title="Недоступные слоты (К6): ${k6n} — клик по шапке откроет расписание класса">К6 · ${k6n}</span>` : '';
      return `
        <th
          class="ov-col-class ${isCurrent ? 'is-active-col' : ''}${isDividerCol ? ' is-shift-divider' : ''}"
          data-open-class-id="${Number(c.id)}"
          title="Открыть расписание класса ${esc(c.label)}"
          >${esc(c.label)}${Number(c.shift) === 2 ? ' <span class="ov-shift-badge" title="Класс 2-й смены (данные класса)">2 смена</span>' : ''}${k6Badge}</th>
      `;
    })
    .join('');

  const dayBodiesHtml = cfg.days.map((dayLabel, dayIdx) => {
    const dayNum = dayIdx + 1;
    const todayCls = getTodayDayIndex() === dayNum ? ' is-today-day' : '';
    const rowsHtml = [];

    const shiftRepCls = orderedVisible[0] || null; // в виде «1-я/2-я смена» все видимые классы одной смены → физ. слот строки одинаков
    for (let row = 1; row <= dayMaxRow; row++) {
      const rowStripeClass = row % 2 === 0 ? ' is-row-zebra' : '';
      // Ф4: фильтр вида смены СТРОГО по ФИЗИЧЕСКИМ слотам (стык shift2_start), без догадок про номера
      // уроков/строк и без gating по max_lessons_2/has_shift2 (школа может не вести max2 — стык задан, и хватит):
      //   «1-я смена» — физический слот строки < shift2_start (стык 7: шкала 1-6);
      //   «2-я смена» — физические слоты >= shift2_start (стык 7: 7|1, 8|2);
      //   «Обе» — без фильтра. Отображение/поиск уроков (physSlotForRow по классу) не трогаем.
      const physSlot = shiftRepCls ? physSlotForRow(shiftRepCls, cfg, row) : row;
      if (__schedShiftView === '1') {
        if (cfg.shift2Start != null && physSlot >= cfg.shift2Start) continue;
      }
      if (__schedShiftView === '2') {
        // Ф4: «2-я смена» — только слоты >= стыка, ЕСЛИ стык известен; если стык не задан (школа не ведёт
        // shift2_start), тело сетки молча не гасим — показываем строки как есть (бог битвы: не блокировать завуча).
        if (cfg.shift2Start != null && physSlot < cfg.shift2Start) continue;
      }
      if (window.__uiDebug) console.log('[ui] Ф4 row=%d physSlot=%d shiftView=%s keep', row, physSlot, __schedShiftView);

      const numCellHtml = `
        <th class="ov-col-num${rowStripeClass}${todayCls}">
          <span class="ov-num-val">${schedPhysSlotLabel(cfg, physSlot)}</span>
        </th>
      `;

      const cellsHtml = classContexts.map(ctx => {
        const isColActive = ctx.cid === Number(__schedClassId);
        const colCls = isColActive ? ' is-active-col' : '';
        const physSlot = physSlotForRow(ctx.cls, cfg, row);
        const beyondMax = row > ctx.lessonMax;

        if (beyondMax) {
          return `<td class="ov-cell is-out-row${rowStripeClass}${colCls}"></td>`;
        }

        const isSelected = !!(
          __schedSelectedCell &&
          Number(__schedSelectedCell.classId) === ctx.cid &&
          Number(__schedSelectedCell.day) === dayNum &&
          Number(__schedSelectedCell.slot) === physSlot
        );

        const list = ctx.cellMap.get(`${dayNum}:${physSlot}`) || [];
        const offplanCell = list.some(e => e.load_id == null);
        const selClass = isSelected ? ' is-selected' : '';
        const issueKey = `${ctx.cid}:${dayNum}:${physSlot}`;
        const issues = __schedCellIssues instanceof Map ? __schedCellIssues.get(issueKey) : null;
        const conflictCls = issues && issues.conflicts.length ? ' is-issue' : '';
        const clarifyCls = issues && issues.conflicts.length === 0 && (issues.clarifies.length || issues.windows.length) ? ' is-clarify' : '';
        const freeMatch = __schedFreeSlots.some(
          s => Number(s.classId) === ctx.cid && Number(s.day) === dayNum && Number(s.slot) === physSlot
        );
        const freeCls = freeMatch ? ' is-free-slot' : '';
        const freeColor = (freeMatch && (__schedFreeSlots.find(s => Number(s.classId) === ctx.cid && Number(s.day) === dayNum && Number(s.slot) === physSlot) || {}).color) || '';
        const issueTitle = issues
          ? issues.conflicts.concat(issues.clarifies).concat(issues.windows || []).map(esc).join(' | ')
          : '';
        const isUnavailHere = schedSlotIsUnavail(ctx.cid, dayNum, physSlot);
        const unavailCls = isUnavailHere ? ' is-unavail' : '';
        const unavailTitle = isUnavailHere ? 'Недоступен (К6) — ' : '';

        if (!list.length) {
          const emptyTitle = (isUnavailHere ? 'Недоступен (К6)' : '') + (issueTitle ? (isUnavailHere ? ' | ' + issueTitle : issueTitle) : '');
          return `
            <td
              class="ov-cell${rowStripeClass}${colCls}${selClass}${freeCls}${conflictCls}${clarifyCls}${unavailCls}"
              data-class-id="${ctx.cid}"
              data-day="${dayNum}"
              data-slot="${physSlot}"
              ${emptyTitle ? `title="${esc(emptyTitle)}"` : ''}
            ></td>
          `;
        }

        const formatted = formatTwoLineCell(list, ctx.loadById);
        const firstLoad = ctx.loadById.get(Number(list[0].load_id)) || {};
        const bgStyle = '';
        const titleFull = [isUnavailHere ? 'Недоступен (К6)' : null, offplanCell ? 'Вне плана' : null, formatted.title, issueTitle].filter(Boolean).join(' — ');

        return `
          <td
            class="ov-cell is-filled${rowStripeClass}${colCls}${selClass}${conflictCls}${clarifyCls}${freeCls}${offplanCell ? ' is-offplan' : ''}"
            data-class-id="${ctx.cid}"
            data-day="${dayNum}"
            data-slot="${physSlot}"
            style="${bgStyle}${freeColor ? ' outline:2px dashed ' + freeColor + ';outline-offset:-2px;' : ''}"
            title="${esc(titleFull)}"
          >
            <div class="ov-cell-line1" style="display:flex;justify-content:space-between;gap:4px;align-items:baseline;">
              <span>${esc(formatted.subj != null ? formatted.subj : formatted.line1)}</span>
              ${formatted.rooms ? `<span class="ov-cell-rooms" style="font-size:9.5px;color:#475569;white-space:nowrap;">${esc(formatted.rooms)}</span>` : ''}
            </div>
          </td>
        `;
      }).join('');

      rowsHtml.push(`<tr>${numCellHtml}${cellsHtml}</tr>`);
    }

    if (rowsHtml.length) {
      const dayCellHtml = `<th class="ov-col-day${todayCls}" rowspan="${rowsHtml.length}"><span>${esc(dayLabel)}</span></th>`;
      rowsHtml[0] = `<tr>${dayCellHtml}${rowsHtml[0].slice(4)}`;
    }

    return `<tbody class="ov-day-tbody${todayCls}">${rowsHtml.join('')}</tbody>`;
  }).join('');

  return `
    <div class="ov-scroll">
      <table class="ov-table">
        <thead>
          <tr>
            <th class="ov-corner-day"></th>
            <th class="ov-corner-num">№</th>
            ${classHeadersHtml}
          </tr>
        </thead>
        ${dayBodiesHtml}${schedHomeroomFooterHtml(orderedVisible)}
      </table>
    </div>
  `;
}

function personalIssueTag(rows) {
  if (!rows || !rows.length) return '  ';
  const ids = rows.map(function (r, i) { return r.rid != null ? 'r' + r.rid : 'n' + i; });
  return new Set(ids).size > 1 ? ' is-issue' : '  ';
}

function physDaySlots(cfg) {
  // Различные физические слоты одного дня: 1..max1 плюс слоты 2-й смены
  // shift2Start..shift2Start+max2-1 без задвоения стыковых слотов.
  const slots = [];
  for (let n = 1; n <= cfg.max1; n++) slots.push(n);
  if (cfg.hasShift2 && cfg.shift2Start != null && cfg.max2 > 0) {
    for (let n = cfg.shift2Start; n < cfg.shift2Start + cfg.max2; n++) {
      if (slots.indexOf(n) < 0) slots.push(n);
    }
  }
  return slots;
}

function personalWeekColModel(cfg, dayStart, dayCount) {
  const daysAll = cfg.days || [];
  const daysSliceLocal = (dayStart != null) ? daysAll.slice(dayStart, dayStart + (dayCount != null ? dayCount : daysAll.length)) : daysAll;
  const headerDayOffset = (dayStart != null) ? dayStart : 0;
  const daySlots = physDaySlots(cfg);
  const cols = [];
  for (let d = 0; d < daysSliceLocal.length; d++) {
    const dayNum = headerDayOffset + d + 1;
    for (const ps of daySlots) {
      let label, seam = false, s1 = null, s2 = null;
      if (cfg.hasShift2 && cfg.shift2Start != null && cfg.max2 > 0) {
        s1 = (ps <= cfg.max1) ? ps : null;
        s2 = (ps >= cfg.shift2Start) ? (ps - cfg.shift2Start + 1) : null;
        if (s1 != null && s2 != null) { label = s1 + '|' + s2; seam = true; }
        else if (s2 != null) { label = String(s2); }
        else { label = s1 != null ? String(s1) : ''; }
      } else {
        label = String(ps);
      }
      cols.push({ dayNum, physSlot: ps, label, seam, s1, s2, dayStart: ps === 1 });
    }
  }
  cols.forEach((c, i) => { c.colIdx = i; });
  return cols;
}

function personalWeekRowModel(kind, state) {
  const clsById = new Map((state.classes || []).map(c => [Number(c.id), c.label || (String(c.grade || '') + String(c.letter || ''))]));
  const loadsById = new Map((state.loads || []).map(l => [Number(l.id), l]));
  const roomNames = new Map((state.rooms || []).map(r => [Number(r.id), r.name || '']));
  const teachers = (state.teachers || []).map(t => ({ id: Number(t.id), name: t.name || 'учитель' }));
  const tRooms = new Map(teachers.map(t => {
    const ids = ((state.teacher_rooms && state.teacher_rooms[String(t.id)]) || []).map(Number);
    return [t.id, ids];
  }));
  const tRows = new Map(teachers.map(t => [t.id, new Map()]));
  const rRows = new Map((state.rooms || []).map(r => [Number(r.id), new Map()]));
  function tidOf(ls) {
    const ld = ls.load_id != null ? loadsById.get(Number(ls.load_id)) : null;
    if (ld && ld.teacher_id != null) return Number(ld.teacher_id);
    if (ls.load_id == null && ls.lesson_teacher) {
      const n = String(ls.lesson_teacher).trim().toLowerCase();
      const t = teachers.find(x => String(x.name || '').trim().toLowerCase() === n);
      return t ? t.id : null;
    }
    return null;
  }
  function clsOf(ls, ld) {
    const cid = ld ? Number(ld.class_id) : (ls.lesson_class_id != null ? Number(ls.lesson_class_id) : null);
    return cid != null ? (clsById.get(cid) || 'Класс') : 'Класс';
  }
  function subjOf(ls, ld) { return (ld && (ld.short_name || ld.subject_name)) || ls.lesson_title || 'Урок'; }
  function snOf(full) { const s = String(full || '').trim(); return s ? s.split(/\s+/)[0] : ''; }
  function rootIdOf(lid) {
    if (lid == null) return null;
    let cur = loadsById.get(Number(lid));
    let guard = 0;
    while (cur && cur.parent_load_id != null && guard < 12) { cur = loadsById.get(Number(cur.parent_load_id)); guard++; }
    return cur ? Number(cur.id) : Number(lid);
  }
  for (const ls of state.lessons || []) {
    const day = Number(ls.day), slot = Number(ls.slot);
    const key = day + ':' + slot;
    const tid = tidOf(ls);
    const ld = ls.load_id != null ? loadsById.get(Number(ls.load_id)) : null;
    const roomId = ls.room_id != null ? Number(ls.room_id) : null;
    const row = { cls: clsOf(ls, ld), subj: subjOf(ls, ld), roomName: ls.room_name || '', roomId: roomId, classId: ld ? Number(ld.class_id) : (ls.lesson_class_id != null ? Number(ls.lesson_class_id) : null), lid: ls.load_id != null ? Number(ls.load_id) : null, rid: rootIdOf(ls.load_id), sn: snOf(ld && ld.teacher_name ? ld.teacher_name : ls.lesson_teacher) };
    if (tid != null) {
      let m = tRows.get(tid);
      if (!m) { m = new Map(); tRows.set(tid, m); }
      const a = m.get(key) || [];
      a.push(row);
      m.set(key, a);
    }
    if (roomId != null) {
      let m = rRows.get(roomId);
      if (!m) { m = new Map(); rRows.set(roomId, m); }
      const a = m.get(key) || [];
      a.push({ tid: tid, sn: row.sn, cls: row.cls, subj: row.subj, classId: row.classId, roomName: row.roomName });
      m.set(key, a);
    }
  }
  const tOff = new Map();
  for (const t of state.teacher_off || []) {
    const set = tOff.get(Number(t.teacher_id)) || new Set();
    set.add(Number(t.day) + ':' + Number(t.lesson_no));
    tOff.set(Number(t.teacher_id), set);
  }
  // Расширение «весь день»: если педагог недоступен во всех физических слотах дня
  // (1..max1 ИЛИ все слоты 2-й смены) — день помечается wholeDay, чтобы штриховка
  // покрыла ВСЕ физические колонки дня (включая стыковой слот 7 и колонки 2-й смены).
  const tOffWholeDays = new Map();
  const cfgForOff = (typeof readSchoolSettings === 'function') ? readSchoolSettings() : {};
  const max1Off = cfgForOff.max1 || 8;
  const hasS2Off = !!cfgForOff.hasShift2;
  const s2Off = cfgForOff.shift2Start;
  const max2Off = cfgForOff.max2 || 0;
  for (const [tid, daySlots] of tOff) {
    const byDay = new Map();
    for (const key of daySlots) {
      const [d, s] = String(key).split(':');
      const dn = Number(d);
      if (!byDay.has(dn)) byDay.set(dn, new Set());
      byDay.get(dn).add(Number(s));
    }
    const whole = new Set();
    for (const [dn, slots] of byDay) {
      let all1 = true;
      for (let n = 1; n <= max1Off; n++) if (!slots.has(n)) { all1 = false; break; }
      if (all1) { whole.add(dn); continue; }
      if (hasS2Off && s2Off != null && max2Off > 0) {
        let all2 = true;
        for (let n = 0; n < max2Off; n++) if (!slots.has(s2Off + n)) { all2 = false; break; }
        if (all2) whole.add(dn);
      }
    }
    tOffWholeDays.set(tid, whole);
  }
  return { teachers: teachers, tRows: tRows, rRows: rRows, tRooms: tRooms, tOff: tOff, tOffWholeDays: tOffWholeDays, roomNames: roomNames };
}

function schedAdaptStrips() {
  const scrollEl = document.querySelector('.ov-scroll.ov-personal');
  if (!scrollEl) return;
  const strips = Array.from(scrollEl.querySelectorAll('.ov-personal-strip'));
  if (!strips.length) return;
  const availW = scrollEl.clientWidth || 0;
  if (!availW) return;
  const overflows = strips.some(st => st.scrollWidth > availW + 2);
  if (overflows && (__schedPersonalStripDays == null || __schedPersonalStripDays > 2)) {
    __schedPersonalStripDays = 2;
    renderScheduleView();
  }
}

function schedShortPersonName(full) {
  const s = String(full || '').trim();
  if (!s) return '';
  const surname = s.split(/\s+/)[0];
  return surname.slice(0, 3);
}

function renderPersonalWeekGrid(kind, state, cfg) {
  const cols = personalWeekColModel(cfg);
  if (!state.teachers || !state.teachers.length) {
    return `<div class="ov-stage"><div class="empty-box">Сначала добавьте учителей в разделе «Справочники → Учителя».</div></div>`;
  }
  const m = personalWeekRowModel(kind, state);
  const fullColsPerDay = physDaySlots(cfg).length;
  const zoomNum = (() => { const s = String(__schedScale || '100'); if (s === 'fit') return 100; const n = parseInt(s, 10); return isNaN(n) ? 100 : n; })();
  const zoomK = zoomNum / 100;
  const stripDays = (__schedPersonalStripDays != null && __schedPersonalStripDays >= 2) ? __schedPersonalStripDays : 3;
  const totalDays = cfg.days.length;
  const stripSpecs = [];
  for (let sStart = 0; sStart < totalDays; sStart += stripDays) {
    stripSpecs.push({ start: sStart, count: Math.min(stripDays, totalDays - sStart) });
  }

  function teacherRowsFor(colsArr) {
    const renderedSlotsByDay = {};
    for (const c of colsArr) {
      if (!renderedSlotsByDay[c.dayNum]) renderedSlotsByDay[c.dayNum] = [];
      renderedSlotsByDay[c.dayNum].push(c.physSlot);
    }
    const rowsHtml = m.teachers.map(function (t, tIdx) {
      const tId = t.id;
      const zebra = tIdx % 2 === 0 ? '' : ' is-row-zebra';
      // У8: в личном виде «Кабинеты» (kind === 'room') ФИО в колонке педагога —
      // только первые 3 буквы фамилии (таблица компактная, колонка не разъезжается);
      // полное ФИО уходит в подсказку (tooltip). В «Нагрузках» остаётся полное ФИО.
      let personLabel = esc(t.name);
      let personTitle = 'Открыть неделю педагога';
      if (kind === 'room') {
        personLabel = esc(schedShortPersonName(t.name));
        personTitle = (t.name ? esc(t.name) : 'Педагог') + ' — открыть неделю педагога';
      }
      const nameTh = `<th class="ov-col-class ov-person-name${zebra}"><button type="button" class="ov-person-name-link" data-open-tid="${esc(t.id)}" title="${personTitle}">${personLabel}</button></th>`;
      const roomTh = kind !== 'teacher'
        ? `<th class="ov-col-class ov-room-cell${zebra}">${esc((m.tRooms.get(tId) || []).map(rid => m.roomNames.get(rid) || String(rid)).filter(Boolean).join(', '))}</th>`
        : '';
      const cellsHtml = colsArr.map(function (c) {
        const key = c.dayNum + ':' + c.physSlot;
        const tOffWhole = m.tOffWholeDays && m.tOffWholeDays.get(tId);
        const offSlotsEx = new Set(m.tOff.get(tId) || []);
        if (tOffWhole && tOffWhole.has(c.dayNum)) {
          const rs = renderedSlotsByDay[c.dayNum];
          if (rs) for (const ps of rs) offSlotsEx.add(c.dayNum + ':' + ps);
        }
        const offKeyHit = offSlotsEx.has(key);
        const ownRows = (m.tRows.get(tId) && m.tRows.get(tId).get(key)) || [];
        let text = '', title = 'Свободен', clsId = null, multiCls = '';
        if (kind === 'teacher') {
          if (ownRows.length) {
            // В33: ячейка «Нагрузки» — только класс (предмет остаётся в title/деталях)
            text = personalCellText('teacher', ownRows, [], null, [], m.roomNames);
            clsId = ownRows[0].classId;
            multiCls = personalIssueTag(ownRows);
            title = 'Занят: ' + ownRows.slice(0, 3).map(r => r.subj + (r.cls ? ' · ' + r.cls : '') + (r.roomName ? ' · ' + r.roomName : '')).join(' | ');
          }
        } else {
          const tRoomIds = m.tRooms.get(tId) || [];
          const tRoomNames = new Set(tRoomIds.map(rid => m.roomNames.get(rid)).filter(Boolean));
          // В33 кабинет: '+' ведёт в своём закреплённом / номер чужого кабинета / фамилия (его кабинет занял другой, сам свободен)
          const occAll = [];
          for (const rid of tRoomIds) {
            const rm = m.rRows.get(rid);
            if (!rm) continue;
            const arr = rm.get(key) || [];
            for (const rr of arr) occAll.push(rr);
          }
          if (occAll.length) {
            text = personalCellText('room', ownRows, occAll, tId, tRoomIds, m.roomNames);
            clsId = ownRows[0] ? ownRows[0].classId : (occAll[0] ? occAll[0].classId : null);
            if (occAll.length > 1) multiCls = ' is-issue';
            title = 'В кабинете ведёт: ' + occAll.slice(0,4).map(r => (r.sn||'Учитель') + (r.cls ? ' · ' + r.cls : '') + (r.subj ? ' · ' + r.subj : '') + (r.roomName ? ' · ' + r.roomName : '')).join(' | ');
          } else {
            title = 'Свободен';
          }
        }
        const dayStartCls = c.dayStart ? ' ov-day-start' : '';
        const fillCls = text ? ' is-filled' : '';
        const isOff = (offKeyHit && !text) ? ' is-off-t' : '';
        if (!text && offKeyHit) title = 'Недоступен';
        const jumpAttrs = clsId != null ? ' data-jump-class-id="' + clsId + '" data-jump-day="' + c.dayNum + '" data-jump-slot="' + c.physSlot + '"' : '';
        return `<td class="ov-cell${zebra}${fillCls}${isOff}${multiCls}${dayStartCls}" data-class-id="${clsId != null ? clsId : ''}" data-day="${c.dayNum}" data-slot="${c.physSlot}"${jumpAttrs} title="${esc(title)}">${text ? '<div class="ov-cell-line1">' + esc(text) + '</div>' : ''}</td>`;
      }).join('');
      return `<tr>${nameTh}${roomTh}${cellsHtml}</tr>`;
    });
    return rowsHtml.join('');
  }

  const cornerTh = '<th class="ov-corner-day ov-person-name-corner" rowspan="2">Педагог</th>';
  const roomHeadTh = kind !== 'teacher'
    ? '<th class="ov-corner-day" rowspan="2">Каб.</th>'
    : '';

  const stripTables = stripSpecs.map(function (sl) {
    const sCols = personalWeekColModel(cfg, sl.start, sl.count);
    const sDays = cfg.days.slice(sl.start, sl.start + sl.count);
    const sHeadDay = sDays.map((d, di) => {
      const dayNum = sl.start + di + 1;
      const todayCls = getTodayDayIndex() === dayNum ? ' is-today-day' : '';
      return `<th class="ov-col-day${todayCls}" colspan="${fullColsPerDay}">${esc(d)}</th>`;
    }).join('');
    let sHeadSlot = '';
    for (const c of sCols) {
      if (c.seam && c.s1 != null && c.s2 != null) {
        sHeadSlot += `<th class="ov-col-num ov-seam-cell"><span class="ov-num-val">${esc(String(c.s1))}</span><span class="ov-shift2-pipe"> | ${esc(String(c.s2))}</span></th>`;
      } else {
        sHeadSlot += `<th class="ov-col-num">${esc(c.label)}</th>`;
      }
    }
    const sRows = teacherRowsFor(sCols);
    const slotW = 34, cornerW = kind === 'room' ? 70 : 150, roomW = 70;
    const cg = ['<colgroup><col style="width:' + cornerW + 'px">'];
    if (roomHeadTh) cg.push('<col style="width:' + roomW + 'px">');
    for (let i = 0; i < sCols.length; i++) cg.push('<col style="width:' + slotW + 'px">');
    cg.push('</colgroup>');
    const colgroupHtml = cg.join('');
    return `<div class="ov-personal-strip" data-strip-days="${sl.count}"><table class="ov-table">${colgroupHtml}<thead><tr>${cornerTh}${roomHeadTh}${sHeadDay}</tr><tr>${sHeadSlot}</tr></thead><tbody class="ov-day-tbody">${sRows}</tbody></table></div>`;
  }).join('');

  const wrapperStyle = zoomK !== 1
    ? `transform:scale(${zoomK.toFixed(3)});transform-origin:0 0;width:${(10000 / zoomNum).toFixed(2)}%;`
    : '';
  return `\n    <div class="ov-scroll ov-personal${kind === 'room' ? ' ov-personal-rooms' : ''}" data-strip-days="${stripDays}" style="${wrapperStyle}">\n${stripTables}\n    </div>\n  `;
}

function renderSingleClassView(classes, activeClass, allLoads, allLessons, cfg) {
  const cid = Number(activeClass.id);
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));
  const stats = getClassPlanStats(classLoads, classLessons);
  const chipsHtml = renderClassChipsBar(classes, cid, allLoads, allLessons);
  const k6Summary = classUnavailSummaryText(cid, cfg);
  const k6StatusHtml = k6Summary ? `<div class="ov-k6-status">${esc(k6Summary)}</div>` : '';

  if (!classLoads.length) {
    return `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">${chipsHtml}</div>
      ${k6StatusHtml}
      <div class="empty-box">
        <p class="c-m0"><strong>Сначала заполните нагрузки</strong></p>
        <button type="button" class="btn btn-primary" id="schedGoToLoadsBtn">Перейти в «Нагрузку»</button>
      </div>
    `;
  }

  const shiftRows = getClassShiftRows(activeClass, cfg);
  const loadById = new Map(classLoads.map(l => [Number(l.id), l]));
  const cellMap = new Map();
  for (const ls of classLessons) {
    const key = `${Number(ls.day)}:${Number(ls.slot)}`;
    if (!cellMap.has(key)) cellMap.set(key, []);
    cellMap.get(key).push(ls);
  }

  const headHtml = cfg.days.map((d, dIdx) => `<th class="ov-col-class${getTodayDayIndex() === dIdx + 1 ? ' is-today-day' : ''}">${esc(d)}</th>`).join('');
  const bodyHtml = shiftRows.map(r => {
    const zebra = r.lessonNo % 2 === 0 ? ' is-row-zebra' : '';
    const tds = cfg.days.map((_, dIdx) => {
      const dayNum = dIdx + 1;
      const isSel = !!(
        __schedSelectedCell &&
        Number(__schedSelectedCell.classId) === cid &&
        Number(__schedSelectedCell.day) === dayNum &&
        Number(__schedSelectedCell.slot) === r.physSlot
      );
      const list = cellMap.get(`${dayNum}:${r.physSlot}`) || [];
  const offplanCell = list.some(e => e.load_id == null);
      const selCls = isSel ? ' is-selected' : '';
      const issueKey = `${cid}:${dayNum}:${r.physSlot}`;
      const issues = __schedCellIssues instanceof Map ? __schedCellIssues.get(issueKey) : null;
      const conflictCls = issues && issues.conflicts.length ? ' is-issue' : '';
      const clarifyCls = issues && issues.conflicts.length === 0 && (issues.clarifies.length || issues.windows.length) ? ' is-clarify' : '';
      const freeMatch = __schedFreeSlots.some(
        s => Number(s.classId) === cid && Number(s.day) === dayNum && Number(s.slot) === r.physSlot
      );
      const freeCls = freeMatch ? ' is-free-slot' : '';
      const freeColor = (freeMatch && (__schedFreeSlots.find(s => Number(s.classId) === cid && Number(s.day) === dayNum && Number(s.slot) === r.physSlot) || {}).color) || '';
      const issueTitle = issues
        ? issues.conflicts.concat(issues.clarifies).concat(issues.windows || []).map(esc).join(' | ')
        : '';
      const isUnavailHereSc = schedSlotIsUnavail(cid, dayNum, r.physSlot);
      const unavailClsSc = isUnavailHereSc ? ' is-unavail' : '';
      if (!list.length) {
        return `<td class="ov-cell${zebra}${selCls}${freeCls}${conflictCls}${clarifyCls}${unavailClsSc}" data-class-id="${cid}" data-day="${dayNum}" data-slot="${r.physSlot}" ${(isUnavailHereSc ? 'title="Недоступен (К6)"' : '') || (issueTitle ? `title="${issueTitle}"` : '')}></td>`;
      }
      const fmt = formatTwoLineCell(list, loadById, { classView: true });
      const firstLoad = loadById.get(Number(list[0].load_id)) || {};
      const bgStyle = '';
      const titleFullSc = [isUnavailHereSc ? 'Недоступен (К6)' : null, offplanCell ? 'Вне плана' : null, fmt.title, issueTitle].filter(Boolean).join(' — ');
      return `
        <td class="ov-cell is-filled${zebra}${selCls}${conflictCls}${clarifyCls}${freeCls}${offplanCell ? ' is-offplan' : ''}${unavailClsSc}" data-class-id="${cid}" data-day="${dayNum}" data-slot="${r.physSlot}" style="${bgStyle}${freeColor ? ' outline:2px dashed ' + freeColor + ';outline-offset:-2px;' : ''}" title="${esc(titleFullSc)}">
          <div class="ov-cell-line1">${esc(fmt.line1)}</div>
          ${(fmt.rooms || fmt.soloHtml) ? `<div class="ov-cell-line2">${esc(fmt.rooms)}${fmt.soloHtml || ''}</div>` : ''}
        </td>
      `;
    }).join('');
    return `<tr><th class="ov-col-num${zebra}" style="left:0;width:44px;min-width:44px;text-align:center;">${r.lessonNo}</th>${tds}</tr>`;
  }).join('');

  const emptyHint = !classLessons.length
    ? `<div class="msg-muted" style="margin-bottom:6px;">Кликните по ячейке и выберите урок из корзины</div>`
    : '';

  return `
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">${chipsHtml}</div>
      ${k6StatusHtml}
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;font-size:13px;">
      <strong>${esc(activeClass.label)}</strong>
      <span class="badge-subj">${esc(activeClass.shift)} смена</span>
      <span>По плану: <strong>${stats.rHours}</strong> из <strong>${stats.mHours}</strong> ч · расставлено <strong>${stats.rHours}</strong></span>
    </div>
    ${emptyHint}
    <div class="ov-scroll" style="max-width:860px;">
      <table class="ov-table" style="width:100%;table-layout:fixed;">
        <thead><tr><th class="ov-corner-num" style="left:0;width:44px;min-width:44px;">№</th>${headHtml}</tr></thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
  `;
}

function renderScheduleView() {
  const container = document.getElementById('content');
  if (!container) return;
  if (window.__uiDebug) console.log('[ui] renderScheduleView viewMode=%s shiftView=%s classId=%s', __schedViewMode, __schedShiftView, __schedClassId);

  // Ф5: открытие меню ячейки (и любое другое переоткрытие сетки) не должно
  // сбрасывать прокрутку. renderScheduleView пересобирает #content через
  // innerHTML, что обнуляет scrollLeft/scrollTop у .ov-scroll. Запоминаем
  // позицию до пересборки и восстанавливаем после (ячейка остаётся на месте,
  // поповер позиционируется у неё без перескока контейнера).
  const __schedScrollSnaps = schedCaptureScroll();
  const __schedRestoreScroll = () => schedRestoreScroll(__schedScrollSnaps);

  const classes = __schedState?.classes || [];
  if (!classes.length) {
    removePlacementPopover();
    container.innerHTML = `
      <div class="page-header"><div><h2>Расписание</h2></div></div>
      <div class="empty-box">Сначала добавьте классы в разделе «Справочники → Классы».</div>
    `;
    __schedRestoreScroll();
    return;
  }

  const activeClass = classes.find(c => Number(c.id) === Number(__schedClassId)) || classes[0];
  __schedClassId = Number(activeClass.id);

  const cfg = readSchoolSettings();
  const allLoads = __schedState?.loads || [];
  const allLessons = __schedState?.lessons || [];
  __schedUnavailMap = buildSchedUnavailMap(__schedState);
  const visibleClasses = __schedViewMode === 'class' ? [activeClass] : getFilteredClasses(classes);
  const isPersonalView = __schedViewMode === 'teacher' || __schedViewMode === 'room';

  const legend = isPersonalView
    ? { totalPlaced: 0, canPlace: 0, clarify: 0, conflict: 0 }
    : countVisibleLegend(visibleClasses, allLoads, allLessons);
  // B20: легенда/единый прогон проверок (__schedCellIssues) вычисляется ДО отрисовки чипов школы,
  // чтобы чипы читали свежий единый источник (те же проверки, что красят ячейки), без устаревшего кэша.
  const schoolChipsHtml = __schedViewMode === 'school'
    ? renderSchoolStatusChips(visibleClasses, __schedClassId, allLoads, allLessons)
    : '';

  const cohortTabs = [
    { id: 'all', label: 'Все' },
    { id: '1-4', label: '1-4' },
    { id: '5-6', label: '5-6' },
    { id: '7-8', label: '7-8' },
    { id: '9-11', label: '9-11' },
  ];

  const scaleOptions = [
    { value: 'fit', label: 'по ширине' },
    { value: '70', label: '70%' },
    { value: '80', label: '80%' },
    { value: '90', label: '90%' },
    { value: '100', label: '100%' },
  ];

  const isFit = __schedScale === 'fit';
  const numericScale = isFit ? 100 : (parseInt(__schedScale, 10) || 100);
  const stageClass = isFit ? 'ov-stage is-fit' : 'ov-stage';
  const stageStyle = (isFit || isPersonalView)
    ? ''
    : `transform:scale(${(numericScale / 100).toFixed(2)});transform-origin:top left;width:${(10000 / numericScale).toFixed(2)}%;`;

  const legendHtml = (legend.totalPlaced > 0 && !isPersonalView)
    ? `
      <div class="ov-legend" id="schedLegendBar" data-legend-show="issues">
        <span>Можно: <strong data-legend-show="issues">${legend.canPlace}</strong></span>
        <span>Уточнить: <strong data-legend-show="issues">${legend.clarify}</strong></span>
        <span>Конфликт: <strong data-legend-show="issues">${legend.conflict}</strong></span>
        <span class="class-meta">клик по счётчику — список проблем с переходом к ячейке</span>
      </div>
    `
    : '';

  const issuesPanelHtml = __schedIssuesOpen && !isPersonalView
    ? renderSchedIssuesPanelHtml(classes, cfg)
    : '';

  // У6: тулбар сетки — одна строка, группы по смыслу (виды | навигация |
  // отмена/вернуть | авто-расстановка), мелкие вкладки унифицированы.
  // У13: «Масштаб» вернулся из выпадашки «Ещё ▾» на постоянное видное место (компактно),
  // кнопка «Ещё ▾» убрана. Рядом — глаз «Конфликты» (скрыть индикатор конфликтов классов,
  // состояние запоминается в настройках приложения — app_state.json ui_prefs).
  const toolbarScaleOption = (opt) =>
    `<option value="${opt.value}" ${String(__schedScale) === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`;
  // У13: «Конфликты» читает живое состояние (переживает перезапуск); приходит из core_ui.js.
  const classIndicatorsHiddenNow = (typeof classIndicatorsHidden === 'function') ? classIndicatorsHidden() : false;
  const toolbarScaleBar = `<span class="ov-sep"></span><span class="ov-group ov-scale-bar"><span class="ov-scale-label">Масштаб</span><select id="schedScaleSelect" class="ov-scale-select">${scaleOptions.map(toolbarScaleOption).join('')}</select></span>`;
  const toolbarClassIndicatorsBtn = `<span class="ov-sep"></span><button type="button" class="btn ${classIndicatorsHiddenNow ? 'is-dim' : ''}" id="schedHideClassIndicatorsBtn" title="${classIndicatorsHiddenNow ? 'Показать индикатор конфликтов у классов (сейчас скрыт)' : 'Скрыть индикатор конфликтов у классов — красный/жёлтый «трындёж» на чипах классов'}">${classIndicatorsHiddenNow ? '☐ Конфликты' : '☒ Конфликты'}</button>`;
  const toolbarViewSwitch = `
    <div class="ov-group ov-view-switch subtabs" style="margin:0;padding:0;border:none;">
      <button type="button" class="subtab-btn ${__schedViewMode === 'class' ? 'active' : ''}" data-sched-view="class">Класс</button>
      <button type="button" class="subtab-btn ${__schedViewMode === 'teacher' ? 'active' : ''}" data-sched-view="teacher">Нагрузки</button>
      <button type="button" class="subtab-btn ${__schedViewMode === 'room' ? 'active' : ''}" data-sched-view="room">Кабинет</button>
    </div>`;
  const toolbarCohortBar = __schedViewMode === 'school'
    ? `<div class="ov-group ov-cohort subtabs" style="margin:0;padding:0;border:none;">
        ${cohortTabs.map(t => `<button type="button" class="subtab-btn ${__schedCohort === t.id ? 'active' : ''}" data-sched-cohort="${t.id}">${esc(t.label)}</button>`).join('')}
       </div>`
    : '';
  const toolbarShiftBar = __schedViewMode === 'school'
    ? `<div class="ov-group ov-shift-switch subtabs" style="margin:0;padding:0;border:none;">
        <button type="button" class="subtab-btn ${__schedShiftView === 'both' ? 'active' : ''}" data-sched-shift="both">Обе</button>
        <button type="button" class="subtab-btn ${__schedShiftView === '1' ? 'active' : ''}" data-sched-shift="1">1-я смена</button>
        <button type="button" class="subtab-btn ${__schedShiftView === '2' ? 'active' : ''}" data-sched-shift="2">2-я смена</button>
       </div>`
    : '';
  const toolbarBackNav = __schedViewMode !== 'school'
    ? `<button type="button" class="btn" id="schedBackToSchoolBtn">← Вся школа</button>`
    : '';
  const toolbarUndoBar = `
    <div class="ov-group">
      <button type="button" class="btn" id="schedUndoBtn" ${__schedUndoStack.length ? '' : 'disabled'} title="Отменить последнее действие (Ctrl+Z)">↶</button>
      <button type="button" class="btn" id="schedRedoBtn" ${__schedRedoStack.length ? '' : 'disabled'} title="Вернуть отменённое действие (Ctrl+Y / Ctrl+Shift+Z)">↷</button>
    </div>`;
  // О5: буфер сетки — «Скопировать» (текущая сетка → буфер, переживает перезапуск),
  // «Вставить» (буфер → сетка, заменяет уроки), «Очистить» (с подтверждением; перед
  // очисткой текущая сетка сам скопируется в буфер — «сетка до очистки» как источник).
  const toolbarGridBufBar = `
    <div class="ov-group">
      <button type="button" class="btn" id="schedCopyGridBtn" title="Скопировать текущую сетку в буфер (переживает перезапуск). Это источник для «Скопировать сетку из буфера».">Скопировать сетку</button>
      <button type="button" class="btn" id="schedPasteGridBtn" ${__schedHasGridCopy ? '' : 'disabled'} title="Скопировать сетку из буфера (заменяет все текущие уроки сетки источником — «сетка до очистки»).">Скопировать из буфера…</button>
      <button type="button" class="btn" id="schedClearGridBtn" title="Очистить сетку: удалить все уроки всех классов (с подтверждением). Перед очисткой текущая сетка копируется в буфер — её можно вернуть через «Скопировать из буфера».">Очистить сетку…</button>
    </div>`;
  const toolbarSolveBar = `<span class="ov-sep"></span><button type="button" class="btn ov-solve" id="schedSolveBasketBtn" title="Автогенерация: настройки, запуск, прогресс и итоги в одном окне. Режим, «расставлять кабинеты» и лимит времени — внутри окна.">Автогенерация</button>`;

  const toolbarLeftRest = __schedViewMode === 'class'
    ? `${toolbarBackNav}`
    : __schedViewMode === 'school'
      ? `${toolbarCohortBar}${toolbarViewSwitch}`
      : `${toolbarViewSwitch}${toolbarBackNav}`;
  /* Н4-9: правый кластер — Автогенерация левее Отмены/Вернуть, затем Масштаб; прижат к правому краю окна */
  const toolbarActionsRight = `<div class="sched-actions-right" id="schedActionsRight">${toolbarSolveBar}${toolbarUndoBar}${toolbarScaleBar}</div>`;
  const toolbarControls = `${toolbarLeftRest}${toolbarActionsRight}`;

  let mainGridHtml = '';
  try {
    mainGridHtml = __schedViewMode === 'class'
      ? renderSingleClassView(classes, activeClass, allLoads, allLessons, cfg)
      : __schedViewMode === 'teacher' || __schedViewMode === 'room'
        ? renderPersonalWeekGrid(__schedViewMode, __schedState, cfg)
        : renderMatrixGrid(visibleClasses, allLoads, allLessons, cfg);
  } catch (gridErr) {
    console.error('[sched-render]', gridErr && gridErr.stack ? gridErr.stack : gridErr);
    mainGridHtml = `<div class="msg-err" id="schedProbe">Сетка не отрисовалась: ${esc(gridErr && gridErr.message ? gridErr.message : 'ошибка — детали в консоли (F12)')}. Вид «Школа» работает, навигация активна.</div>`;
  }

  container.innerHTML = `
    <div class="page-header">
      <div><h2>Расписание <span class="grid-name" id="schedGridName">${esc((typeof schedActiveGridName === 'function') ? schedActiveGridName() : (window.__schedActiveGridName || 'По умолчанию'))}</span><span class="grid-header-actions" id="gridHeaderActions">${typeof schedGridHeaderActionsHtml === 'function' ? schedGridHeaderActionsHtml() : ''}</span></h2></div>
      <div class="toolbar" id="schedToolbar">${toolbarControls}</div>
      <div class="sched-shift-row" id="schedShiftRow">${toolbarShiftBar}</div>
    </div>
    ${__schedErrorMsg ? `<div class="msg-err">${esc(__schedErrorMsg)}</div>` : ''}
    ${__schedStatusMsg ? `<div class="msg-ok">${esc(__schedStatusMsg)}</div>` : ''}
    <div class="${stageClass}" style="${stageStyle}">
      ${schoolChipsHtml}
      ${mainGridHtml}
      ${legendHtml}
      ${issuesPanelHtml}
      ${isPersonalView ? '' : renderBasketPanel(classes, allLoads, allLessons)}
    </div>
  `;

  __schedRestoreScroll();
  bindScheduleEvents();
  // Н4-2/С-Ф1: кнопки шапки сетки (id=gridHeaderActions) живут ВНУТРИ пересобираемого
  // container.innerHTML — привязываем их детерминированно на каждом рендере, а не
  // одноразовым MutationObserver'ом (после редизайна observer отваливался после
  // первой привязки и кнопки копировать/переименовать/очистить оставались без обработчиков).
  if (typeof schedGridHeaderRefresh === 'function') { try { schedGridHeaderRefresh(); } catch (e) { console.error('[sched] schedGridHeaderRefresh', e); } }
  if (typeof schedSolveSyncButton === 'function') schedSolveSyncButton();
  if (isPersonalView) requestAnimationFrame(schedAdaptStrips);
  syncFloatingPlacementPopover();
  schedRebuildMarqueeNodes();
  schedApplyMarqueeHighlight();
}

function bindScheduleEvents() {
  const backBtn = document.getElementById('schedBackToSchoolBtn');
  if (backBtn) {
    backBtn.onclick = () => {
      __schedViewMode = 'school';
      // У4: возврат к виду «Школа» закрывает меню ячейки.
      closeSchedCellMenu();
      renderScheduleView();
    };
  }

  if (!window.__schedPopGlobalBound) {
    window.__schedPopGlobalBound = true;
    window.addEventListener('resize', () => {
      if (__schedPlacementTarget) {
        syncFloatingPlacementPopover();
      }
      schedPositionMarqueePanel();
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        clearSchedTransient();
        syncFloatingPlacementPopover();
        schedClearMarquee();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Del')
        && !(e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)))) {
        schedDeleteMarqueeSelection();
      }
      const tk = e.target;
      const inField = tk && (tk.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tk.tagName));
      if (inField) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = String(e.key).toLowerCase();
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) doSchedRedo(); else doSchedUndo(); }
        else if (k === 'y') { e.preventDefault(); doSchedRedo(); }
      }
    });
  }

  document.querySelectorAll('[data-pick-class-id]').forEach(btn => {
    btn.onclick = () => {
      __schedClassId = parseInt(btn.dataset.pickClassId, 10);
      __schedPlacementTarget = null;
      __schedSelectedCell = null;
      renderScheduleView();
    };
  });

  const goLoadsBtn = document.getElementById('schedGoToLoadsBtn');
  if (goLoadsBtn) {
    goLoadsBtn.onclick = async () => {
      removePlacementPopover();
      if (typeof openLoadsSection === 'function') await openLoadsSection('classes');
    };
  }

  document.querySelectorAll('[data-sched-cohort]').forEach(btn => {
    btn.onclick = () => {
      __schedCohort = btn.dataset.schedCohort || 'all';
      __schedPlacementTarget = null;
      renderScheduleView();
    };
  });

  const scaleSel = document.getElementById('schedScaleSelect');
  if (scaleSel) {
    scaleSel.onchange = () => {
      __schedScale = scaleSel.value || '100';
      __schedPersonalStripDays = 3;
      renderScheduleView();
    };
  }

  document.querySelectorAll('.ov-col-class[data-open-class-id]').forEach(th => {
    th.onclick = () => {
      const cid = parseInt(th.dataset.openClassId, 10);
      if (!isNaN(cid)) openClassScheduleView(cid);
    };
  });

  document.querySelectorAll('.ov-cell[data-class-id][data-day][data-slot]').forEach(td => {
    if (!td.dataset.schedDragBound) {
      td.dataset.schedDragBound = '1';
      td.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        schedStartMarquee(td, e); // любой (пустой и занятый) старт рамки; меню/перенос — только по клику без движения (#5)
      });
    }
    td.onclick = (e) => {
      // Ф5: открытие меню ячейки не должно менять прокрутку сетки. Снимаем
      // позицию до любых действий и возвращаем её после (rAF), чтобы ни
      // пересборка сетки, ни авто-показ браузера не сбросили горизонтальный
      // скролл при клике по дальней ячейке.
      const __cellScrollSnaps = schedCaptureScroll();
      requestAnimationFrame(() => requestAnimationFrame(() => schedRestoreScroll(__cellScrollSnaps)));
      console.log('[sched-click] tag=' + (e && e.target ? e.target.tagName : '?') + ' view=' + __schedViewMode + ' filled=' + (td.classList ? td.classList.contains('is-filled') : '?') + ' cls=' + (td.dataset ? td.dataset.classId : '?') + ' day=' + (td.dataset ? td.dataset.day : '?') + ' slot=' + (td.dataset ? td.dataset.slot : '?'));
      if (e && e.clientX != null) window.__schedLastClick = { clientX: e.clientX, clientY: e.clientY };
      if (schedSuppressDragClick()) return;
      if (schedSuppressMarqueeClick()) return;
      schedClearMarquee();
      if ((__schedViewMode === 'teacher' || __schedViewMode === 'room') && td.dataset.jumpClassId) {
        __schedViewMode = 'class';
        __schedClassId = Number(td.dataset.jumpClassId);
        // У4: переход к классу из личного вида закрывает меню ячейки.
        closeSchedCellMenu();
        __schedSelectedCell = null;
        renderScheduleView();
        return;
      }
      const cid = parseInt(td.dataset.classId, 10);
      const day = parseInt(td.dataset.day, 10);
      const slot = parseInt(td.dataset.slot, 10);
      if (isNaN(cid) || isNaN(day) || isNaN(slot)) return;
      __schedClassId = cid;
      __schedSelectedCell = { classId: cid, day, slot };
      if (td.classList.contains('is-filled')) {
        try {
          if (__schedViewMode === 'school' || __schedViewMode === 'class') {
            clearSchedTransient();
            __schedSelectedCell = { classId: cid, day, slot };
            renderOccupiedPopover(td);
            schedRestoreScroll(__cellScrollSnaps);
            return;
          }
          // У4: в личных видах занятая клетка тоже закрывает меню ячейки.
          closeSchedCellMenu();
          __schedPlacementTarget = null;
        } catch (cellErr) {
          console.error('[sched-cell]', cellErr && cellErr.stack ? cellErr.stack : cellErr);
          if (typeof showSchedToast === 'function') showSchedToast('Меню не открылось: ' + (cellErr && cellErr.message ? cellErr.message : 'ошибка'));
        }
        return;
      } else {
        // У4: открытие меню постановки пустой ячейки закрывает предыдущее меню
        // (поповер занятой ячейки / произвольную форму), чтобы не плодить копии.
        closeSchedCellMenu();
        if (__schedMoveSource) { commitMoveLessonTo(cid, day, slot); return; }
        __schedPlacementTarget = { classId: cid, day, slot };
        __schedFreeSlots = [];
      }
      renderScheduleView();
    };
  });

  const scrollEl = document.querySelector('.ov-scroll');
  if (scrollEl && !scrollEl.dataset.popBound) {
    scrollEl.dataset.popBound = '1';
    scrollEl.addEventListener('scroll', () => {
      if (__schedPlacementTarget) {
        syncFloatingPlacementPopover();
      }
      schedPositionMarqueePanel();
    }, { passive: true });
  }

  const toggleBasketBtn = document.getElementById('toggleBasketBtn');
  if (toggleBasketBtn) {
    toggleBasketBtn.onclick = () => {
      // У4: действие кнопкой тулбара закрывает меню ячейки.
      closeSchedCellMenu();
      __schedBasketCollapsed = !__schedBasketCollapsed;
      renderScheduleView();
    };
  }

  document.querySelectorAll('.ov-bcard[data-basket-key]').forEach(card => {
    card.onclick = async () => {
      const key = card.dataset.basketKey;
      const target = __schedPlacementTarget || __schedSelectedCell;
      if (!target) {
        showSchedToast('Сначала кликните по пустой ячейке в сетке');
        return;
      }
      await placeBasketItem(key, false, target);
    };
  });

  const undoBtn = document.getElementById('schedUndoBtn');
  if (undoBtn) undoBtn.onclick = () => doSchedUndo();
  const redoBtn = document.getElementById('schedRedoBtn');
  if (redoBtn) redoBtn.onclick = () => doSchedRedo();

  document.querySelectorAll('.sched-issue-repl').forEach(b => { b.onclick = () => schedIssueShowReplace(b); });

  // О5: буфер сетки — Скопировать / Вставить / Очистить.
  const copyGridBtn = document.getElementById('schedCopyGridBtn');
  if (copyGridBtn) copyGridBtn.onclick = async () => {
    if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();
    const api = typeof waitForApi === 'function' ? await waitForApi() : null;
    if (!api || typeof api.copy_grid_to_buffer !== 'function') { showSchedToast('Метод copy_grid_to_buffer недоступен'); return; }
    try {
      const res = await api.copy_grid_to_buffer();
      if (res && res.ok) {
        __schedHasGridCopy = res.count > 0;
        if (typeof renderScheduleView === 'function') renderScheduleView();
        showSchedToast(`Сетка скопирована в буфер (${res.count} уроков)`);
      } else { showSchedToast(res && res.error ? res.error : 'Не удалось скопировать сетку'); }
    } catch (e) { showSchedToast('Копия сетки: ' + (e && e.message ? e.message : 'ошибка')); }
  };

  const pasteGridBtn = document.getElementById('schedPasteGridBtn');
  if (pasteGridBtn) pasteGridBtn.onclick = async () => {
    if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();
    if (!__schedHasGridCopy) { showSchedToast('Буфер копии сетки пуст — сначала скопируйте сетку'); return; }
    if (!window.confirm('Вставить сетку из буфера? Это заменит все текущие уроки сетки.')) return;
    const api = typeof waitForApi === 'function' ? await waitForApi() : null;
    if (!api || typeof api.paste_grid_from_buffer !== 'function') { showSchedToast('Метод paste_grid_from_buffer недоступен'); return; }
    try {
      const res = await api.paste_grid_from_buffer();
      if (res && res.ok) {
        __schedUndoStack = []; __schedRedoStack = [];
        await reloadSchedState(__schedClassId);
        if (typeof renderScheduleView === 'function') renderScheduleView();
        showSchedToast(`Сетка вставлена из буфера (${res.count} уроков)`);
      } else { showSchedToast(res && res.error ? res.error : 'Не удалось вставить сетку'); }
    } catch (e) { showSchedToast('Вставка сетки: ' + (e && e.message ? e.message : 'ошибка')); }
  };

  const clearGridBtn = document.getElementById('schedClearGridBtn');
  if (clearGridBtn) clearGridBtn.onclick = async () => {
    if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();
    const api = typeof waitForApi === 'function' ? await waitForApi() : null;
    if (!api) return;
    // О5: перед очисткой текущая сетка копируется в буфер («сетка до очистки» — источник для «Вставить»).
    try { if (typeof api.copy_grid_to_buffer === 'function') { const c = await api.copy_grid_to_buffer(); if (c && c.ok) __schedHasGridCopy = c.count > 0; } } catch (e) {}
    if (!window.confirm('Очистить сетку? Будут удалены все уроки всех классов (нагрузки и справочники не трогаются). Текущая сетка сначала копируется в буфер — её можно вернуть через «Вставить».')) return;
    try {
      const res = await api.clear_grid();
      if (res && res.ok) {
        __schedUndoStack = []; __schedRedoStack = [];
        try { if (typeof api.clear_grid_undo === 'function') await api.clear_grid_undo(); } catch (e) {}
        await reloadSchedState(__schedClassId);
        if (typeof renderScheduleView === 'function') renderScheduleView();
        showSchedToast(`Сетка очищена (${res.count} уроков удалено)`);
      } else { showSchedToast(res && res.error ? res.error : 'Не удалось очистить сетку'); }
    } catch (e) { showSchedToast('Очистка: ' + (e && e.message ? e.message : 'ошибка')); }
  };
  const solveBasketBtn = document.getElementById('schedSolveBasketBtn');
  if (solveBasketBtn) solveBasketBtn.onclick = function () { if (typeof window.schedAutogenOpen === 'function') window.schedAutogenOpen(); };

  // У13: глаз «Конфликты» — скрыть/показать индикатор конфликтов у классов одним кликом,
  // состояние запоминается в настройках приложения (app_state.json ui_prefs).
  const hideClassIndicatorsBtn = document.getElementById('schedHideClassIndicatorsBtn');
  if (hideClassIndicatorsBtn) {
    hideClassIndicatorsBtn.onclick = async () => {
      // У4: действие кнопкой тулбара закрывает меню ячейки.
      closeSchedCellMenu();
      await setClassIndicatorsHidden(!(typeof classIndicatorsHidden === 'function' ? classIndicatorsHidden() : false));
      if (typeof renderScheduleView === 'function') renderScheduleView();
      if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView();
    };
  }

  document.getElementById('schedIssuesCloseBtn')?.addEventListener('click', () => schedCloseIssuesPanel());
  document.getElementById('schedIssuesCloseBtn2')?.addEventListener('click', () => schedCloseIssuesPanel());

  document.querySelectorAll('[data-sched-view]').forEach(btn => {
    btn.onclick = () => {
      __schedViewMode = btn.dataset.schedView || 'school';
      if (__schedViewMode === 'class' && !__schedClassId) {
        const fc = (__schedState && __schedState.classes && __schedState.classes[0]) ? __schedState.classes[0] : null;
        if (fc) __schedClassId = Number(fc.id); else __schedViewMode = 'school';
      }
      __schedPlacementTarget = null;
      __schedFreeSlots = [];
      clearSchedTransient();
      renderScheduleView();
    };
  });

  document.querySelectorAll('[data-sched-shift]').forEach(btn => {
    btn.onclick = () => {
      __schedShiftView = btn.dataset.schedShift || 'both';
      if (window.__uiDebug) console.log('[ui] shiftView button ->', __schedShiftView);
      __schedPlacementTarget = null;
      renderScheduleView();
    };
  });

  document.querySelectorAll('[data-legend-show]').forEach(el => {
    el.onclick = () => { schedOpenIssuesPanel(); };
  });

  if (!window.__schedDocDelegated) {
    window.__schedDocDelegated = true;
    document.addEventListener('click', async (e) => {
      if (schedSuppressDragClick()) return;
      if (schedSuppressMarqueeClick()) return;
      if (e.target.closest('#schedMarqueePanel')) {
        if (e.target.closest('[data-sched-marquee-clear]')) { schedClearMarquee(); }
        else if (e.target.closest('[data-sched-marquee-delete]')) schedDeleteMarqueeSelection();
        return;
      }

      const openT = e.target.closest('[data-open-tid]');
      if (openT) {
        const tid = parseInt(openT.dataset.openTid, 10);
        const name = (openT.textContent || '').trim();
        if (!isNaN(tid) && tid && typeof openTeacherWeekView === 'function') {
          await openTeacherWeekView(tid, name);
        }
        return;
      }

      const arbOpen = e.target.closest('[data-arbitrary-open]');
      if (arbOpen) { if (typeof openArbitraryFormPopover === 'function') openArbitraryFormPopover(); return; }
      const freeBtn = e.target.closest('[data-show-free]');
      if (freeBtn) {
        const key = freeBtn.dataset.showFree;
        const asPair = freeBtn.dataset.showPair === '1';
        const res = schedResolvePlacementClass(__schedPlacementTarget?.classId);
        if (!res) return;
        const it = res.basket.find(x => x.key === key);
        if (!it) return;
        __schedFreeSlots = schedFreeSlotsFor(res.cls, res.cfg, it, asPair, []);
        // У4: «показать места» закрывает меню ячейки (и поповер постановки).
        closeSchedCellMenu();
        renderScheduleView();
        showSchedToast(`показаны места для «${it.subjectName || 'урок'}» у ${res.cls && res.cls.label ? res.cls.label : 'класса'} (${__schedFreeSlots.length})`);
        return;
      }
      const jump = e.target.closest('[data-jump-class-id]');
      if (jump) {
        __schedClassId = parseInt(jump.dataset.jumpClassId, 10);
        __schedViewMode = 'class';
        // У4: переход к классу закрывает меню ячейки.
        closeSchedCellMenu();
        __schedSelectedCell = { classId: __schedClassId, day: parseInt(jump.dataset.jumpDay, 10), slot: parseInt(jump.dataset.jumpSlot, 10) };
        schedCloseIssuesPanel();
        renderScheduleView();
        requestAnimationFrame(() => {
          const el = document.querySelector(`.ov-cell[data-class-id="${__schedClassId}"][data-day="${jump.dataset.jumpDay}"][data-slot="${jump.dataset.jumpSlot}"]`);
          if (el) el.scrollIntoView({ block: 'center' });
        });
        return;
      }
      if (e.target.closest('#schedIssuesPanel') && !e.target.closest('.sched-issues-card')) {
        schedCloseIssuesPanel();
      }
      // У4: клик внутри поповера меню ячейки не трогаем — кнопками меню рулят свои обработчики.
      if (e.target.closest('#schedOccupiedPopover') || e.target.closest('.ov-place-popover') || e.target.closest('.ov-pm-list')) return;
      schedClearMarquee();
      // У4: клик вне меню/сетки или любое действие тулбаром/вкладкой закрывает меню ячейки.
      const gridHit = e.target.closest('.ov-cell[data-class-id][data-day][data-slot]') || e.target.closest('.ov-col-class[data-open-class-id]') || e.target.closest('.ov-pm-subj-btn, .ov-pm-close');
      if (!gridHit) closeSchedCellMenu();
      if (e.target.closest('.ov-cell[data-class-id][data-day][data-slot]') || e.target.closest('.ov-bcard[data-basket-key]') || e.target.closest('.ov-col-class[data-open-class-id]') || e.target.closest('.ov-pm-subj-btn, .ov-pm-close') || e.target.closest('[data-sched-view], [data-sched-shift], [data-sched-cohort], [data-legend-show], [data-arbitrary-open], [data-show-free], [data-jump-class-id], .ov-scale-select, [data-open-class-id], #schedUndoBtn, .subtab-btn, .btn-mini, #schedHideClassIndicatorsBtn')) return;
      if (__schedFreeSlots.length) { __schedFreeSlots = []; renderScheduleView(); }
      if (document.getElementById('schedOccupiedPopover')) {
        clearSchedTransient();
        renderScheduleView();
      }
    });
  }

  const scrollEl2 = document.querySelector('.ov-scroll');
  if (scrollEl2 && !scrollEl2.dataset.occBound) {
    scrollEl2.dataset.occBound = '1';
    scrollEl2.addEventListener('scroll', () => {
      if (__schedPlacementTarget) syncFloatingPlacementPopover();
      if (__schedOccupiedMenu) renderOccupiedPopover(document.querySelector('.ov-cell.is-selected') || document.querySelector(`.ov-cell[data-class-id="${__schedOccupiedMenu.classId}"][data-day="${__schedOccupiedMenu.day}"][data-slot="${__schedOccupiedMenu.slot}"]`));
      schedPositionMarqueePanel();
    }, { passive: true });
  }
}

async function openScheduleSection() {
  if (window.__isWelcomeActive) return;
  // У4: при открытии раздела убираем возможный stale-поповер меню ячейки в body.
  closeSchedCellMenu();
  if (typeof setActiveSidebarItem === 'function') setActiveSidebarItem('schedule');

  const api = await waitForApi();
  if (!api || typeof api.get_schedule_class_state !== 'function') {
    __schedErrorMsg = 'Метод get_schedule_class_state недоступен в API.';
    renderScheduleView();
    return;
  }

  __schedState = await api.get_schedule_class_state(__schedClassId);
  if (__schedState && __schedState.selected_class_id != null) {
    __schedClassId = Number(__schedState.selected_class_id);
  }
  // У13: состояние «скрыть индикатор конфликтов» переживает перезапуск (app_state.json ui_prefs).
  if (typeof loadClassIndicatorsPref === 'function') await loadClassIndicatorsPref();
  // О5: живое состояние буфера копии сетки (доступность «Вставить»).
  await schedRefreshGridCopyInfo();
  // Ш1v2/Н4-2: древо сеток развёрнуто при открытии раздела; привязать кнопки шапки и обновить имя сетки.
  if (typeof expandGridTree === 'function') try { expandGridTree(); } catch (e) {}
  if (typeof schedGridHeaderRefresh === 'function') try { schedGridHeaderRefresh(); } catch (e) {}
  if (typeof loadAndRenderGridTree === 'function') { try { await loadAndRenderGridTree(true); } catch (e) {} }
  renderScheduleView();
}

// B20: отдельный пересчёт конфликтов класса УДАЛЁН — индикаторы панели (чипы) и легенда читают единый источник __schedCellIssues через schedClassChecks (те же проверки, что красят ячейки в evaluateScheduleDiagnostics). Оставшийся след делегирует в единый источник на случай внешних вызовов.
function getClassConflictCount(classId) {
  const c = (typeof schedClassChecks === 'function') ? schedClassChecks(classId) : { conflictCount: 0, clarifyCount: 0 };
  return c.conflictCount;
}

function getScheduleChipStyle(status, isSelected) {
  // B5: цвет фона и текста задаётся только статусом; выбранность — только рамкой (единый стиль)
  return classChipStyle(status, isSelected);
}

function renderClassChipsBar(classes, activeClassId, allLoads, allLessons) {
  return classes.map(c => {
    const id = Number(c.id);
    const cL = (allLoads || []).filter(l => Number(l.class_id) === id);
    const planMap = (c && c.plan_hours_map) || {};
    // B20: чип читает единый источник __schedCellIssues (те же проверки, что красят ячейки)
    const checks = (typeof schedClassChecks === 'function') ? schedClassChecks(id) : { conflictCount: 0, clarifyCount: 0 };
    // У13: честность — часы в корзине класса (не всё размещено) из classes[].hours_basket (единый запрос БД в get_loads_context).
    const basketHours = Number((c && c.hours_basket) || 0);
    const chip = classChipStatus(cL, planMap, checks.conflictCount, checks.clarifyCount, basketHours);

    const isSel = id === Number(activeClassId);
    const dotHtml = classChipConflictDot(chip.conflictCount, chip.status);
    const tip = classChipTooltip(chip);

    return `
      <button
        type="button"
        class="ov-class-chip ${isSel ? 'is-selected' : ''}"
        data-pick-class-id="${id}"
        title="${esc(tip)}"
        style="${getScheduleChipStyle(chip.status, isSel)}"
      >
        <span>${esc(c.label)}</span>${Number(c.shift) === 2 ? '<span class="ov-shift-badge" title="Класс 2-й смены (данные класса)">2 смена</span>' : ''}
        ${dotHtml}
      </button>
    `;
  }).join('');
}
function renderSchoolStatusChips(visibleClasses, activeClassId, allLoads, allLessons) {
  if (!visibleClasses || !visibleClasses.length) return '';
  return `
    <div class="ov-school-chips" style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px;">
      ${visibleClasses.map(c => {
        const id = Number(c.id);
        const cL = (allLoads || []).filter(l => Number(l.class_id) === id);
        const planMap = (c && c.plan_hours_map) || {};
        // B20: чип читает единый источник __schedCellIssues (те же проверки, что красят ячейки)
        const checks = (typeof schedClassChecks === 'function') ? schedClassChecks(id) : { conflictCount: 0, clarifyCount: 0 };
        // У13: честность — часы в корзине класса (не всё размещено) из classes[].hours_basket (единый запрос БД в get_loads_context).
        const basketHours = Number((c && c.hours_basket) || 0);
        const chip = classChipStatus(cL, planMap, checks.conflictCount, checks.clarifyCount, basketHours);

        const isSel = id === Number(activeClassId);
        const ring = isSel ? 'box-shadow:0 0 0 2px #0f172a;font-weight:700;' : 'font-weight:500;';
        const dotHtml = classChipConflictDot(chip.conflictCount, chip.status);
        const tip = classChipTooltip(chip);

        return `
          <button
            type="button"
            class="ov-school-chip ${isSel ? 'is-selected' : ''}"
            data-pick-class-id="${id}"
            title="${esc(tip)}"
            style="display:inline-flex;align-items:center;gap:4px;padding:2px 7px;font-size:11.5px;line-height:1.15;border-radius:6px;cursor:pointer;${getScheduleChipStyle(chip.status, isSel)}"
          >
            <span>${esc(c.label)}</span>
            ${dotHtml}
          </button>
        `;
      }).join('')}
    </div>
  `;
}

function getPairAvailabilityReason(item, pairCheck, cls, day, slot, cfg, classLessons, classLoads) {
  if (!item || Number(item.remaining || 0) < 2) {
    return `двойка требует 2 ч, осталось ${Number(item?.remaining || 0)}`;
  }
  const dayNum = Number(day), slotNum = Number(slot);
  // Второй слот пары: мягкие конфликты/неявки словами (бог битвы — постановку не блокируют).
  let secondSlot = pairCheck && pairCheck.secondSlot != null ? pairCheck.secondSlot : null;
  if (secondSlot == null && cls && cfg) {
    const allowed = Array.from(getClassShiftSlotSet(cls, cfg)).sort((a, b) => a - b);
    const idx = allowed.indexOf(slotNum);
    if (idx !== -1 && idx < allowed.length - 1 && Number(allowed[idx + 1]) === slotNum + 1) secondSlot = allowed[idx + 1];
  }
  if (secondSlot != null && pairCheck && pairCheck.ok) {
    const secConf = schedPlacementConflictTexts(item, cls, dayNum, secondSlot);
    const secOff = schedTeacherOffTexts(item, cls, dayNum, secondSlot);
    const secParts = [...secConf, ...secOff];
    if (secParts.length) return `для двойки во втором слоте ${secondSlot}: ${secParts.join(' · ')}`;
  }
  if (pairCheck && !pairCheck.ok) {
    if (pairCheck.blockedSlot != null) {
      return `для двойки занят слот ${pairCheck.blockedSlot}: ${pairCheck.blockedName || 'урок'}`;
    }
    const r = pairCheck.reason || 'двойка сюда недоступна';
    return r.indexOf('двойк') === -1 ? `для двойки ${r}` : r;
  }
  return '';
}

async function removeCellLessonGroup(classId, day, slot, lessonId = 0, loadId = 0) {
  const cid = Number(classId);
  const targetDay = Number(day);
  const targetSlot = Number(slot);
  const allLoads = __schedState?.loads || [];
  const allLessons = __schedState?.lessons || [];
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));

  // «Убрать» адресуется к ОДНОЙ записи lessons (id). Половинки деления в ячейке снимаем атомарно.
  // «Режим пары» (pair_mode=2, «обязательно двойкой») — пара снимается целиком; обычные одиночки и «×2» не склеиваем.
  let clicked = null;
  if (lessonId) clicked = classLessons.find(ls => Number(ls.id) === Number(lessonId));
  if (!clicked && loadId) clicked = classLessons.find(ls => Number(ls.day) === targetDay && Number(ls.slot) === targetSlot && Number(ls.load_id) === Number(loadId));
  if (!clicked) {
    const byCell = classLessons.filter(ls => Number(ls.day) === targetDay && Number(ls.slot) === targetSlot);
    clicked = byCell[0] || null;
  }
  if (!clicked) return;

  const clickedLoadId = Number(clicked.load_id);
  const parentById = new Map(classLoads.map(l => [Number(l.id), l.parent_load_id != null ? Number(l.parent_load_id) : null]));
  const familyLoadIds = new Set();
  if (!isNaN(clickedLoadId) && clickedLoadId !== 0) {
    familyLoadIds.add(clickedLoadId);
    const pid = parentById.get(clickedLoadId);
    if (pid != null) familyLoadIds.add(pid);
    for (const l of classLoads) {
      const lp = parentById.get(Number(l.id));
      if (lp === clickedLoadId) familyLoadIds.add(Number(l.id));
      if (pid != null && lp === pid) familyLoadIds.add(Number(l.id));
    }
  }
  const isPairMode = !isNaN(clickedLoadId) && clickedLoadId !== 0 && schedPairFamilyLoadIds(clickedLoadId).size > 0;

  // Д2: «пара предметов» (subject_pairs) — обе нагрузки пары в ячейке снимаем/переносим целиком.
  if (!isNaN(clickedLoadId) && clickedLoadId !== 0) {
    const cpp = classLoads.find(l => Number(l.id) === clickedLoadId && l.pair_id != null);
    if (cpp) {
      const pp = Number(cpp.pair_id);
      classLoads.forEach(l => { if (Number(l.pair_id) === pp) familyLoadIds.add(Number(l.id)); });
    }
  }

  const familyJoint = familyLoadIds.size > 1;

  const slotsToRemove = new Set([targetSlot]);
  if (isPairMode || familyJoint) {
    const sameDaySlots = Array.from(
      new Set(classLessons.filter(ls => Number(ls.day) === targetDay && familyLoadIds.has(Number(ls.load_id))).map(ls => Number(ls.slot)))
    ).sort((a, b) => a - b);
    const pos = sameDaySlots.indexOf(targetSlot);
    if (pos !== -1) {
      if (pos > 0 && sameDaySlots[pos - 1] === targetSlot - 1) slotsToRemove.add(targetSlot - 1);
      if (pos < sameDaySlots.length - 1 && sameDaySlots[pos + 1] === targetSlot + 1) slotsToRemove.add(targetSlot + 1);
    }
  }

  const remainingClassLessons = classLessons.filter(ls => {
    if (Number(ls.day) !== targetDay || !slotsToRemove.has(Number(ls.slot))) return true; // вне ячейки не трогаем
    const inFamily = familyLoadIds.has(Number(ls.load_id));
    if (isPairMode) return !inFamily; // пара целиком
    if (Number(ls.id) === Number(lessonId)) return false; // одна запись по id
    if (!lessonId && Number(ls.load_id) === clickedLoadId) return false; // без id — по нагрузке в ячейке
    if (familyLoadIds.size > 1 && inFamily) return false; // атомарность половинок в ячейке
    return true;
  });
  const otherClassLessons = allLessons.filter(ls => !schedLessonBelongsToClass(ls, cid, loadIds));

  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') {
    showSchedToast('Метод set_class_lessons недоступен');
    return;
  }

  pushSchedUndoSnapshot();
  const res = await api.set_class_lessons(cid, remainingClassLessons);
  if (!res || res.ok === false) {
    showSchedToast(res?.error || 'Не удалось убрать урок');
    return;
  }

  __schedState.lessons = [...otherClassLessons, ...remainingClassLessons];
  // Ф3: сетка рендерится из БД (источник правды).
  await reloadSchedState(cid);
  __schedArbitraryTarget = null;
  showSchedToast('Урок снят');
  renderScheduleView();
}

async function setCellRoom(classId, day, slot, roomId, targetLoadId = null) {
  const cid = Number(classId);
  const targetDay = Number(day);
  const targetSlot = Number(slot);
  const rid = roomId == null || roomId === '' ? null : Number(roomId);
  const roomsMap = new Map((__schedState?.rooms || []).map(r => [Number(r.id), r.name]));
  const rName = rid != null ? (roomsMap.get(rid) || '') : '';

  const allLoads = __schedState?.loads || [];
  const allLessons = __schedState?.lessons || [];
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const otherClassLessons = allLessons.filter(ls => !schedLessonBelongsToClass(ls, cid, loadIds));

  const updatedClassLessons = allLessons
    .filter(ls => schedLessonBelongsToClass(ls, cid, loadIds))
    .map(ls => {
      const sameCell = Number(ls.day) === targetDay && Number(ls.slot) === targetSlot;
      const matchesLoad = targetLoadId == null || Number(ls.load_id) === Number(targetLoadId);
      if (sameCell && matchesLoad) {
        return { ...ls, room_id: rid, room_name: rName };
      }
      return ls;
    });

  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') {
    showSchedToast('Метод set_class_lessons недоступен');
    return;
  }

  pushSchedUndoSnapshot();
  const res = await api.set_class_lessons(cid, updatedClassLessons);
  if (!res || res.ok === false) {
    showSchedToast(res?.error || 'Не удалось сменить кабинет');
    return;
  }

  __schedState.lessons = [...otherClassLessons, ...updatedClassLessons];
  // Ф3: сетка рендерится из БД (источник правды).
  await reloadSchedState(cid);
  renderScheduleView();
  refreshSchedOccupiedPopover();
}
function startMoveLessonAt(classId, day, slot, lessonId = 0, loadId = 0) {
  const cid = Number(classId);
  const targetDay = Number(day);
  const targetSlot = Number(slot);
  const lid = Number(lessonId);
  const clid = Number(loadId);
  const allLoads = __schedState?.loads || [];
  const allLessons = __schedState?.lessons || [];
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));

  // «Переместить» адресуется к ОДНОЙ записи lessons (id). Половинки деления в ячейке переносим атомарно.
  // «Режим пары» (pair_mode=2) — пара переносится целиком; обычные одиночки и «×2» не склеиваем.
  let clicked = null;
  if (lid) clicked = classLessons.find(ls => Number(ls.id) === lid);
  if (!clicked && clid) clicked = classLessons.find(ls => Number(ls.day) === targetDay && Number(ls.slot) === targetSlot && Number(ls.load_id) === clid);
  if (!clicked) {
    const byCell = classLessons.filter(ls => Number(ls.day) === targetDay && Number(ls.slot) === targetSlot);
    clicked = byCell[0] || null;
  }
  if (!clicked) return;

  const clickedLoadId = Number(clicked.load_id);
  const parentById = new Map(classLoads.map(l => [Number(l.id), l.parent_load_id != null ? Number(l.parent_load_id) : null]));
  const familyLoadIds = new Set();
  if (!isNaN(clickedLoadId) && clickedLoadId !== 0) {
    familyLoadIds.add(clickedLoadId);
    const pid = parentById.get(clickedLoadId);
    if (pid != null) familyLoadIds.add(pid);
    for (const l of classLoads) {
      const lp = parentById.get(Number(l.id));
      if (lp === clickedLoadId) familyLoadIds.add(Number(l.id));
      if (pid != null && lp === pid) familyLoadIds.add(Number(l.id));
    }
  }
  const isPairMode = !isNaN(clickedLoadId) && clickedLoadId !== 0 && schedPairFamilyLoadIds(clickedLoadId).size > 0;

  if (!isNaN(clickedLoadId) && clickedLoadId !== 0) {
    const clp = classLoads.find(l => Number(l.id) === clickedLoadId && l.pair_id != null);
    if (clp) { const pp = Number(clp.pair_id); classLoads.forEach(l => { if (Number(l.pair_id) === pp) familyLoadIds.add(Number(l.id)); }); }
  }
  let sourceSlots = [targetSlot];
  if (isPairMode || familyLoadIds.size > 1) {
    const sameDaySlots = Array.from(
      new Set(classLessons.filter(ls => Number(ls.day) === targetDay && familyLoadIds.has(Number(ls.load_id))).map(ls => Number(ls.slot)))
    ).sort((a, b) => a - b);
    const idx = sameDaySlots.indexOf(targetSlot);
    if (idx !== -1) {
      if (idx < sameDaySlots.length - 1 && sameDaySlots[idx + 1] === targetSlot + 1) sourceSlots = [targetSlot, targetSlot + 1];
      else if (idx > 0 && sameDaySlots[idx - 1] === targetSlot - 1) sourceSlots = [targetSlot - 1, targetSlot];
    }
  }

  const movingEntries = classLessons.filter(ls => {
    if (Number(ls.day) !== targetDay || !sourceSlots.includes(Number(ls.slot))) return false;
    if (isPairMode) return familyLoadIds.has(Number(ls.load_id)); // пара целиком
    if (familyLoadIds.size > 1) return familyLoadIds.has(Number(ls.load_id)); // половинки в ячейке вместе
    if (lid) return Number(ls.id) === lid; // одна запись по id
    return Number(ls.load_id) === clickedLoadId; // без id — по нагрузке в ячейке
  });
  if (!movingEntries.length) return;

  __schedMoveSource = {
    classId: cid,
    day: targetDay,
    slots: sourceSlots,
    isPair: sourceSlots.length === 2,
    entries: movingEntries,
  };
  __schedOccupiedMenu = null;
  __schedPlacementTarget = null;
  removePlacementPopover();
  showSchedToast(
    sourceSlots.length === 2
      ? 'Выберите верхнюю ячейку для переноса пары (Esc — отмена)'
      : 'Выберите целевую ячейку для переноса (Esc — отмена)'
  );
  renderScheduleView();
}

async function commitMoveLessonTo(destClassId, destDay, destSlot) {
  const src = __schedMoveSource;
  if (!src) return false;

  const cid = Number(destClassId);
  const targetDay = Number(destDay);
  const topSlot = Number(destSlot);
  const classes = __schedState?.classes || [];
  const cls = classes.find(c => Number(c.id) === cid);
  if (!cls) return false;

  const cfg = readSchoolSettings();
  const allowedSlots = Array.from(getClassShiftSlotSet(cls, cfg)).sort((a, b) => a - b);
  const destSlots = [topSlot];

  if (src.isPair) {
    const pos = allowedSlots.indexOf(topSlot);
    if (pos === -1) {
      showSchedToast('Перенос отменён: слот вне смены класса');
      __schedMoveSource = null;
      renderScheduleView();
      return true;
    }
    if (pos === allowedSlots.length - 1) {
      showSchedToast('Двойка не влезает: это последний урок смены');
      __schedMoveSource = null;
      renderScheduleView();
      return true;
    }
    const nextSlot = allowedSlots[pos + 1];
    if (nextSlot !== topSlot + 1) {
      showSchedToast('Перенос отменён: пара не может идти через стык смен');
      __schedMoveSource = null;
      renderScheduleView();
      return true;
    }
    destSlots.push(nextSlot);
  }

  const allLoads = __schedState?.loads || [];
  const allLessons = __schedState?.lessons || [];
  const classLoads = allLoads.filter(l => Number(l.class_id) === cid);
  const loadById = new Map(classLoads.map(l => [Number(l.id), l]));
  const loadIds = new Set(classLoads.map(l => Number(l.id)));
  const classLessons = allLessons.filter(ls => schedLessonBelongsToClass(ls, cid, loadIds));

  // Исключаем сами переносимые записи, чтобы проверить занятость целевых слотов
  const srcKeys = new Set(src.entries.map(e => `${Number(e.load_id)}:${Number(e.day)}:${Number(e.slot)}`));
  const remainingWithoutMoved = classLessons.filter(
    ls => !srcKeys.has(`${Number(ls.load_id)}:${Number(ls.day)}:${Number(ls.slot)}`)
  );

  const blocking = remainingWithoutMoved.filter(
    ls => Number(ls.day) === targetDay && destSlots.includes(Number(ls.slot))
  );
  if (blocking.length) {
    const dayName = cfg.days[targetDay - 1] || `День ${targetDay}`;
    const details = blocking.map(b => {
      const ld = loadById.get(Number(b.load_id)) || {};
      const subj = ld.short_name || ld.subject_name || 'урок';
      return `${dayName}, ${b.slot} слот у ${cls.label} — ${subj}`;
    });
    showSchedToast(`Перенос отменён: занято (${details.join('; ')})`);
    __schedMoveSource = null;
    if (src.isPair) {
      const occKeys = new Set(remainingWithoutMoved.filter(ls => Number(ls.day) === targetDay).map(ls => `${Number(ls.day)}:${Number(ls.slot)}`));
      __schedFreeSlots = allowedSlots.filter(s => { const i = allowedSlots.indexOf(s); if (i < 0 || i === allowedSlots.length - 1) return false; const s2 = allowedSlots[i + 1]; return Number(s2) === Number(s) + 1 && !occKeys.has(`${targetDay}:${s}`) && !occKeys.has(`${targetDay}:${s2}`); }).map(s => ({ classId: cid, day: targetDay, slot: s }));
    } else {
      const occKeys = new Set(remainingWithoutMoved.filter(ls => Number(ls.day) === targetDay).map(ls => `${Number(ls.day)}:${Number(ls.slot)}`));
      __schedFreeSlots = allowedSlots.filter(s => !occKeys.has(`${targetDay}:${s}`)).map(s => ({ classId: cid, day: targetDay, slot: s }));
    }
    renderScheduleView();
    return true;
  }

  // Строим новые записи на целевые слоты
  const movedEntries = [];
  if (src.isPair) {
    const slotOffsets = new Map();
    src.slots.forEach((sSlot, i) => slotOffsets.set(sSlot, destSlots[i]));
    for (const e of src.entries) {
      const mappedSlot = slotOffsets.get(Number(e.slot)) ?? topSlot;
      movedEntries.push({
        ...e,
        day: targetDay,
        slot: mappedSlot,
      });
    }
  } else {
    for (const e of src.entries) {
      movedEntries.push({
        ...e,
        day: targetDay,
        slot: topSlot,
      });
    }
  }

  const mergedClassLessons = [...remainingWithoutMoved, ...movedEntries];
  const otherClassLessons = allLessons.filter(ls => !schedLessonBelongsToClass(ls, cid, loadIds));

  pushSchedUndoSnapshot();
  const api = await waitForApi();
  if (!api || typeof api.set_class_lessons !== 'function') {
    showSchedToast('Метод set_class_lessons недоступен');
    return true;
  }

  const res = await api.set_class_lessons(cid, mergedClassLessons);
  if (!res || res.ok === false) {
    showSchedToast(res?.error || 'Не удалось сохранить перенос');
    return true;
  }

  __schedFreeSlots = [];
  __schedState.lessons = [...otherClassLessons, ...mergedClassLessons];
  // Ф3: сетка рендерится из БД (источник правды).
  await reloadSchedState(cid);
  __schedMoveSource = null;
  __schedSelectedCell = { classId: cid, day: targetDay, slot: topSlot };
  showSchedToast('Урок перенесён');
  renderScheduleView();
  return true;
}

function evaluateScheduleDiagnostics(visibleClasses, allLoads, allLessons) {
  const loadByIdAll = new Map((allLoads || []).map(l => [Number(l.id), l]));
  const classByIdAll = new Map((__schedState?.classes || []).map(c => [Number(c.id), c]));
  const visibleClassIds = new Set((visibleClasses || []).map(c => Number(c.id)));
  const visibleLoadIds = new Set(
    (allLoads || []).filter(l => visibleClassIds.has(Number(l.class_id))).map(l => Number(l.id))
  );

  const cellIssues = new Map(); // `${classId}:${day}:${slot}` -> { conflicts: [], clarifies: [] }
  const unavailByKey = new Map((__schedState?.class_unavailability || []).map(
    u => [`${Number(u.class_id)}:${Number(u.day)}:${Number(u.lesson_no)}`, true]
  ));
  const teacherOffMap = schedTeacherOffMap(__schedState);
  // О3: оперативные правила (замены, недоступности, закрытые дни) — те же проверки, что красят ячейки.
  const opRules = schedOpRules(__schedState);
  // О3: эффективный педагог (с учётом замены) для урока нагрузки в день.
  const effTeacher = (loadId, day) => schedEffectiveTeacher(loadByIdAll, opRules, loadId, day);
  const pushIssue = (cid, day, slot, kind, msg) => {
    const k = `${Number(cid)}:${Number(day)}:${Number(slot)}`;
    if (!cellIssues.has(k)) cellIssues.set(k, { conflicts: [], clarifies: [], windows: [] });
    const bucket = cellIssues.get(k);
    if (kind === 'conflict' && !bucket.conflicts.includes(msg)) bucket.conflicts.push(msg);
    if (kind === 'clarify' && !bucket.clarifies.includes(msg)) bucket.clarifies.push(msg);
    // П1.4 окна: помечаем ячейку оранжевым как «уточнение», но НЕ считаем в счётчике «Уточнить» (только П1.1-П1.3)
    if (kind === 'window' && !bucket.windows.includes(msg)) bucket.windows.push(msg);
  };

  // Индекс всех занятий по (day, slot) по всей школе
  const allBySlot = new Map();
  for (const ls of (allLessons || [])) {
    const key = `${Number(ls.day)}:${Number(ls.slot)}`;
    if (!allBySlot.has(key)) allBySlot.set(key, []);
    allBySlot.get(key).push(ls);
  }

  for (const cid of visibleClassIds) {
    const cls = classByIdAll.get(cid);
    const cLoads = (allLoads || []).filter(l => Number(l.class_id) === cid);
    const cLoadIds = new Set(cLoads.map(l => Number(l.id)));
    const cLessons = (allLessons || []).filter(ls => cLoadIds.has(Number(ls.load_id)));

    // 1. Половинки одной нагрузки в разных слотах
    const childrenByParent = new Map();
    for (const l of cLoads) {
      if (l.parent_load_id != null) {
        const pid = Number(l.parent_load_id);
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(Number(l.id));
      }
    }
    for (const [parentId, subIds] of childrenByParent.entries()) {
      const subSet = new Set(subIds);
      const bySlot = new Map();
      for (const ls of cLessons) {
        if (subSet.has(Number(ls.load_id))) {
          const key = `${Number(ls.day)}:${Number(ls.slot)}`;
          if (!bySlot.has(key)) bySlot.set(key, []);
          bySlot.get(key).push(ls);
        }
      }
      // B11: в каждом слоте, где стоит хоть одна половинка родителя, должны стоять ВСЕ
      // половинки (иначе «Половины должны идти одновременно»). Разные слоты с полным
      // набором половинок (несколько постановок деления в неделю/день) — норма, не конфликт.
      for (const [key, rows] of bySlot) {
        const present = new Set(rows.map(r => Number(r.load_id)));
        if (present.size < subSet.size) {
          for (const ps of rows) {
            pushIssue(cid, ps.day, ps.slot, 'conflict', 'Половины должны идти одновременно');
          }
        }
      }
    }

    // 1б. У класса один урок на слот (В18): половины одного деления (общий parent_load_id) — один
    // урок класса, можно; пары предметов (общий pair_id) — можно (место под Д1.2). Остальное — конфликт с нейтральной причиной (В13).
    const cellRowsMap = new Map();
    for (const ls of cLessons) {
      const k = `${Number(ls.day)}:${Number(ls.slot)}`;
      if (!cellRowsMap.has(k)) cellRowsMap.set(k, []);
      cellRowsMap.get(k).push(ls);
    }
    const loadsByIdCls = new Map((allLoads || []).filter(l => Number(l.class_id) === cid).map(l => [Number(l.id), l]));
    for (const [k, rows] of cellRowsMap) {
      if (rows.length < 2) continue;
      const leg = schedCellRowsCompat(rows, loadsByIdCls);
      if (!leg.ok) {
        const parts = k.split(':');
        pushIssue(cid, Number(parts[0]), Number(parts[1]), 'conflict', leg.reason);
      }
    }

    // 2. По дням: учитель, кабинет, составы, pair_mode, 3 раза в день, окна
    const byDay = new Map();
    for (const ls of cLessons) {
      const d = Number(ls.day);
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(ls);
    }

    for (const [dayNum, dayLessons] of byDay.entries()) {
      // Подсчёт количества уроков предмета в день
      // B11: считаем РАЗНЫЕ слоты (ячейки), где предмет встречается, а не число строк-нагрузок:
      // половины одного деления стоят в ОДНОЙ ячейке — это один урок предмета, а не два.
      const subjSlotsInDay = new Map();
      for (const ls of dayLessons) {
        const ld = loadByIdAll.get(Number(ls.load_id));
        const sid = ld ? Number(ld.subject_id) : null;
        if (sid != null) {
          if (!subjSlotsInDay.has(sid)) subjSlotsInDay.set(sid, new Set());
          subjSlotsInDay.get(sid).add(String(ls.slot));
        }
      }

      // Проверка каждого занятия в слоте
      const bySlot = new Map();
      for (const ls of dayLessons) {
        const sl = Number(ls.slot);
        if (!bySlot.has(sl)) bySlot.set(sl, []);
        bySlot.get(sl).push(ls);
      }

      for (const [sl, slotList] of bySlot.entries()) {
        // К6: класс недоступен в этот слот — урок не должен стоять
        if (unavailByKey.has(`${cid}:${dayNum}:${sl}`) && slotList.length) {
          pushIssue(cid, dayNum, sl, 'conflict', 'Класс: недоступность в этот слот (К6) — урок не должен стоять');
        }

        // Составы половинок внутри одного слота этого класса
        const splitEntries = slotList
          .map(ls => ({ ls, ld: loadByIdAll.get(Number(ls.load_id)) }))
          .filter(x => x.ld && x.ld.parent_load_id != null);

        if (splitEntries.length >= 2) {
          for (let i = 0; i < splitEntries.length; i++) {
            for (let j = i + 1; j < splitEntries.length; j++) {
              const a = splitEntries[i].ld;
              const b = splitEntries[j].ld;
              if (Number(a.parent_load_id) === Number(b.parent_load_id)) continue;
              const compA = String(a.comp_key || '');
              const compB = String(b.comp_key || '');
              if (compA && compB && compA !== compB) {
                pushIssue(cid, dayNum, sl, 'conflict', `Разные составы (${compA} и ${compB}) в одном слоте`);
              } else if (compA === compB && a.half_no != null && b.half_no != null && Number(a.half_no) === Number(b.half_no)) {
                pushIssue(cid, dayNum, sl, 'conflict', 'Те же дети: обе половины первые');
              }
            }
          }
        }

        for (const ls of slotList) {
          const ld = loadByIdAll.get(Number(ls.load_id));
          if (!ld) continue;

          const tid = ld.teacher_id != null ? Number(ld.teacher_id) : null;
          const rid = ls.room_id != null ? Number(ls.room_id) : null;
          // О3: эффективный педагог урока — с учётом оперативной замены в этот день (его часы считаются у заместителя).
          const effT = effTeacher(Number(ls.load_id), dayNum);
          const effTid = effT.id != null ? Number(effT.id) : null;
          const effTname = String(effT.name || 'Учитель').trim();
          const sameSlotSchool = allBySlot.get(`${dayNum}:${sl}`) || [];

          // Педагог недоступен в этот слот (teacher_off) — конфликт «педагог недоступен» (красная клетка/счётчик),
          // но постановку НЕ блокируем (серая причина в меню, а не красный запрет). wholeDay тоже ловим.
          // О3: у заменённого урока проверяем заместителя, а не исходного педагога.
          if (effTid != null && teacherOffMap) {
            const tdmap = teacherOffMap.get(effTid);
            const td = tdmap ? tdmap.get(dayNum) : null;
            if (td && (td.wholeDay.has(dayNum) || td.slots.has(sl))) {
              const tsn = effTname.split(/\s+/)[0] || 'Учитель';
              pushIssue(cid, dayNum, sl, 'conflict', `${tsn}: недоступность в этот слот`);
            }
          }

          // О3: оперативная недоступность кабинета/педагога/класса и закрытый день для всей школы —
          // урок в запрещённом месте (красная клетка/счётчик), постановку НЕ блокируем (бог битвы).
          if (rid != null) {
            const oRoom = opRules.room.get(rid);
            const oRoomD = oRoom ? oRoom.get(dayNum) : null;
            if (oRoomD && (oRoomD.wholeDay.has(dayNum) || oRoomD.slots.has(sl))) {
              pushIssue(cid, dayNum, sl, 'conflict', `оперативное правило: кабинет ${ls.room_name || rid} недоступен в этот слот`);
            }
          }
          if (effTid != null) {
            const oTeach = opRules.teacher.get(effTid);
            const oTeachD = oTeach ? oTeach.get(dayNum) : null;
            if (oTeachD && (oTeachD.wholeDay.has(dayNum) || oTeachD.slots.has(sl))) {
              const tsn = effTname.split(/\s+/)[0] || 'Педагог';
              pushIssue(cid, dayNum, sl, 'conflict', `оперативное правило: педагог ${tsn} недоступен в этот слот`);
            }
          }
          const oClsM = opRules.class.get(cid);
          const oClsD = oClsM ? oClsM.get(dayNum) : null;
          if (oClsD && (oClsD.wholeDay.has(dayNum) || oClsD.slots.has(sl))) {
            pushIssue(cid, dayNum, sl, 'conflict', 'оперативное правило: класс недоступен в этот слот');
          }
          const oSch = opRules.school.get(dayNum);
          if (oSch && (oSch.wholeDay.has(dayNum) || oSch.slots.has(sl))) {
            pushIssue(cid, dayNum, sl, 'conflict', 'оперативное правило: день/слот закрыт для всех — снимите урок (Del) или пересоберите');
          }

          for (const other of sameSlotSchool) {
            if (cLoadIds.has(Number(other.load_id))) continue;
            const oLd = loadByIdAll.get(Number(other.load_id));
            if (!oLd) continue;
            // О3: у «чужого» урока тоже учитываем замену — конфликт заместителя красим с именем заместителя.
            const oEff = effTeacher(Number(other.load_id), dayNum);
            const oEffTid = oEff.id != null ? Number(oEff.id) : null;
            const oCls = classByIdAll.get(Number(oLd.class_id));
            const oClsLabel = oCls ? oCls.label : 'другом классе';

            if (effTid != null && oEffTid != null && Number(oEffTid) === Number(effTid)) {
              const tSurname = effTname.split(/\s+/)[0] || 'Учитель';
              pushIssue(cid, dayNum, sl, 'conflict', `${tSurname}: занято у ${oClsLabel}`);
            }
            if (rid != null && other.room_id != null && Number(other.room_id) === rid) {
              pushIssue(cid, dayNum, sl, 'conflict', `Кабинет ${ls.room_name || rid}: занято у ${oClsLabel}`);
            }
          }

          // Жёлтые проверки: 3 раза в день и pair_mode
          const sid = Number(ld.subject_id);
          const subjTitle = ld.short_name || ld.subject_name || 'Предмет';
          if ((subjSlotsInDay.get(sid)?.size || 0) >= 3) {
            pushIssue(cid, dayNum, sl, 'clarify', `${subjTitle}: 3 и более раз в день`);
          }

          const pm = Number(ld.pair_mode || 0);
          const sameSubjSlots = dayLessons
            .filter(x => {
              const xLd = loadByIdAll.get(Number(x.load_id));
              return xLd && Number(xLd.subject_id) === sid;
            })
            .map(x => Number(x.slot));
          const hasAdjacentSame = sameSubjSlots.includes(sl - 1) || sameSubjSlots.includes(sl + 1);
          if (pm === 1 && hasAdjacentSame) {
            pushIssue(cid, dayNum, sl, 'clarify', `${subjTitle}: сдваивать не рекомендуется`);
          }
          if (pm === 2 && !hasAdjacentSame) {
            pushIssue(cid, dayNum, sl, 'clarify', `${subjTitle}: должен идти двойкой`);
          }
        }
      }

      // Окна у класса: пустые слоты строго между первым и последним занятым слотом дня
      const occupiedSlots = Array.from(bySlot.keys()).sort((a, b) => a - b);
      if (occupiedSlots.length >= 2) {
        const minS = occupiedSlots[0];
        const maxS = occupiedSlots[occupiedSlots.length - 1];
        for (let s = minS + 1; s < maxS; s++) {
          if (!bySlot.has(s)) {
            pushIssue(cid, dayNum, s, 'window', 'Окно между уроками');
          }
        }
      }
    }
  }

  let conflictCells = 0;
  let clarifyCells = 0;
  for (const [, val] of cellIssues.entries()) {
    if (val.conflicts.length > 0) conflictCells += 1;
    else if (val.clarifies.length > 0) clarifyCells += 1;
  }

  const totalPlaced = (allLessons || []).filter(ls => visibleLoadIds.has(Number(ls.load_id))).length;
  const canPlace = Math.max(0, totalPlaced - conflictCells - clarifyCells);

  return {
    totalPlaced,
    canPlace,
    clarify: clarifyCells,
    conflict: conflictCells,
    cellIssues,
  };
}

// А16 (окно автогенерации): проброс модульных функций runSchedSolveBasket на window, чтобы ui/autogen_win.js
// (отдельный модуль, загружается после schedule_grid.js) мог запускать решатель без дублирования apply/undo/Ф3-логики.
window.__schedSolveInWindow = false;
window.__schedSolveMaxTime = window.__schedSolveMaxTime || null;
window.__schedSolveToken = null;
window.__schedSolveRunBtn = null;
window.__schedSolveOnFinish = null;
window.__schedSolveOnError = null;
window.__schedSolveOnFinally = null;
window.runSchedSolveBasket = runSchedSolveBasket;
window.schedSolveTimerStart = schedSolveTimerStart;
window.schedSolveTimerStop = schedSolveTimerStop;
window.schedSolveUpdateModeNote = schedSolveUpdateModeNote;
window.schedSolveCurrentMode = schedSolveCurrentMode;
window.schedSolveCurrentRooms = schedSolveCurrentRooms;
window.schedSolveSavePrefs = schedSolveSavePrefs;
window.schedSolveSyncControls = schedSolveSyncControls;
window.schedSolveSyncButton = schedSolveSyncButton;
window.schedSolveFetchLimit = schedSolveFetchLimit;
window.schedSolvePutLimit = schedSolvePutLimit;
// А16: окно автогенерации — настройки, запуск, прогресс и итоги в ОДНОМ растягиваемом окне (модуль внутри schedule_grid, общий scope).
// Тулбар разгружен: режим / «Кабинеты» / ручной лимит А10 / кнопка «конфликты» убраны с тулбара.
// Точка входа в проблемы: счётчики под сеткой (не трогаем) + это окно (итоги, «Подробнее»).
function schedAutogenEsc(v) { return (v == null) ? '' : String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
// У11: клик по красной строке «не разместил» — переход к классу (как из счётчика под сеткой): вид класса + закрыть окно отчёта.
function schedAutogenJumpToClass(cid) {
  var id = parseInt(cid, 10);
  if (!id) return;
  if (typeof __schedClassId !== 'undefined') __schedClassId = id;
  if (typeof __schedViewMode !== 'undefined') __schedViewMode = 'class';
  if (typeof schedAutogenClose === 'function') schedAutogenClose();
  else if (typeof renderScheduleView === 'function') renderScheduleView();
}
function schedAutogenSaveSize() {
  var c = document.getElementById('schedAutogenCard');
  if (!c) return;
  var w = c.style.width, h = c.style.height;
  if (!w && !h) return;
  try { window.localStorage.setItem('schedAutogenSize', (w || '') + ',' + (h || '')); } catch (e) {}
}
function schedAutogenRestoreSize() {
  var c = document.getElementById('schedAutogenCard');
  if (!c) return;
  var saved = null;
  try { saved = window.localStorage.getItem('schedAutogenSize'); } catch (e) {}
  if (saved && String(saved).indexOf(',') > -1) {
    var p = String(saved).split(',');
    var w = parseInt(p[0], 10), h = parseInt(p[1], 10);
    if (w && w >= 480) c.style.width = w + 'px';
    if (h && h >= 420) c.style.height = h + 'px';
  }
  if (!c.style.width) c.style.width = 'min(740px, 94vw)';
  if (!c.style.height) c.style.height = 'min(720px, 86vh)';
}
var __schedAutogenSizeTick = null;
function schedAutogenStartSizeTick() {
  if (__schedAutogenSizeTick) clearInterval(__schedAutogenSizeTick);
  __schedAutogenSizeTick = setInterval(schedAutogenSaveSize, 800);
}
function schedAutogenStopSizeTick() {
  if (__schedAutogenSizeTick) { clearInterval(__schedAutogenSizeTick); __schedAutogenSizeTick = null; }
  schedAutogenSaveSize();
}
function schedAutogenBuild() {
  if (document.getElementById('schedAutogenBackdrop')) return;
  document.body.insertAdjacentHTML('beforeend',
    '<div id="schedAutogenBackdrop" class="modal-backdrop sched-autogen-backdrop" style="z-index:10010;">' +
      '<div id="schedAutogenCard" class="modal-card sched-autogen-card" role="dialog" aria-modal="true" data-resizable="1">' +
        '<div class="sched-autogen-top"><strong id="schedAutogenHead">Автогенерация</strong><button type="button" class="modal-close" id="schedAutogenCloseBtn" title="Закрыть (Esc)">X</button></div>' +
        '<div class="sched-autogen-body" id="schedAutogenBody" data-pane="settings"></div>' +
        '<div class="sched-autogen-foot" id="schedAutogenFoot"></div>' +
      '</div></div>');
  schedAutogenBindShell();
  schedAutogenStartSizeTick();
}
function schedAutogenPane(name) {
  var body = document.getElementById('schedAutogenBody'), foot = document.getElementById('schedAutogenFoot');
  if (!body || !foot) return;
  body.setAttribute('data-pane', name);
  if (name === 'settings') schedAutogenRenderSettings(body, foot);
  else if (name === 'progress') schedAutogenRenderProgress(body, foot);
}
window.schedAutogenOpen = function () {
  if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();
  if (document.getElementById('schedAutogenBackdrop')) { schedAutogenClose(); return; }
  schedAutogenBuild();
  schedAutogenRestoreSize();
  window.__schedSolveInWindow = true;
  schedAutogenPane('settings');
  window.__schedSolveOnFinish = function (o) {
    if (typeof schedAutogenShowResults === 'function') schedAutogenShowResults(o && o.finalSt, o && o.message, o && o.appliedCount);
  };
  window.__schedSolveOnError = function (m) {
    if (typeof schedAutogenError === 'function') schedAutogenError(typeof m === 'string' && m.length ? m : 'Ошибка генерации');
  };
  window.__schedSolveOnFinally = function () {
    if (typeof schedAutogenSetRunning === 'function') schedAutogenSetRunning(false);
  };
  schedAutogenLoadPrefs();
  if (typeof schedSolveSyncButton === 'function') schedSolveSyncButton();
};
window.schedAutogenClose = function () {
  if (typeof schedSolveTimerStop === 'function') schedSolveTimerStop();
  if (window.__schedSolveToken) window.__schedSolveToken.cancelled = true;
  schedAutogenStopSizeTick();
  window.__schedSolveInWindow = false;
  var el = document.getElementById('schedAutogenBackdrop');
  if (el) el.remove();
  if (typeof renderScheduleView === 'function') renderScheduleView();
};
async function schedAutogenLoadPrefs() {
  try { if (typeof schedSolveSyncControls === 'function') await schedSolveSyncControls(); } catch (e) {}
  var t = document.getElementById('schedSolveTimeLimit');
  if (t && typeof schedSolveFetchLimit === 'function') { try { var v = await schedSolveFetchLimit(); if (v != null) t.value = String(v); } catch (e) {} }
  if (t) window.__schedSolveMaxTime = parseInt(t.value, 10) || 900;
  schedAutogenSyncModeNote();
  schedAutogenShowLastLine();
}
function schedAutogenSyncModeNote() {
  var names = { fast: 'Быстрый', balance: 'Баланс', quality: 'Качество' };
  var desc = { fast: 'минимально допустимая эффективность, максимально быстро', balance: 'оптимум по времени и качеству', quality: 'максимум качества, полный лимит без раннего стопа' };
  var m = (typeof schedSolveCurrentMode === 'function') ? schedSolveCurrentMode() : (window.__schedSolveMode || 'quality');
  var seg = document.getElementById('schedAutogenModeSeg');
  if (seg) {
    var btns = seg.querySelectorAll ? seg.querySelectorAll('.sched-mode-btn') : [];
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('is-selected', btns[i].dataset.mode === m);
  }
  var n = document.getElementById('schedAutogenModeHint');
  if (n) n.textContent = desc[m] || '';
  var tw = document.getElementById('schedAutogenTimeWrap');
  if (tw) tw.style.display = (m === 'quality') ? '' : 'none';
}
function schedAutogenSetRunning(running) {
  var rb = document.getElementById('schedAutogenRunBtn');
  if (rb) rb.disabled = running;
  var tl = document.getElementById('schedSolveTimeLimit');
  if (tl) tl.disabled = running;
  var sm = document.getElementById('schedSolveMode');
  if (sm) sm.disabled = running;
  var sr = document.getElementById('schedSolveRooms');
  if (sr) sr.disabled = running;
  window.__schedSolveRunBtn = rb;
}
function schedAutogenRenderSettings(body, foot) {
  var modeSel = '<div class="sched-mode-seg" id="schedAutogenModeSeg" title="Режим меняет только лимит и параметры остановки; модель и правила одинаковы. Время зависит от размера школы — заранее не обещаем.">' +
    '<button type="button" class="sched-mode-btn" data-mode="fast">Быстрый</button>' +
    '<button type="button" class="sched-mode-btn" data-mode="balance">Баланс</button>' +
    '<button type="button" class="sched-mode-btn" data-mode="quality">Качество</button>' +
    '</div>';
  var roomsCb = '<label class="sched-solve-rooms" id="schedAutogenRoomsLabel" title="ВКЛ: решатель учитывает кабинеты и закрепления (медленнее, точнее). ВЫКЛ: кабинеты не входят в модель (быстрее, выше размещаемость), после генерации проставляются по закреплению педагога; уроки без закрепления — прочерк, счётчик в отчёте.">' +
    '<input type="checkbox" id="schedSolveRooms" checked> расставлять кабинеты</label>';
  body.innerHTML =
    '<div class="sched-autogen-pane sched-autogen-settings">' +
      '<div class="sched-autogen-section">' +
        '<div class="sched-autogen-title">Настройки</div>' +
        '<div class="sched-autogen-row"><span>Режим:</span>' + modeSel + '</div>' +
        '<div class="sched-autogen-modehint" id="schedAutogenModeHint"></div>' +
        '<div class="sched-autogen-row">' + roomsCb + '</div>' +
        '<div class="sched-autogen-row" id="schedAutogenTimeWrap"><span>Лимит времени (Качество):</span>' +
          '<select id="schedSolveTimeLimit" class="sched-solve-policy" title="Лимит времени решателя для режима Качество (пресеты Быстрый/Баланс используют свой фиксированный лимит).">' +
            '<option value="15">15 с</option><option value="30">30 с</option><option value="60">1 мин</option><option value="120">2 мин</option><option value="300">5 мин</option><option value="600">10 мин</option><option value="900">15 мин</option></select>' +
        '</div>' +
      '</div>' +
      '<div class="sched-autogen-section">' +
        '<div class="sched-autogen-title">Последняя генерация</div>' +
        '<div class="sched-autogen-hint" id="schedAutogenLastLine">Пока не запускалась в этом окне.</div>' +
      '</div>' +
    '</div>';
  foot.innerHTML = '<button type="button" class="btn btn-primary" id="schedAutogenRunBtn">Запуск</button>';
  schedAutogenBindSettings();
}
function schedAutogenRenderSettings(body, foot) {
  var modeSel = '<div class="sched-mode-seg" id="schedAutogenModeSeg" title="Режим меняет только лимит и параметры остановки; модель и правила одинаковы. Время зависит от размера школы — заранее не обещаем.">' +
    '<button type="button" class="sched-mode-btn" data-mode="fast">Быстрый</button>' +
    '<button type="button" class="sched-mode-btn" data-mode="balance">Баланс</button>' +
    '<button type="button" class="sched-mode-btn" data-mode="quality">Качество</button>' +
    '</div>';
  var roomsCb = '<label class="sched-solve-rooms" id="schedAutogenRoomsLabel" title="ВКЛ: решатель учитывает кабинеты и закрепления (медленнее, точнее). ВЫКЛ: кабинеты не входят в модель (быстрее, выше размещаемость), после генерации проставляются по закреплению педагога; уроки без закрепления — прочерк, счётчик в отчёте.">' +
    '<input type="checkbox" id="schedSolveRooms" checked> расставлять кабинеты</label>';
  body.innerHTML =
    '<div class="sched-autogen-pane sched-autogen-settings">' +
      '<div class="sched-autogen-section">' +
        '<div class="sched-autogen-title">Настройки</div>' +
        '<div class="sched-autogen-row"><span>Режим:</span>' + modeSel + '</div>' +
        '<div class="sched-autogen-modehint" id="schedAutogenModeHint"></div>' +
        '<div class="sched-autogen-row">' + roomsCb + '</div>' +
        '<div class="sched-autogen-row" id="schedAutogenTimeWrap"><span>Лимит времени (Качество):</span>' +
          '<select id="schedSolveTimeLimit" class="sched-solve-policy" title="Лимит времени решателя для режима Качество (пресеты Быстрый/Баланс используют свой фиксированный лимит).">' +
            '<option value="15">15 с</option><option value="30">30 с</option><option value="60">1 мин</option><option value="120">2 мин</option><option value="300">5 мин</option><option value="600">10 мин</option><option value="900">15 мин</option></select>' +
        '</div>' +
      '</div>' +
      '<div class="sched-autogen-section">' +
        '<div class="sched-autogen-title">Последняя генерация</div>' +
        '<div class="sched-autogen-hint" id="schedAutogenLastLine">Пока не запускалась в этом окне.</div>' +
      '</div>' +
    '</div>';
  foot.innerHTML = '<button type="button" class="btn btn-primary" id="schedAutogenRunBtn">Запуск</button>';
  schedAutogenBindSettings();
}
function schedAutogenShowResults (finalSt, message, appliedCount) {
  if (typeof schedSolveTimerStop === 'function') schedSolveTimerStop();
  var st = finalSt || {};
  var placed = st.placed_hours || 0;
  var basketTotal = st.basket_total != null ? st.basket_total : 0;
  var remaining = st.remaining_hours != null ? st.remaining_hours : (parseInt((String(message || '').match(/осталось в корзине[:\\s]*(\\d+)/i) || [])[1], 10) || 0);
  var m = basketTotal > 0 ? basketTotal : (placed + remaining);
  var noRoom = st.lessons_without_room != null ? st.lessons_without_room : 0;
  var modeNames = { fast: 'Быстрый', balance: 'Баланс', quality: 'Качество' };
  var mode = st.mode || window.__schedSolveMode || 'quality';
  var rooms = (st.with_rooms != null) ? !!st.with_rooms : (typeof schedSolveCurrentRooms === 'function' ? schedSolveCurrentRooms() : true);

  var esc = typeof schedAutogenEsc === 'function' ? schedAutogenEsc : function (v) { return v == null ? '' : String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  // причины «не разместил»: строки «  • класс — предмет (N ч): причина» из отчёта. Backend уже агрегирует
  // «класс — предмет: N часов», объединяет unsat-core и обычные причины и схлопывает повторы (остаётся из У10).
  var reasonLines = [];
  var inCauses = false;
  var msgLines = String(message || '').split('\n');
  for (var i = 0; i < msgLines.length; i++) {
    var l = msgLines[i];
    if (/не разместилось по нагрузкам/i.test(l)) { inCauses = true; continue; }
    if (/не сложились двойки/i.test(l)) { inCauses = false; continue; }
    if (inCauses && /^\s*•\s/.test(l)) reasonLines.push(l.replace(/^\s*•\s*/, ''));
  }
  var shownReasons = reasonLines.slice(0, 3);
  var moreReasons = Math.max(0, reasonLines.length - shownReasons.length);

  var body = document.getElementById('schedAutogenBody'), foot = document.getElementById('schedAutogenFoot');
  if (!body || !foot) return;

  var html = '<div class="sched-autogen-pane sched-autogen-results">';
  // Сводка «лично заявляет» — нейтральный фон карточки, никаких зелёных плашек.
  html += '<div class="sched-autogen-section">' +
    '<div class="sched-autogen-title">Итоги автогенерации</div>' +
    '<div class="sched-autogen-meta">Сетка: ' + esc(typeof schedActiveGridName === 'function' ? schedActiveGridName() : (window.__schedActiveGridName || 'По умолчанию')) + ' · применяется к текущей сетке</div>' +
    '<div class="sched-autogen-summary">' +
      'Размещено <strong>' + placed + '</strong> из <strong>' + m + '</strong>, в корзине <strong>' + remaining + '</strong>' +
      (appliedCount >= 0 ? ' <span class="sched-autogen-sub">(' + appliedCount + ' новых часов легло в БД)</span>' : '') +
    '</div>' +
    '<div class="sched-autogen-meta">Режим: <strong>' + (modeNames[mode] || mode) + '</strong> · Кабинеты: <strong>' + (rooms ? 'расставлять' : 'не расставлять (по закреплениям педагогов)') + '</strong>' +
      (noRoom > 0 ? ' · уроков без кабинета: <strong>' + noRoom + '</strong>' : '') + '</div>' +
  '</div>';

  // «Я разместил» — зелёная вертикальная полоса слева на всю секцию + зелёная точка у каждой строки.
  html += '<div class="sched-autogen-section is-made">' +
    '<div class="sched-autogen-title">Я разместил</div>' +
    '<div class="sched-autogen-made-row"><span class="sched-autogen-dot"></span>Разместил <strong>' + placed + '</strong> из <strong>' + m + '</strong> часов' + (remaining === 0 ? ' — корзина пуста, всё влезло' : '') + '</div>' +
  '</div>';

  // «Я не разместил» — красная вертикальная полоса слева + красные точки. Каждая строка = нагрузка
  // (класс — предмет: N ч) с конкретным советом (что мешает + что сделать) из аудита А12 формы; клик — переход к классу.
  var unplacedRows = [];
  if (Array.isArray(st.unplaced) && st.unplaced.length) {
    unplacedRows = st.unplaced.map(function (u) {
      return { cls: (u && u.class_name) || '', subj: (u && u.subject_name) || '',
               hours: (u && u.hours) ? Number(u.hours) : 0, cid: (u && u.class_id) ? Number(u.class_id) : 0,
               advice: (u && u.advice) ? String(u.advice) : '' };
    });
  } else {
    // фолбэк: если бэкенд не вернул структурированные «не разместил» — старые строки разбора из отчёта
    if (remaining > 0 || reasonLines.length) unplacedRows = reasonLines.map(function (r) { return { cls: '', subj: '', hours: remaining, cid: 0, advice: r }; });
  }
  if (remaining > 0 || unplacedRows.length) {
    var unmadeHours = remaining > 0 ? remaining : unplacedRows.reduce(function (s, r) { return s + r.hours; }, 0);
    html += '<div class="sched-autogen-section is-unmade">' +
      '<div class="sched-autogen-title">Я не разместил</div>' +
      '<div class="sched-autogen-unmade-row"><span class="sched-autogen-dot"></span>Не разместил <strong>' + unmadeHours + '</strong> часов' + (remaining > 0 ? ' — осталось в корзине' : '') + '</div>';
    if (unplacedRows.length) {
      var shownRows = unplacedRows.slice(0, 6);
      var moreRows = unplacedRows.slice(6);
      var rowLi = function (r, idx) {
        var jc = r.cid ? ' data-jump-class-id="' + r.cid + '"' : '';
        var jclick = r.cid ? ' onclick="schedAutogenJumpToClass(' + r.cid + ')"' : '';
        var label = r.cls && r.subj ? esc(r.cls) + ' — <strong>' + esc(r.subj) + '</strong>' : esc(r.cls + r.subj || 'нагрузка');
        var adv = r.advice ? ' <span class="sched-autogen-advice">— ' + esc(r.advice) + '</span>' : '';
        return '<li' + jc + jclick + '><span class="sched-autogen-dot"></span><span class="sched-autogen-unmade-load">' + label + ' (' + (r.hours || 0) + ' ч)</span>' + adv + '</li>';
      };
      html += '<ul class="sched-autogen-reason-list">';
      for (var r = 0; r < shownRows.length; r++) html += rowLi(shownRows[r], r);
      html += '</ul>';
      if (moreRows.length) {
        html += '<button type="button" class="sched-autogen-more btn-mini" id="schedAutogenMoreRowsBtn">и ещё ' + moreRows.length + ' — показать всё</button>';
        html += '<ul class="sched-autogen-reason-list sched-autogen-more-rows" id="schedAutogenMoreRows" style="display:none">';
        for (var r2 = 0; r2 < moreRows.length; r2++) html += rowLi(moreRows[r2], r2);
        html += '</ul>';
      }
    }
    // сворачиваемый полный разбор «под корзиной» (иначе на 56 часах окно снова станет простынёй)
    html += '<div class="sched-autogen-fullbreakdown" id="schedAutogenFullBreakdown" style="display:none">';
    if (reasonLines.length) {
      html += '<ul class="sched-autogen-reason-list">';
      for (var r3 = 0; r3 < reasonLines.length; r3++) html += '<li><span class="sched-autogen-dot"></span>' + esc(reasonLines[r3]) + '</li>';
      html += '</ul>';
    }
    html += '<pre class="sched-autogen-report">' + esc(message || 'Нет отчёта.') + '</pre>';
    html += '</div>';
    html += '</div>';
  }

  // «Встало с оговорками» — жёлтая вертикальная полоса слева + жёлтые точки. Только если есть осмысленная группа (уроки без кабинета).
  if (noRoom > 0) {
    html += '<div class="sched-autogen-section is-warned">' +
      '<div class="sched-autogen-title">Встало с оговорками</div>' +
      '<div class="sched-autogen-warn-row"><span class="sched-autogen-dot"></span>' + noRoom + ' уроков встали без кабинета (по закреплению педагога; сетку не блокирует)' + '</div>' +
    '</div>';
  }

  html += '</div>';
  body.innerHTML = html;
foot.innerHTML = '<button type="button" class="btn" id="schedAutogenOkBtn">Ок</button><button type="button" class="btn btn-primary" id="schedAutogenDetailBtn">Подробнее</button>';

  var okBtn = document.getElementById('schedAutogenOkBtn');
  if (okBtn) okBtn.onclick = function () { schedAutogenPane('settings'); };
  var detailBtn = document.getElementById('schedAutogenDetailBtn');
  if (detailBtn) detailBtn.onclick = function () {
    var w = document.getElementById('schedAutogenFullBreakdown');
    if (!w) return;
    var open = w.style.display === 'none';
    w.style.display = open ? '' : 'none';
    detailBtn.textContent = open ? 'Свернуть' : 'Подробнее';
    var mb = document.getElementById('schedAutogenMoreRowsBtn');
    if (mb && open) mb.style.display = 'none';
  };
  var moreRowsBtn = document.getElementById('schedAutogenMoreRowsBtn');
  if (moreRowsBtn) moreRowsBtn.onclick = function () {
    var w = document.getElementById('schedAutogenMoreRows');
    if (w) w.style.display = '';
    moreRowsBtn.style.display = 'none';
    var d = document.getElementById('schedAutogenDetailBtn');
    if (d) d.textContent = 'Свернуть';
  };

  window.__schedSolveLastResult = { finalSt: st, message: message || '', appliedCount: appliedCount };
  schedAutogenShowLastLine();
};
function schedAutogenShowLastLine() {
  var last = window.__schedSolveLastResult;
  var line = document.getElementById('schedAutogenLastLine');
  if (!line) return;
  if (!last || !last.finalSt) { line.innerHTML = 'Пока не запускалась в этом окне.'; return; }
  var st = last.finalSt || {};
  var placed = st.placed_hours || 0;
  var rem = st.remaining_hours != null ? st.remaining_hours : 0;
  var m = (st.basket_total != null && st.basket_total > 0) ? st.basket_total : (placed + rem);
  line.innerHTML = 'Последняя: размещено <strong>' + placed + '</strong> из <strong>' + m + '</strong>, в корзине <strong>' + rem + '</strong>. <button type="button" class="btn-mini" id="schedAutogenShowLastBtn">Показать итоги</button>';
  var b = document.getElementById('schedAutogenShowLastBtn');
  if (b) b.onclick = function () { window.schedAutogenShowResults(last.finalSt, last.message, last.appliedCount); };
}
function schedAutogenError(msg) {
  var body = document.getElementById('schedAutogenBody');
  if (body) body.innerHTML = '<div class="sched-autogen-pane"><div class="sched-autogen-section"><div class="sched-autogen-title">Автогенерация</div><div class="sched-autogen-hint" style="color:#b91c1c">' + esc(msg) + '</div></div></div>';
  var foot = document.getElementById('schedAutogenFoot');
  if (foot) foot.innerHTML = '<button type="button" class="btn" id="schedAutogenOkFootBtn3">Ок</button>';
  var cf = document.getElementById('schedAutogenOkFootBtn3');
  if (cf) cf.onclick = function () { schedAutogenPane('settings'); };
}

function schedAutogenBindSettings(){
  var runBtn = document.getElementById('schedAutogenRunBtn');
  if (runBtn && !runBtn._schedBound){
    runBtn._schedBound = true;
    runBtn.onclick = function(){
      if (runBtn.disabled || window.__schedSolving) return;
      window.__schedSolveRunBtn = runBtn;
      if (typeof schedAutogenSetRunning === 'function') schedAutogenSetRunning(true);
      if (typeof schedAutogenPane === 'function') schedAutogenPane('progress');
      try {
        if (typeof window.runSchedSolveBasket === 'function') window.runSchedSolveBasket();
        else throw new Error('Метод запуска недоступен');
      } catch (e){
        if (typeof schedAutogenError === 'function') schedAutogenError('Ошибка запуска: ' + (e && e.message ? e.message : String(e)));
        if (typeof schedAutogenSetRunning === 'function') schedAutogenSetRunning(false);
        if (typeof schedAutogenPane === 'function') schedAutogenPane('settings');
      }
    };
  }
  window.__schedSolveRunBtn = runBtn;
  var seg = document.getElementById('schedAutogenModeSeg');
  if (seg && !seg._schedBound){
    seg._schedBound = true;
    seg.addEventListener('click', function(ev){
      var btn = ev.target && ev.target.closest ? ev.target.closest('.sched-mode-btn') : null;
      if (!btn || !btn.dataset.mode) return;
      var m = btn.dataset.mode;
      window.__schedSolveMode = m;
      var sel = document.getElementById('schedSolveMode');
      if (sel) sel.value = m;
      setTimeout(function(){ (async function(){ try { if (typeof schedSolveSavePrefs === 'function') await schedSolveSavePrefs(m, typeof schedSolveCurrentRooms === 'function' ? schedSolveCurrentRooms() : true); } catch(e){} })(); }, 0);
      if (typeof schedAutogenSyncModeNote === 'function') schedAutogenSyncModeNote();
    });
  }
  var roomsCb = document.getElementById('schedSolveRooms');
  if (roomsCb && !roomsCb._schedBound){
    roomsCb._schedBound = true;
    roomsCb.addEventListener('change', function(){
      window.__schedSolveRooms = !!roomsCb.checked;
      setTimeout(function(){ (async function(){ try { if (typeof schedSolveSavePrefs === 'function') await schedSolveSavePrefs(typeof schedSolveCurrentMode === 'function' ? schedSolveCurrentMode() : 'quality', !!roomsCb.checked); } catch(e){} })(); }, 0);
    });
  }
  var timeSel = document.getElementById('schedSolveTimeLimit');
  if (timeSel && !timeSel._schedBound){
    timeSel._schedBound = true;
    timeSel.addEventListener('change', function(){
      var v = parseInt(timeSel.value, 10) || 900;
      window.__schedSolveMaxTime = v;
      setTimeout(function(){ (async function(){ try { if (typeof schedSolvePutLimit === 'function') await schedSolvePutLimit(v); } catch(e){} })(); }, 0);
    });
  }
  if (typeof schedAutogenSyncModeNote === 'function') schedAutogenSyncModeNote();
}

function schedAutogenRenderProgress(body, foot){
  body.innerHTML =
    '<div class="sched-autogen-pane sched-autogen-progress">' +
      '<div class="sched-autogen-section">' +
        '<div class="sched-autogen-title">Составляю расписание…</div>' +
        '<div class="sched-autogen-hint" id="schedSolveStatus">Робот расставляет недостающие уроки по правилам школы</div>' +
        '<div class="sched-autogen-row sched-solve-mode-note">' +
          '<span>Режим:</span><strong id="schedSolveModeNote">—</strong>' +
          '<span style="margin-left:10px">Кабинеты:</span><strong id="schedSolveRoomsNote">—</strong>' +
        '</div>' +
        '<div class="sched-autogen-row">' +
          '<span class="sched-solve-dot" id="schedSolveDot"></span>' +
          '<span>Работаем: <strong id="schedSolveElapsed">0:00</strong> из ~<strong id="schedSolveLimit">' + (window.__schedSolveMaxTime || 900) + ' с</strong></span>' +
        '</div>' +
        '<div class="sched-solve-best" id="schedSolveBest">Пока ничего не разместилось…</div>' +
      '</div>' +
    '</div>';
  foot.innerHTML = '<button type="button" class="btn btn-primary" id="schedSolveStopBtn">Стоп — применить найденное</button>';
  var stopBtn = document.getElementById('schedSolveStopBtn');
  if (stopBtn) stopBtn.onclick = function(){ if (window.__schedSolveToken) window.__schedSolveToken.cancelled = true; };
  if (typeof schedSolveTimerStart === 'function') schedSolveTimerStart();
  if (typeof schedSolveUpdateModeNote === 'function') schedSolveUpdateModeNote();
}

function schedAutogenBindShell() {
  var closeBtn = document.getElementById('schedAutogenCloseBtn');
  if (closeBtn) closeBtn.onclick = function () { schedAutogenClose(); };
  var bd = document.getElementById('schedAutogenBackdrop');
  if (bd) bd.onclick = function (e) { if (e.target === bd) schedAutogenClose(); };
  if (window.__schedAutogenShellBound) return;
  window.__schedAutogenShellBound = true;
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Escape' || e.key === 'Esc') && document.getElementById('schedAutogenBackdrop')) schedAutogenClose();
  });
}

window.__schedSolveInWindow = false;
window.__schedSolveMaxTime = window.__schedSolveMaxTime || null;
window.__schedSolveToken = null;
window.__schedSolveRunBtn = null;
window.__schedSolveOnFinish = null;
window.__schedSolveOnError = null;
window.__schedSolveOnFinally = null;
window.runSchedSolveBasket = runSchedSolveBasket;
window.schedSolveTimerStart = schedSolveTimerStart;
window.schedSolveTimerStop = schedSolveTimerStop;
window.schedSolveUpdateModeNote = schedSolveUpdateModeNote;
window.schedSolveCurrentMode = schedSolveCurrentMode;
window.schedSolveCurrentRooms = schedSolveCurrentRooms;
window.schedSolveSavePrefs = schedSolveSavePrefs;
window.schedSolveSyncControls = schedSolveSyncControls;
window.schedSolveSyncButton = schedSolveSyncButton;
window.schedSolveFetchLimit = schedSolveFetchLimit;
window.schedSolvePutLimit = schedSolvePutLimit;
window.schedAutogenOpen = schedAutogenOpen;
window.schedAutogenClose = schedAutogenClose;
window.schedAutogenShowResults = schedAutogenShowResults;