
function esc(s) {
  return String(s ?? '').replace(/[&<>'"`]/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
    '`': '&#96;'
  }[c]));
}

function getApi() {
  return window.pywebview?.api || window.api || window.Backend || null;
}

// В33: единая точка формирования текста ячейки личных видов «Нагрузки»/«Кабинеты»
// (и печать, и экран). kind='teacher' -> только классы; kind='room' ->
// '+' (ведёт в своём закреплённом кабинете) / номер чужого кабинета (ведёт в нём) /
// фамилия (его кабинет занял другой, сам свободен). Предмет в ячейку НЕ пишется
// (остаётся в деталях/title).
function personalCellText(kind, ownRows, occAll, teacherId, tRoomIds, roomNames) {
  const uniq = function (arr) { return Array.from(new Set(arr.filter(Boolean))).filter(Boolean); };
  if (kind === 'teacher') {
    return uniq(ownRows.map(function (r) { return r.cls || 'Класс'; })).join(' / ');
  }
  const tRoomIdNums = (tRoomIds || []).map(Number);
  const roomNameOf = function (rid) { return (rid != null && roomNames && roomNames.get) ? (roomNames.get(Number(rid)) || '') : ''; };
  if (ownRows && ownRows.length) {
    const ownInOwn = ownRows.filter(function (r) { return r.roomId != null && tRoomIdNums.indexOf(Number(r.roomId)) >= 0; });
    if (ownInOwn.length) return '+';
    return uniq(ownRows.map(function (r) { return r.roomName || ''; })).join(' / ');
  }
  const others = (occAll || []).filter(function (r) { return r.tid != null && Number(r.tid) !== Number(teacherId); });
  return uniq(others.map(function (r) { return r.sn || ''; })).join(' / ');
}

function waitForApi(timeoutMs = 3000) {
  const existing = getApi();
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const api = getApi();
      if (api) {
        clearInterval(timer);
        resolve(api);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        const msg =
          'API не появился в течение ' +
          timeoutMs +
          ' мс. Убедитесь, что приложение запущено через окно программы (pywebview), а не в браузере.';
        const content = document.getElementById('content');
        if (content) {
          content.innerHTML = '<p class="msg-err">' + esc(msg) + '</p>';
        }
        resolve(null);
      }
    }, 50);
  });
}

// У13: «скрыть индикатор конфликтов у классов» — состояние переживает перезапуск
// (app_state.json, ключ ui_prefs.hide_class_conflicts). Покрывает и красную точку
// конфликтов, и цвет статуса чипа (нейтральный серый), и «не всё размещено».
let __classIndicatorsHidden = false;
window.__classIndicatorsHidden = false;

function classIndicatorsHidden() {
  return __classIndicatorsHidden;
}
window.classIndicatorsHidden = classIndicatorsHidden;

async function loadClassIndicatorsPref() {
  try {
    const api = getApi();
    if (api && typeof api.get_ui_prefs === 'function') {
      const res = await api.get_ui_prefs();
      const prefs = (res && res.ok && res.prefs) || {};
      const v = prefs['hide_class_conflicts'];
      const hide = v === '1' || v === 'true';
      __classIndicatorsHidden = hide;
      window.__classIndicatorsHidden = hide;
    }
  } catch (e) {
    console.warn('[ui] loadClassIndicatorsPref skipped:', e);
  }
}
window.loadClassIndicatorsPref = loadClassIndicatorsPref;

async function setClassIndicatorsHidden(hide) {
  const v = !!(hide);
  __classIndicatorsHidden = v;
  window.__classIndicatorsHidden = v;
  try {
    const api = getApi();
    if (api && typeof api.set_ui_pref === 'function') {
      await api.set_ui_pref('hide_class_conflicts', v ? '1' : '0');
    }
  } catch (e) {
    console.warn('[ui] setClassIndicatorsHidden persist skipped:', e);
  }
}
window.setClassIndicatorsHidden = setClassIndicatorsHidden;

// О6: скрываемые подписи-«комментарии» («постоянное — в справочниках, временное — в Оперативке»).
// Видимость помнится в app_state.json ui_prefs ключами hint_<key> (крестик / «не показывать»).
window.__strHintPrefs = {};
async function loadStrHintPrefs() {
  try {
    const api = getApi();
    if (api && typeof api.get_ui_prefs === 'function') {
      const res = await api.get_ui_prefs();
      const prefs = (res && res.ok && res.prefs) || {};
      window.__strHintPrefs = prefs;
    }
  } catch (e) {}
}
window.loadStrHintPrefs = loadStrHintPrefs;
function isStrHintDismissed(key) { return window.__strHintPrefs['hint_' + key] === '1'; }
window.isStrHintDismissed = isStrHintDismissed;
async function dismissStrHint(key) {
  if (!key) return;
  window.__strHintPrefs['hint_' + key] = '1';
  try {
    const api = getApi();
    if (api && typeof api.set_ui_pref === 'function') await api.set_ui_pref('hint_' + key, '1');
  } catch (e) {}
  document.querySelectorAll('.str-hint[data-hint-key="' + String(key) + '"]').forEach(el => el.remove());
}
window.dismissStrHint = dismissStrHint;
function strHintBoxHtml(key, bodyHtml) {
  if (isStrHintDismissed(key)) return '';
  return '<div class="str-hint" data-hint-key="' + String(key) + '">' + (bodyHtml || '') +
    '<button type="button" class="str-hint-x" title="Не показывать это сообщение">✕</button></div>';
}
window.strHintBoxHtml = strHintBoxHtml;
function bindStrHintClosers(root) {
  const scope = root || document;
  scope.querySelectorAll('.str-hint-x, [data-hint-dismiss]').forEach(btn => {
    btn.onclick = async (e) => { const box = e.target.closest ? e.target.closest('.str-hint') : null; const key = box ? box.dataset.hintKey : null; if (key) await dismissStrHint(key); };
  });
}
window.bindStrHintClosers = bindStrHintClosers;

// О6: ОДНА плашка «как устроено» при создании новой школы (переживает перезапуск через ui_prefs).
function newSchoolGuideHtml() {
  return strHintBoxHtml('newschool',
    '<strong>Как устроено.</strong> <b>Справочники — постоянное:</b> кабинеты, закрепления, недоступность педагога/класса по умолчанию (действует каждую неделю). ' +
    '<b>Оперативка — временное:</b> болезнь, ремонт кабинета, замена педагога, закрытый день — действует до сброса. ' +
    'Пример постоянного: «кабинет 5 закреплён за Петровой» (Справочники → Кабинеты/Педагоги). ' +
    'Пример временного: «Иванов заболел во вторник» (Оперативка — сброс всё уберёт).');
}
window.newSchoolGuideHtml = newSchoolGuideHtml;
function showNewSchoolGuide() {
  if (isStrHintDismissed('newschool')) return;
  if (typeof loadStrHintPrefs === 'function') loadStrHintPrefs();
  let bar = document.getElementById('strGuideBanner');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'strGuideBanner';
    bar.className = 'str-guide-banner';
    const header = document.getElementById('appHeader');
    (header || document.body).appendChild(bar);
  }
  bar.innerHTML = newSchoolGuideHtml();
  bar.classList.add('on');
  bar.style.display = 'block';
  if (typeof bindStrHintClosers === 'function') bindStrHintClosers(bar);
}
window.showNewSchoolGuide = showNewSchoolGuide;

// B20: ЕДИНЫЙ статус чипа класса для видов Класс, Школа, Нагрузка.
// loads — нагрузки класса [{hours, teacher_id, is_extra, parent_load_id}];
// planHoursMap — subject_id -> часы учебного плана (может отсутствовать/пустым);
// conflictCount — число КРАСНЫХ проверок класса (из единого источника __schedCellIssues — те же проверки, что красят ячейки);
// clarifyCount — число ЖЁЛТЫХ проверок класса (из того же источника).
// basketHours — часы класса в корзине (не всё размещено): из classes[].hours_basket (единый запрос в
// get_loads_context) — подставляет вызывающий код.
// Жёлтый фон = есть жёлтые проверки у класса ИЛИ не всё размещено (не «частично расставлено» и не конфликт); зелёный = по плану и всё размещено и конфликтов нет; серый = пусто/не заполнено.
// Красная точка рисуется отдельно (classChipConflictDot) когда есть красные проверки; на сером тоже честно помечаем.
// У13: зелёный ТОЛЬКО когда план размещён полностью (basketHours=0) и конфликтов нет.
function classChipStatus(loads, planHoursMap, conflictCount, clarifyCount, basketHours) {
  const allLoads = Array.isArray(loads) ? loads : [];
  const rootLoads = allLoads.filter(l => l != null && l.parent_load_id == null);
  const baseLoads = rootLoads.filter(l => Number(l.is_extra || 0) === 0);
  const nHours = baseLoads.reduce((s, l) => s + (parseInt(l.hours, 10) || 0), 0);
  const kTeachers = baseLoads.filter(l => l.teacher_id != null).length;
  const lCount = baseLoads.length;
  const planEntries = planHoursMap ? Object.values(planHoursMap) : [];
  const planSum = planEntries.reduce((s, h) => s + (parseInt(h, 10) || 0), 0);
  const mHours = planSum > 0 ? planSum : nHours; // без плана «план» = часы нагрузок (нейтрально)
  const hasPlan = planSum > 0;
  const hasLoads = lCount > 0;
  const cc = Number(conflictCount) || 0;
  const clc = Number(clarifyCount) || 0;
  const basketH = Number(basketHours) || 0;
  let status = 'gray';
  let priority = 1;
  if (hasLoads) {
    if (!hasPlan) {
      status = 'gray';
      priority = 1;
    } else if (clc > 0) {
      // B20: жёлтый фон ТОЛЬКО когда есть реальные жёлтые проверки (уточнения) у класса — единый источник __schedCellIssues
      status = 'yellow';
      priority = 0;
    } else if (basketH > 0) {
      // У13: честность — часы в корзине (не всё размещено): НЕ зелень, нейтральный/жёлтый.
      status = 'yellow';
      priority = 0;
    } else if (nHours === mHours && kTeachers === lCount && cc === 0) {
      // У13: зелёный ТОЛЬКО когда план размещён полностью (basketH=0) и конфликтов нет.
      status = 'green';
      priority = 2;
    } else {
      // нет проверок-уточнений и не «по плану» — нейтрально серый (без жёлтой подсветки: ноль проверок = ноль подсветки)
      status = 'gray';
      priority = 1;
    }
  }
  return { status, priority, nHours, mHours, kTeachers, lCount, conflictCount: cc, clarifyCount: clc, basketHours: basketH, hasPlan, hasLoads };
}

// B5/B20: единая подсказка чипа — красные/жёлтые проверки из единого источника __schedCellIssues,
// плюс «не всё размещено» (часы в корзине, У13). Подсказка честная всегда (даже когда индикатор скрыт).
function classChipTooltip(meta) {
  const n = (meta && meta.nHours) || 0;
  const m = (meta && meta.mHours) || 0;
  const c = (meta && meta.conflictCount) || 0;
  const cl = (meta && meta.clarifyCount) || 0;
  const basket = (meta && meta.basketHours) || 0;
  let tail = ' - зелёный = по плану и всё размещено, жёлтый = есть жёлтые проверки или не всё размещено, точка = есть красные проверки';
  if (basket > 0) {
    tail = ' - не всё размещено: ' + basket + ' ч в корзине' + (c > 0 ? ' · красные: ' + c : '') + (cl > 0 ? ' · жёлтые: ' + cl : '');
  }
  return 'По плану: ' + n + ' из ' + m + ' ч' +
    (c > 0 ? ' · красные: ' + c : '') +
    (cl > 0 ? ' · жёлтые: ' + cl : '') +
    (basket > 0 ? ' · не размещено: ' + basket + ' ч' : '') +
    tail;
}

// B5: единый стиль чипа (цвет — только статус, выбранность — только рамка).
// У13: когда индикатор конфликтов скрыт (завуч убрал «трындёж») — чип всегда нейтральный серый.
function classChipStyle(status, isSelected) {
  const palette = {
    green: 'background:#dcfce7;color:#166534;border:1px solid #86efac;',
    yellow: 'background:#fef9c3;color:#854d0e;border:1px solid #fde047;',
    gray: 'background:#f3f4f6;color:#374151;border:1px solid #d1d5db;',
  };
  const effective = (typeof window !== 'undefined' && window.__classIndicatorsHidden) ? 'gray' : status;
  const base = palette[effective] || palette.gray;
  const ring = isSelected ? 'box-shadow:0 0 0 2px #0f172a;font-weight:700;' : 'font-weight:500;';
  return 'position:relative;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;font-size:13px;line-height:1.2;border-radius:7px;cursor:pointer;' + base + ring;
}

// B5/B20: единая красная точка конфликтов — есть красные проверки класса (единый источник __schedCellIssues; те же проверки, что красят ячейки). На сером тоже честно помечаем.
// У13: когда индикатор конфликтов скрыт — точка не рисуется (завуч убрал «трындёж»).
function classChipConflictDot(conflictCount, status) {
  if (typeof window !== 'undefined' && window.__classIndicatorsHidden) return '';
  const cc = Number(conflictCount) || 0;
  if (cc > 0) {
    return '<span class="ov-chip-conflict-dot" title="Красные проверки: ' + cc + '" style="width:7px;height:7px;border-radius:999px;background:#dc2626;flex:0 0 auto;"></span>';
  }
  return '';
}

let __currentDictTab = 'classes';
let __currentClasses = [];
let __currentRooms = [];
let __currentSubjects = [];
let __currentTeachers = [];
let __cachedSubjects = [];
let __relationsData = {};
// Single source of truth for state shared across ui/*.js (core_ui.js is loaded first in index.html).
window.__isWelcomeActive = false;
window.__currentSchoolInfo = null;
window.__gridMeta = { school_days: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'], lessons_per_day: 8 }; // зеркало backend.db DEFAULT_* (точка правды — в Python)

const DICT_TABS = [
  { id: 'classes', label: 'Классы' },
  { id: 'rooms', label: 'Кабинеты' },
  { id: 'subjects', label: 'Предметы' },
  { id: 'teachers', label: 'Педагоги' },
  { id: 'links', label: 'Связи' }
];

function setActiveSidebarItem(section) {
  document.querySelectorAll('.sidebar li').forEach(item => {
    if (window.__isWelcomeActive) return;
    item.classList.toggle('active', item.dataset.section === section);
  });
}

function renderDictsSubtabs(activeTab) {
  return `
    <div class="subtabs" role="tablist">
      ${DICT_TABS.map(t => `
        <button
          type="button"
          class="subtab-btn ${t.id === activeTab ? 'active' : ''}"
          data-dict-tab="${t.id}"
        >${esc(t.label)}</button>
      `).join('')}
    </div>
  `;
}

function bindDictsSubtabs() {
  document.querySelectorAll('.subtab-btn').forEach(btn => {
    btn.onclick = async () => {
      const tab = btn.dataset.dictTab;
      if (!tab) return;
      await openDictsTab(tab);
    };
  });
}

async function openDictsTab(tab = 'classes') {
  if (window.__isWelcomeActive) return;
  __currentDictTab = tab;
  setActiveSidebarItem('dicts');
  // У4: уход с вкладки «Расписание» закрывает меню ячейки (поповер в body).
  if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();

  if (tab === 'classes') {
    await loadClasses();
  } else if (tab === 'rooms') {
    await loadRooms();
  } else if (tab === 'subjects') {
    await loadSubjects();
  } else if (tab === 'teachers') {
    await loadTeachers();
  } else if (tab === 'links') {
    await loadRelations();
  } else {
    renderDictPlaceholderTab(tab);
  }
}

function renderSectionPlaceholder(section) {
  if (window.__isWelcomeActive) return;
  const titles = {
    schedule: 'Расписание',
    tests: 'Проверки',
    print: 'Печать'
  };
  const title = titles[section] || 'Раздел';
  const content = document.getElementById('content');
  if (content) {
    content.innerHTML = `
      <div class="page-header">
        <h2>${esc(title)}</h2>
      </div>
      <div class="empty-box">Раздел «${esc(title)}» пока в разработке.</div>
    `;
  }
}

function renderDictPlaceholderTab(tab) {
  const container = document.getElementById('content');
  if (!container) return;

  container.innerHTML = `
    <div class="page-header">
      <div><h2>Справочники</h2></div>
    </div>
    ${renderDictsSubtabs(tab)}
    <div class="empty-box">Раздел в подготовке.</div>
  `;
  bindDictsSubtabs();
}

async function loadLastSection() {
  if (window.__isWelcomeActive) return;
  const api = await waitForApi();
  let section = 'dicts';

  if (api && typeof api.get_last_section === 'function') {
    try {
      const res = await api.get_last_section();
      if (res) section = res;
    } catch (e) {}
  }

  // У6: пункта меню «Проверки» больше нет (проверки живут в счётчиках под сеткой
  // и в панели проблем — механика не тронута). Защита от сохранённого ранее
  // last_section='tests': при перезапуске открываем «Расписание», а не стуб.
  if (section === 'tests') section = 'schedule';

  setActiveSidebarItem(section);

  if (section === 'dicts') {
    await openDictsTab(__currentDictTab || 'classes');
  } else if (section === 'loads' && typeof openLoadsSection === 'function') {
    await openLoadsSection();
  } else if (section === 'schedule' && typeof openScheduleSection === 'function') {
    await openScheduleSection();
  } else if (section === 'print' && typeof openPrintSection === 'function') {
    await openPrintSection();
  } else if (section === 'operational' && typeof openOperationalSection === 'function') {
    await openOperationalSection();
  } else {
    renderSectionPlaceholder(section);
  }
}

function closeClassPopup() {
  const backdrop = document.getElementById('classPopupBackdrop');
  if (backdrop) backdrop.remove();
  document.removeEventListener('keydown', onModalEsc);
}

function onModalEsc(e) {
  if (e.key === 'Escape') closeClassPopup();
}

async function loadSchoolName() {
  const api = await waitForApi();
  if (!api || typeof api.get_school_name !== 'function') return;
  try {
    const name = await api.get_school_name();
    const header = document.querySelector('.header');
    if (header && name) header.textContent = name;
  } catch (e) {}
}

function hasSecondShiftEnabled(info) {
  if (!info) return false;
  if (typeof info.has_shift2 === 'boolean') return info.has_shift2;
  const max2 = parseInt(info.max_lessons_2, 10) || 0;
  return max2 > 0 && info.shift2_start != null && String(info.shift2_start).trim() !== '';
}

function syncGridMetaFromSchoolInfo(info) {
  if (!info) return;
  const days = Array.isArray(info.study_days) && info.study_days.length
    ? info.study_days
    : (__gridMeta.school_days || ['Пн', 'Вт', 'Ср', 'Чт', 'Пт']);
  const max1 = parseInt(info.max_lessons_1 ?? info.lessons_per_day, 10) || 8;
  const max2 = parseInt(info.max_lessons_2, 10) || 0;
  const s2Start = (info.shift2_start == null || String(info.shift2_start).trim() === '')
    ? null
    : parseInt(info.shift2_start, 10);

  __gridMeta = {
    school_days: days,
    lessons_per_day: max1,
    max_lessons_1: max1,
    max_lessons_2: max2,
    shift2_start: s2Start,
    has_shift2: max2 > 0 && s2Start != null,
  };
}

async function applySchoolSettings(schoolInfo) {
  let info = schoolInfo || null;
  if (!info) {
    const api = await waitForApi();
    if (api && typeof api.get_school_info === 'function') {
      try {
        info = await api.get_school_info();
      } catch (_) {}
    }
  }

  window.__currentSchoolInfo = info;

  syncGridMetaFromSchoolInfo(info);

  if (typeof setSchoolHeaderTitle === 'function') {
    setSchoolHeaderTitle(info?.school_name || 'Порядок');
  }

  if (window.__isWelcomeActive) return;

  const activeSection = document.querySelector('.sidebar li.active')?.dataset.section || 'dicts';
  if (activeSection === 'dicts' && typeof openDictsTab === 'function') {
    await openDictsTab(__currentDictTab || 'classes');
  } else if (activeSection === 'loads' && typeof openLoadsSection === 'function') {
    await openLoadsSection();
  } else if (activeSection === 'operational' && typeof openOperationalSection === 'function') {
    await openOperationalSection();
  }
}

function getShiftSlotMappings(gridMeta) {
  const max1 = parseInt(gridMeta?.max_lessons_1 ?? gridMeta?.lessons_per_day, 10) || 8;
  const max2 = parseInt(gridMeta?.max_lessons_2, 10) || 0;
  const rawStart = gridMeta?.shift2_start;
  const s2Start = (rawStart == null || String(rawStart).trim() === '') ? null : parseInt(rawStart, 10);

  const shift1Rows = [];
  for (let l1 = 1; l1 <= max1; l1++) {
    shift1Rows.push({
      shift: 1,
      lessonNo: l1,
      slot: l1, // 1-я смена: урок M = физический слот M
      label: String(l1),
      mirrorShift: null,
      mirrorSlot: null,
    });
  }

  const shift2Rows = [];
  if (max2 > 0 && s2Start != null && !isNaN(s2Start)) {
    for (let l2 = 1; l2 <= max2; l2++) {
      const slot = s2Start + (l2 - 1); // 2-я смена: урок M = физический слот shift2_start + M - 1
      const l1 = slot;
      const overlaps = l1 >= 1 && l1 <= max1;
      if (overlaps) {
        // Перекрытая строка «7|1»/«8|2» — ОДИН физический слот в обоих блоках: подпись и зеркало.
        shift1Rows[l1 - 1].label = `${l1} | ${l2}`;
        shift1Rows[l1 - 1].mirrorShift = 2;
        shift1Rows[l1 - 1].mirrorSlot = slot;
      }
      shift2Rows.push({
        shift: 2,
        lessonNo: l2,
        slot: slot,
        label: overlaps ? `${l1} | ${l2}` : String(l2),
        mirrorShift: overlaps ? 1 : null,
        mirrorSlot: overlaps ? slot : null,
      });
    }
  }

  return { shift1Rows, shift2Rows, hasShift2: shift2Rows.length > 0 };
}
