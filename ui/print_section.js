window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('print_section.js'); console.log('[LOAD] print_section.js executed');
/* П6.1а Печать: три полные таблицы в стиле экрана (Расписание / Нагрузка / Кабинеты).
   Эталон «Расписание»: классы колонками, дни блоками строк 1-8, ячейка «Предмет кабинет»
   (кабинет мельче справа), деления дробью; листы по ступеням 5-6 / 7-8 / 9-11, альбом.
   Не трогает экранные стили/данные; рендерит в #printArea и вызывает window.print(). */

let __printData = null;

async function openPrintSection() {
  if (window.__isWelcomeActive) return;
  // У4: уход с вкладки «Расписание» закрывает меню ячейки (поповер в body).
  if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();
  if (typeof setActiveSidebarItem === 'function') setActiveSidebarItem('print');
  const api = await waitForApi();
  if (!api || typeof api.get_print_data !== 'function') {
    const content = document.getElementById('content');
    if (content) content.innerHTML = `<div class="page-header"><h2>Печать</h2></div><div class="msg-err">Метод get_print_data недоступен в API.</div>`;
    return;
  }
  try { __printData = await api.get_print_data('school', null); }
  catch (e) { __printData = { ok: false, error: String(e && e.message ? e.message : e) }; }
  renderPrintControls();
}

function printSchoolInfo() { return (__printData && __printData.school_info) || {}; }

function printCfg() {
  const info = printSchoolInfo();
  const days = Array.isArray(info.study_days) && info.study_days.length
    ? info.study_days
    : (Array.isArray(info.school_days) && info.school_days.length ? info.school_days : ['Пн', 'Вт', 'Ср', 'Чт', 'Пт']);
  const max1 = parseInt(info.max_lessons_1 ?? info.lessons_per_day, 10) || 8;
  const max2 = parseInt(info.max_lessons_2, 10) || 0;
  const rawS2 = info.shift2_start;
  const s2Start = (rawS2 == null || String(rawS2).trim() === '') ? null : parseInt(rawS2, 10);
  const hasS2 = max2 > 0 && s2Start != null && !isNaN(s2Start);
  return { days, max1, max2, s2Start, hasS2 };
}

function printSlotLabel(slot, cfg) {
  if (cfg.hasS2 && cfg.s2Start != null && cfg.max2 > 0 && slot >= cfg.s2Start) {
    const k = slot - cfg.s2Start + 1;
    if (slot <= cfg.max1) return `${slot}<br>${k}`; /* В36: стыковая подпись «цифра над цифрой» (две строки) */
    return String(k);
  }
  return String(slot);
}

// В33: двухъярусная шапка личного печатного вида (Педагог [+ Каб.] + дни над всеми колонками дня / номера слотов)
function personalPrintHeadRows(cfg, dayStart, dayCount, hasRoomCol) {
  const daysAll = cfg.days || [];
  const daysSlice = daysAll.slice(dayStart, dayStart + dayCount);
  const phys = printPhysSlots(cfg);
  const roomTh = hasRoomCol ? '<th class="proom" rowspan="2">Каб.</th>' : '';
  // «Каб.» уже rowspan=2 — он занимает колонку комнаты в обеих строках шапки.
  // Вторая пустая <th> в строке номеров слотов была лишней (сдвигала номера слотов
  // на одну колонку правее ячеек уроков тела и накапливалась по дням).
  const headRow1 = `<tr><th class="pname" rowspan="2">Педагог</th>${roomTh}${daysSlice.map(d => `<th colspan="${phys.length}" class="print-day-head">${esc(d)}</th>`).join('')}</tr>`;
  const headRow2 = `<tr>${daysSlice.map(d => phys.map(s => `<th class="num">${printSlotLabel(s, cfg)}</th>`).join('')).join('')}</tr>`;
  return headRow1 + headRow2;
}

// В33: один печатный «полосный» блок личного вида (несколько дней). kind='loads'|'rooms'.
function personalPrintStrip(kind, cfg, dayStart, dayCount) {
  const daysAll = cfg.days || [];
  const daysSlice = daysAll.slice(dayStart, dayStart + dayCount);
  if (!daysSlice.length) return '';
  const phys = printPhysSlots(cfg);
  const hasRoomCol = kind === 'rooms';
  const model = kind === 'loads' ? (__teacherModel = printTeacherModel()) : (__roomModel = printRoomModel());
  const tRowsMap = kind === 'loads' ? model.tRows : model.tRows;
  const clsById = new Map(((__printData && __printData.classes) || []).map(c => [Number(c.id), printClassLabel(c)]));
  const headRows = personalPrintHeadRows(cfg, dayStart, dayCount, hasRoomCol);
  const rows = model.teachers.map(function (t) {
    const tId = Number(t.id);
    const tRoomIds = hasRoomCol ? ((__printData && __printData.teacher_rooms && __printData.teacher_rooms[String(tId)]) || []) : [];
    // В37: «Каб.» — показывать РЕАЛЬНЫЙ номер/название кабинета из rooms.name,
    // а не внутренний id строки rooms.id (числа вроде 10, 11, 5…). room_id
    // остаётся ключом привязки (teacher_rooms), name берём из справочника rooms.
    const roomNamesMap = hasRoomCol ? ((model && model.roomNames) || new Map()) : new Map();
    const roomCell = hasRoomCol
      ? `<td class="proom">${esc(tRoomIds.map(function (rid) { return String(roomNamesMap.get(Number(rid)) || rid); }).join(', '))}</td>`
      : '';
    const cells = daysSlice.map(function (d, dIdx) {
      return phys.map(s => {
        const dayNum = dayStart + dIdx + 1;
        const cellHtml = kind === 'loads'
          ? printTeacherCellHtml(tId, dayNum, s)
          : printRoomCellHtml(tId, dayNum, s, tRoomIds);
        return `<td>${cellHtml}</td>`;
      }).join('');
    }).join('');
    return `<tr><th class="pname">${esc(printTeacherName(t))}</th>${roomCell}${cells}</tr>`;
  }).join('');
  const clsName = hasRoomCol ? 'print-rooms' : 'print-loads';
  return `<div class="print-personal-block"><table class="print-grid ${clsName}"><thead>${headRows}</thead><tbody>${rows}</tbody></table></div>`;
}

function printTeacherCellHtml(tid, day, slot) {
  const m = __teacherModel && __teacherModel.tRows.get(tid);
  const own = (m && m.get(day + ':' + slot)) || [];
  if (!own.length) return '';
  const text = personalCellText('teacher', own, [], null, [], null);
  return text ? `<div class="print-cell-line"><span class="print-cell-subj">${esc(text)}</span></div>` : '';
}

function printRoomCellHtml(tid, day, slot, tRoomIds) {
  const m = __roomModel && __roomModel.tRows.get(tid);
  const own = m ? (m.own.get(day + ':' + slot) || []) : [];
  const occ = m ? (m.occ.get(day + ':' + slot) || []) : [];
  const text = personalCellText('room', own, occ, tid, tRoomIds, __roomModel && __roomModel.roomNames);
  return text ? `<div class="print-cell-line"><span class="print-cell-subj">${esc(text)}</span></div>` : '';
}

function printPhysSlots(cfg) {
  const slots = [];
  for (let n = 1; n <= cfg.max1; n++) slots.push(n);
  if (cfg.hasS2 && cfg.s2Start != null) for (let n = cfg.s2Start; n < cfg.s2Start + cfg.max2; n++) if (slots.indexOf(n) < 0) slots.push(n);
  return slots;
}

function printClassLabel(c) {
  const g = c && (c.grade != null ? c.grade : c.parallel) != null ? String(c.grade != null ? c.grade : c.parallel) : '';
  const l = c && c.letter ? String(c.letter) : '';
  return (c && c.label) ? String(c.label) : (g + l);
}

function printTeacherName(t) { return (t && t.name) ? String(t.name) : ''; }

function printLoadsByClass(cid) {
  return ((__printData && __printData.loads) || []).filter(l => Number(l && l.class_id) === Number(cid));
}

// В27: единая функция сокращения предметов для печати.
const PRINT_SUBJECT_SHORT = {
  'математика': 'Матема.', 'русский язык': 'Рус.яз.', 'русский': 'Рус.яз.',
  'английский язык': 'Анг.яз.', 'английский': 'Анг.яз.', 'англ. яз.': 'Анг.яз.',
  'физкультура': 'Физ-ра', 'физическая культура': 'Физ-ра',
  'литература': 'Литер.', 'биология': 'Биол.', 'география': 'Геогр.',
  'информатика': 'Информ.', 'обществознание': 'Обществ.', 'история': 'История',
};
function printSubjectShort(name) {
  const raw = String(name || '').trim();
  if (!raw) return 'Урок';
  const low = raw.toLowerCase();
  if (PRINT_SUBJECT_SHORT[low]) return PRINT_SUBJECT_SHORT[low];
  if (raw.length <= 8 && /^[А-ЯЁA-Z0-9]+$/.test(raw)) return raw; // аббревиатура (ИЗО, ОДНКР) / короткое — как есть
  if (raw.length > 7) return raw.slice(0, 7) + '.';
  return raw;
}

function printLessonSubject(l) {
  const loads = (__printData && __printData.loads) || [];
  const ld = l.load_id != null ? loads.find(x => Number(x.id) === Number(l.load_id)) : null;
  const src = ld ? (ld.short_name || ld.subject_name) : l.lesson_title;
  return printSubjectShort(src || 'Урок');
}

function printLessonRoom(l) { return String(l.room_name || ''); }

function printLessonsForClassCell(cid, day, slot) {
  const classLoadIds = new Set(printLoadsByClass(cid).map(l => Number(l.id)));
  return ((__printData && __printData.lessons) || []).filter(l =>
    (l.load_id != null && classLoadIds.has(Number(l.load_id))) ||
    (l.load_id == null && Number(l.lesson_class_id || 0) === Number(cid))
  ).filter(l => Number(l.day) === Number(day) && Number(l.slot) === Number(slot));
}

// В27: предмет слева, кабинет справа (та же ячейка). Однопредметное деление — предмет один раз,
// кабинеты половин через слэш без пробелов: «Анг.яз. 207/206». В30: разные предметы — каждый со своим кабинетом,
// половины склеиваются строго через «/» без пробелов вокруг слэша (любая): «Биол. 301/История 208» — склейка в joinDivisionHalves (одна точка).
// В30: единая точка склейки дроби деления — части строго через «/», без пробелов вокруг слэша, любой порядок половин.
function joinDivisionHalves(parts) { return parts.join('/'); }
function printScheduleCellHtml(cid, day, slot) {
  const ls = printLessonsForClassCell(cid, day, slot);
  if (!ls.length) return '';
  const subjects = ls.map(printLessonSubject);
  const rooms = ls.map(printLessonRoom);
  const sameSubject = new Set(subjects).size === 1;
  let left;
  if (sameSubject) left = subjects[0];
  else left = joinDivisionHalves(ls.map((l, i) => subjects[i] + (rooms[i] ? ' ' + rooms[i] : '')));
  const right = sameSubject ? joinDivisionHalves(rooms.filter(Boolean)) : '';
  return `<div class="print-cell-line"><span class="print-cell-subj">${esc(left)}</span>${right ? `<span class="print-cell-room">${esc(right)}</span>` : ''}</div>`;
}

// КЧ2: строка ФИО классных руководителей под печатной сеткой «Расписание» (по колонке класса).
// Мелкий шрифт, фамилия полужирно; у класса без классрука — прочерк «—», не пустота.
function printHomeroomName(c) {
  const raw = (c && c.homeroom_teacher_name) ? String(c.homeroom_teacher_name) : '';
  return raw.trim();
}
function printHomeroomFooterHtml(classes) {
  const cells = classes.map(c => {
    const full = printHomeroomName(c);
    const parts = full.split(/\s+/).filter(Boolean);
    const surname = parts[0] || '';
    const rest = parts.slice(1).join(' ');
    const text = surname
      ? `<strong>${esc(surname)}</strong>${rest ? ' ' + esc(rest) : ''}`
      : '—';
    return `<td class="cls-col print-homeroom" style="font-size:9pt;">${text}</td>`;
  }).join('');
  return `<tfoot><tr><th class="num corner"></th><th class="num">№</th>${cells}</tr></tfoot>`;
}

// В27: полные названия дней для вертикальной подписи блока.
const PRINT_DAY_FULL = { 'Пн':'Понедельник','Вт':'Вторник','Ср':'Среда','Чт':'Четверг','Пт':'Пятница','Сб':'Суббота','Вс':'Воскресенье' };
function printDayFullLabel(d) { return PRINT_DAY_FULL[d] || String(d || ''); }

function printScheduleGridHtml(cfg) {
  const allClasses = ((__printData && __printData.classes) || []).slice().sort((a, b) => {
    const ga = Number(a.grade ?? a.parallel ?? 0); const gb = Number(b.grade ?? b.parallel ?? 0);
    if (ga !== gb) return ga - gb;
    return String(a.letter || '').localeCompare(String(b.letter || ''), 'ru');
  });
  const stages = [ { t: '5–6', g: [5, 6] }, { t: '7–8', g: [7, 8] }, { t: '9–11', g: [9, 10, 11] } ];
  const dayRows = Math.max(cfg.max1, cfg.max2); // В27: каждый день одинаковой высоты = max(max1,max2)
  const hasLessonDay = (cids, dayNum) => ((__printData && __printData.lessons) || []).some(l => {
    const lid = l.load_id != null ? Number(l.load_id) : null;
    let clsId = null;
    if (lid != null) { const ld = ((__printData && __printData.loads) || []).find(x => Number(x.id) === lid); if (ld) clsId = Number(ld.class_id); }
    else clsId = Number(l.lesson_class_id || 0);
    return cids.includes(clsId) && Number(l.day) === Number(dayNum);
  });
  return stages.map(st => {
    const classes = allClasses.filter(c => st.g.includes(Number(c.grade ?? c.parallel ?? 0)));
    if (!classes.length) return '';
    const classIds = classes.map(c => Number(c.id));
    const body = cfg.days.map((d, dIdx) => {
      const dayNum = dIdx + 1;
      if (!hasLessonDay(classIds, dayNum)) return ''; // В27: день без уроков у классов листа не печатается
      const rows = [];
      for (let r = 1; r <= dayRows; r++) {
        const cells = classes.map(cls => `<td class="cls-col">${printScheduleCellHtml(Number(cls.id), dayNum, r)}</td>`).join('');
        const dayTh = r === 1 ? `<th class="num print-day-cell" rowspan="${dayRows}">${esc(printDayFullLabel(d))}</th>` : '';
        rows.push(`<tr>${dayTh}<th class="num">${r}</th>${cells}</tr>`);
      }
      return `<tbody>${rows.join('')}</tbody>`;
    }).join('');
    if (!body) return '';
    // В27: без заголовка над таблицей — лист начинается сразу с таблицы; thead (классы) повторяется на каждом листе.
    // КЧ2: под сеткой — строка ФИО классных руководителей по колонкам классов.
    return `<div class="print-class-block"><table class="print-grid print-schedule"><thead><tr><th class="num corner"></th><th class="num">№</th>${classes.map(c => `<th class="cls-col">${esc(printClassLabel(c))}</th>`).join('')}</tr></thead>${body}${printHomeroomFooterHtml(classes)}</table></div>`;
  }).join('');
}
// ---- Нагрузка (педагоги строками), дни колонками ----
function printTeacherOf(l) {
  const loads = (__printData && __printData.loads) || [];
  const teachers = (__printData && __printData.teachers) || [];
  const ld = l.load_id != null ? loads.find(x => Number(x.id) === Number(l.load_id)) : null;
  if (ld && ld.teacher_id != null) return Number(ld.teacher_id);
  if (l.load_id == null && l.lesson_teacher) {
    const n = String(l.lesson_teacher).trim().toLowerCase();
    const t = teachers.find(x => String(x.name || '').trim().toLowerCase() === n);
    return t ? Number(t.id) : null;
  }
  return null;
}

// В33: модель «Нагрузки» — по педагогу: (день:слот) -> [{cls}]
function printTeacherModel() {
  const teachers = ((__printData && __printData.teachers) || []).map(t => ({ id: Number(t.id), name: String(t.name || '') }));
  const tRows = new Map(teachers.map(t => [t.id, new Map()]));
  const clsById = new Map(((__printData && __printData.classes) || []).map(c => [Number(c.id), printClassLabel(c)]));
  const loadsById = new Map(((__printData && __printData.loads) || []).map(l => [Number(l.id), l]));
  function clsOf(l) { const ld = l.load_id != null ? loadsById.get(Number(l.load_id)) : null; const cid = ld ? Number(ld.class_id) : (l.lesson_class_id != null ? Number(l.lesson_class_id) : null); return cid != null ? (clsById.get(cid) || 'Класс') : 'Класс'; }
  for (const l of (__printData && __printData.lessons) || []) {
    const key = Number(l.day) + ':' + Number(l.slot);
    const tid = printTeacherOf(l);
    if (tid == null) continue;
    let m = tRows.get(tid); if (!m) { m = new Map(); tRows.set(tid, m); }
    const a = m.get(key) || []; a.push({ cls: clsOf(l) }); m.set(key, a);
  }
  return { teachers, tRows };
}

// В33: модель «Кабинеты» — по педагогу: own (его уроки) + occ (уроки в его закреплённых кабинетах)
function printRoomModel() {
  const teachers = ((__printData && __printData.teachers) || []).map(t => ({ id: Number(t.id), name: String(t.name || '') }));
  const roomNames = new Map(((__printData && __printData.rooms) || []).map(r => [Number(r.id), String(r.name || '')]));
  const teacherRooms = (__printData && __printData.teacher_rooms) || {};
  const tRooms = new Map(teachers.map(t => [t.id, ((teacherRooms[String(t.id)]) || []).map(Number)]));
  const tRows = new Map(teachers.map(t => [t.id, { own: new Map(), occ: new Map() }]));
  const clsById = new Map(((__printData && __printData.classes) || []).map(c => [Number(c.id), printClassLabel(c)]));
  const loadsById = new Map(((__printData && __printData.loads) || []).map(l => [Number(l.id), l]));
  function clsOf(l) { const ld = l.load_id != null ? loadsById.get(Number(l.load_id)) : null; const cid = ld ? Number(ld.class_id) : (l.lesson_class_id != null ? Number(l.lesson_class_id) : null); return cid != null ? (clsById.get(cid) || 'Класс') : 'Класс'; }
  function snOf(full) { const s = String(full || '').trim(); return s ? s.split(/\\s+/)[0] : ''; }
  for (const l of (__printData && __printData.lessons) || []) {
    const key = Number(l.day) + ':' + Number(l.slot);
    const tid = printTeacherOf(l);
    const rid = l.room_id != null ? Number(l.room_id) : null;
    const ld = l.load_id != null ? loadsById.get(Number(l.load_id)) : null;
    const cls = clsOf(l);
    const sn = snOf(ld && ld.teacher_name ? ld.teacher_name : l.lesson_teacher);
    const row = { cls, subj: printLessonSubject(l), roomName: l.room_name || '', roomId: rid, sn, tid };
    if (tid != null) {
      let e = tRows.get(tid);
      if (!e) { e = { own: new Map(), occ: new Map() }; tRows.set(tid, e); }
      let own = e.own.get(key) || []; own.push(row); e.own.set(key, own);
    }
    if (rid != null) {
      for (const t of teachers) {
        if ((tRooms.get(t.id) || []).indexOf(Number(rid)) >= 0) {
          let e = tRows.get(t.id);
          if (!e) { e = { own: new Map(), occ: new Map() }; tRows.set(t.id, e); }
          let occ = e.occ.get(key) || []; occ.push(row); e.occ.set(key, occ);
        }
      }
    }
  }
  return { teachers, tRows, tRooms, roomNames };
}

// В33: печать личных видов — Пн+Вт+Ср на первом листе, Чт+Пт на втором (полоса с новой страницы), без заголовка над таблицей
function printPersonalDocHtml(kind, cfg) {
  const daysCount = (cfg.days || []).length;
  const strip1 = personalPrintStrip(kind, cfg, 0, Math.min(3, daysCount));
  const strip2 = daysCount > 3 ? personalPrintStrip(kind, cfg, 3, daysCount - 3) : '';
  return strip1 + strip2;
}

let __teacherModel = null;
let __roomModel = null;
function printDocHtml(kind) {
  const cfg = printCfg();
  let body = '';
  if (kind === 'schedule') body = printScheduleGridHtml(cfg);
  else if (kind === 'loads' || kind === 'rooms') body = printPersonalDocHtml(kind, cfg);
  else body = '<div class="msg-err">Неизвестная таблица</div>';
  const gname = (__printData && __printData.school_info && __printData.school_info.active_grid_name) ? String(__printData.school_info.active_grid_name) : '';
  const gline = gname ? '<div class="print-grid-line">Сетка: ' + esc(gname) + '</div>' : '';
  return `<div class="print-doc">${gline}${body}</div>`;
}
window.__printKind = (window.localStorage && localStorage.getItem('print_kind')) || 'schedule';
window.__printGridId = null; /* выбранная сетка для «Расписания»: null = активная (backend); общий для печати и экселя */
function printPersistKind() { try { if (window.localStorage) localStorage.setItem('print_kind', String(window.__printKind)); } catch (e) {} }
function printPersistGrid() { try { if (window.localStorage) { if (window.__printGridId) localStorage.setItem('print_grid_id', String(window.__printGridId)); else localStorage.removeItem('print_grid_id'); } } catch (e) {} }

/* Компактный выбор сетки из пульта «Печать»: ≤6 — вертикальные радио, больше — селект. По умолчанию активная. */
function printGridChoiceHtml(grids) {
  if (!grids || !grids.length) return '<div class="msg-muted" style="font-size:12.5px;">Сеток нет — создайте в разделе «Расписание».</div>';
  var hit = (window.__printGridId != null) ? grids.find(function (g) { return Number(g.id) === Number(window.__printGridId); }) : null;
  var selId = hit ? Number(hit.id) : (grids.find(function (g) { return g.is_active; }) || grids[0]).id;
  window.__printGridId = Number(selId);
  if (grids.length <= 6) {
    var html = '<div class="print-grid-list">';
    grids.forEach(function (g) {
      var active = Number(g.id) === Number(selId);
      html += '<label class="print-grid-pill' + (active ? ' is-active' : '') + '" data-gid="' + Number(g.id) + '"><input type="radio" name="printGrid" value="' + Number(g.id) + '"' + (active ? ' checked' : '') + '> <span>' + esc(g.name || 'Сетка') + '</span></label>';
    });
    return html + '</div>';
  }
  var opts = '';
  grids.forEach(function (g) { var a = Number(g.id) === Number(selId); opts += '<option value="' + Number(g.id) + '"' + (a ? ' selected' : '') + '>' + esc(g.name || 'Сетка') + '</option>'; });
  return '<select class="print-grid-select" id="printGridSelect">' + opts + '</select>';
}

function renderPrintControls() {
  const content = document.getElementById('content');
  if (!content) return;
  if (!__printData || !__printData.ok) {
    content.innerHTML = `<div class="page-header"><h2>Печать</h2></div><div class="msg-err">${esc(__printData && __printData.error ? __printData.error : 'Не удалось загрузить данные для печати')}</div>`;
    return;
  }

  content.innerHTML = `
    <div class="page-header"><h2>Печать</h2></div>
    <div class="print-layout">
      <div class="print-grid-blk" id="printGridBlk">
        <div class="print-blk-title">Сетка (только для «Расписания»)</div>
        <div id="printGridHost" class="print-grid-host"></div>
        <div class="print-grid-note msg-muted" id="printGridNote" style="display:${window.__printKind === 'schedule' ? '' : 'none'};">Выбранная сетка применяется к печати и экспорту в Excel.</div>
      </div>
      <div class="print-zone">
        <div class="print-zone-ttl">Печать</div>
        <div class="print-actions-row">
          <button type="button" class="btn btn-primary" id="printDoBtn">Печать…</button>
          <button type="button" class="btn" id="printBrowserBtn" title="Открыть печатную форму в системном браузере: там Ctrl+P — печать или «Сохранить как PDF». Запасной путь, если диалог печати не появляется.">Печать в браузере…</button>
        </div>
        <div class="print-settings">
          <div class="print-blk-title">Тип таблицы (общий для печати и экспорта)</div>
          <div class="print-kind-list">
            <label class="print-kind-pill${window.__printKind === 'schedule' ? ' is-active' : ''}" data-kind="schedule"><input type="radio" name="printKind" value="schedule"${window.__printKind === 'schedule' ? ' checked' : ''}> <span>Расписание (школьная сетка)</span></label>
            <label class="print-kind-pill${window.__printKind === 'loads' ? ' is-active' : ''}" data-kind="loads"><input type="radio" name="printKind" value="loads"${window.__printKind === 'loads' ? ' checked' : ''}> <span>Нагрузки</span></label>
            <label class="print-kind-pill${window.__printKind === 'rooms' ? ' is-active' : ''}" data-kind="rooms"><input type="radio" name="printKind" value="rooms"${window.__printKind === 'rooms' ? ' checked' : ''}> <span>Кабинеты</span></label>
          </div>
          <div class="print-note-shared">Выбор таблицы один для обеих кнопок — Печать и Экспорт.</div>
        </div>
      </div>
      <hr class="export-divider">
      <div class="export-zone">
        <div class="export-zone-ttl">Экспорт в Excel — отдельно от печати</div>
        <button type="button" class="btn" id="printExportXlsxBtn">Экспорт в Excel</button>
      </div>
      <div id="printStatus" class="msg-muted c-none print-status-row"></div>
    </div>
  `;

  const container = content;
  const statusEl = document.getElementById('printStatus');
  const doBtn = document.getElementById('printDoBtn');
  const area = document.getElementById('printArea');
  const gridBlk = document.getElementById('printGridBlk');
  const gridHost = document.getElementById('printGridHost');
  const gridNote = document.getElementById('printGridNote');

  const setStatus = (msg, isErr) => { statusEl.textContent = msg; statusEl.className = isErr ? 'msg-err' : 'msg-ok'; statusEl.style.display = 'block'; };

  let gridsCache = [], activeGridId = null;
  async function loadGridChoices() {
    const api = await waitForApi();
    if (!api || typeof api.get_grids !== 'function') { gridsCache = []; if (gridHost) gridHost.innerHTML = '<div class="msg-muted">Сетки недоступны</div>'; return; }
    try { gridsCache = (await api.get_grids()) || []; } catch (e) { gridsCache = []; }
    gridsCache = Array.isArray(gridsCache) ? gridsCache : [];
    const active = gridsCache.find(function (g) { return g.is_active; });
    activeGridId = active ? Number(active.id) : null;
    const saved = window.localStorage ? localStorage.getItem('print_grid_id') : null;
    if (saved != null && gridsCache.some(function (g) { return Number(g.id) === Number(saved); })) window.__printGridId = Number(saved);
    if (gridHost) gridHost.innerHTML = printGridChoiceHtml(gridsCache);
    bindGridChoice();
    if (gridBlk) gridBlk.style.display = (window.__printKind === 'schedule') ? '' : 'none';
    if (gridNote) { gridNote.style.display = (window.__printKind === 'schedule') ? '' : 'none'; }
  }

  function bindGridChoice() {
    if (!container) return;
    const kindChanged = () => { window.__printKind = rb.value; printPersistKind(); container.querySelectorAll('.print-kind-pill').forEach(function (x) { x.classList.toggle('is-active', x.dataset.kind === window.__printKind); }); if (gridBlk) gridBlk.style.display = (window.__printKind === 'schedule') ? '' : 'none'; if (gridNote) gridNote.style.display = (window.__printKind === 'schedule') ? '' : 'none'; statusEl.style.display = 'none'; };
    container.querySelectorAll('[name="printKind"]').forEach(function (rb) { rb.onchange = kindChanged; });
    container.querySelectorAll('.print-kind-pill').forEach(function (pill) { pill.onclick = function () { const rb = pill.querySelector('input[type="radio"]'); if (rb && !rb.checked) { rb.checked = true; rb.dispatchEvent(new Event('change')); } }; });
    container.querySelectorAll('.print-grid-pill').forEach(function (pill) {
      const rb = pill.querySelector('input[type="radio"]');
      const pick = function () { window.__printGridId = Number(pill.dataset.gid); printPersistGrid(); container.querySelectorAll('.print-grid-pill').forEach(function (x) { x.classList.toggle('is-active', x === pill); }); };
      pill.onclick = function (e) { if (!e.target.closest('input[type="radio"]')) { pick(); if (rb) rb.checked = true; } };
      if (rb) rb.onchange = function () { window.__printGridId = Number(rb.value); printPersistGrid(); container.querySelectorAll('.print-grid-pill').forEach(function (x) { x.classList.toggle('is-active', x === pill); }); };
    });
    const sel = container.querySelector('#printGridSelect');
    if (sel) sel.onchange = function () { window.__printGridId = Number(sel.value); printPersistGrid(); };
  }

  loadGridChoices();

  doBtn.onclick = async () => {
    const viewKind = (container.querySelector('[name="printKind"]:checked') || {}).value || 'schedule';
    if (!area) { setStatus('Контейнер печати не найден', true); return; }
    const api = await waitForApi();
    if (!api || typeof api.get_print_data !== 'function') { setStatus('Метод печати недоступен в API.', true); return; }
    const gridId = (viewKind === 'schedule') ? (window.__printGridId ? Number(window.__printGridId) : undefined) : undefined;
    setStatus('Печать…', false);
    // П-1, корневая причина: get_print_data принимает ДОМЕН данных ('class'/'teacher'/'school'),
    // а не имя печатного ВИДА ('schedule'/'loads'/'rooms'). Все три вида рендерятся из
    // цельношкольного payload'а 'school' (подтверждено: openPrintSection уже шлёт 'school').
    // Передавать сюда viewKind было источником «Неизвестный вид печати: 'schedule'/'loads'/'rooms'».
    let data;
    try { data = await api.get_print_data('school', null, gridId); } catch (e) { data = { ok: false, error: String(e && e.message ? e.message : e) }; }
    if (!data || !data.ok) { setStatus(String(data && data.error ? data.error : 'Не удалось подготовить печать'), true); return; }
    __printData = data;
    area.innerHTML = printDocHtml(viewKind);
    window.__printPendingClear = true;
    if (typeof window.print === 'function') { setStatus('Открыт системный диалог печати. Если он не появился — Ctrl+P или кнопка ниже.', false); window.print(); } else { openPrintFormInBrowser(api); }
  };

  const browserBtn = document.getElementById('printBrowserBtn');
  if (browserBtn) {
    browserBtn.onclick = async () => {
      const api = await waitForApi();
      if (!api || typeof api.open_printable_html !== 'function') { setStatus('Метод открытия формы недоступен в API.', true); return; }
      if (!area || !area.innerHTML.trim()) { setStatus('Сначала нажмите «Печать…», чтобы построить форму.', true); return; }
      setStatus('Открываю печатную форму в браузере…', false);
      let res;
      try { res = await api.open_printable_html(area.innerHTML); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
      if (res && res.ok) { setStatus('Форма открыта в браузере: Ctrl+P — печать или «Сохранить как PDF».', false); } else { setStatus(String(res && res.error ? res.error : 'Не удалось открыть форму в браузере'), true); }
    };
  }

  async function openPrintFormInBrowser(api) {
    if (!api || typeof api.open_printable_html !== 'function') { setStatus('Диалог печати недоступен в этом окне, а запасной путь не реализован в API.', true); return; }
    if (!area || !area.innerHTML.trim()) { setStatus('Печатная форма пуста.', true); return; }
    setStatus('Диалог печати недоступен — открываю форму в системном браузере (Ctrl+P).', false);
    let res;
    try { res = await api.open_printable_html(area.innerHTML); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
    if (res && res.ok) { setStatus('Форма открыта в браузере: Ctrl+P — печать или «Сохранить как PDF».', false); } else { setStatus(String(res && res.error ? res.error : 'Не удалось открыть форму в браузере'), true); }
  }

  const exportBtn = document.getElementById('printExportXlsxBtn');
  if (exportBtn) {
    exportBtn.onclick = async () => {
      const api = await waitForApi();
      if (!api || typeof api.export_xlsx_file !== 'function') { setStatus('Экспорт в Excel недоступен в API.', true); return; }
      const kind = (container.querySelector('[name="printKind"]:checked') || {}).value || 'schedule';
      const gridId = (kind === 'schedule') ? (window.__printGridId ? Number(window.__printGridId) : undefined) : undefined;
      setStatus('Экспорт в Excel…', false);
      let res;
      try { res = await api.export_xlsx_file(gridId); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
      if (res && res.cancelled) { statusEl.style.display = 'none'; return; }
      if (res && res.ok) { setStatus('Файл сохранён: ' + String(res.path || ''), false); } else { setStatus(String(res && res.error ? res.error : 'Не удалось экспортировать в Excel'), true); }
    };
  }

  window.addEventListener('afterprint', () => {
    const a = document.getElementById('printArea');
    if (a) a.innerHTML = '';
    window.__printPendingClear = false;
    setStatus('Печать завершена / отменена.', false);
  });

  const observer = new MutationObserver(() => { if (!document.getElementById('printDoBtn') && area) area.innerHTML = ''; });
  observer.observe(content, { childList: true });
}

window.openPrintSection = openPrintSection;
console.log('[LOAD] print_section.js done');