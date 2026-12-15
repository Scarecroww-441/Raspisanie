window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('operational_section.js'); console.log('[LOAD] operational_section.js executed');
/* Оперативка (О2): быстрый ввод оперативных правил (5 видов), список активных, сброс.
   Самодостаточный раздел. Использует getApi()/waitForApi()/esc()/setActiveSidebarItem() из core_ui.js.
   Backend: add/delete/list/reset/get_operational_options (backend/api_operational.py + db.py).
   Сетка/решатель/печать/справочники не затрагиваются.
*/
(function () {
  "use strict";

  var KIND_UI = {
    teacher_substitution: { title: "Замена педагога", short: "Замена педагога" },
    room_unavailability: { title: "Кабинет недоступен", short: "Кабинет недоступен" },
    teacher_unavailability: { title: "Педагог недоступен", short: "Педагог недоступен" },
    class_unavailability: { title: "Класс недоступен", short: "Класс недоступен" },
    school_unavailability: { title: "День/слот закрыт для всех", short: "День/слот закрыт для всех" }
  };

  var DAY_LABELS_DEFAULT = ["Пн", "Вт", "Ср", "Чт", "Пт"];
  var gOpts = null;
  var gRules = [];

  function opApi() { return (typeof getApi === "function" ? getApi() : (window.pywebview && window.pywebview.api)) || null; }
  function dayLabels() {
    var d = (gOpts && gOpts.study_days) || DAY_LABELS_DEFAULT, m = {};
    for (var i = 0; i < d.length && i < 7; i++) m[String(i + 1)] = String(d[i]);
    return m;
  }
  function dayLabel(day) { return dayLabels()[String(day)] || String(day); }
  function eraseSel(id) { var el = document.getElementById(id); if (el) el.innerHTML = ""; }
  function populateSelect(id, items, nameKey, placeholder) {
    var el = document.getElementById(id); if (!el) return;
    eraseSel(id);
    var ph = document.createElement("option"); ph.value = ""; ph.textContent = placeholder || "— выберите —"; el.appendChild(ph);
    (items || []).forEach(function (it) {
      var o = document.createElement("option"); o.value = String(it.id); o.textContent = String(it[nameKey] || it.label || it.id); el.appendChild(o);
    });
  }
  // slots: "1-4" / "1,2,3" / "" (весь день)
  function parseSlots(text, maxSlots) {
    var t = String(text || "").trim();
    if (!t) return { ok: true, slots: [] };
    var out = [], parts = t.split(/[,\s;]+/).filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      var m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(parts[i]);
      if (!m) return { ok: false, error: "Слоты: 1-4 или 1,2,3. Пусто = весь день." };
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (isNaN(a) || isNaN(b) || a < 1 || b < 1) return { ok: false, error: "Слот должен быть числом больше 0" };
      if (maxSlots && a > maxSlots) return { ok: false, error: "Слот " + a + " больше максимума (" + maxSlots + ")" };
      for (var n = a; n <= b; n++) if (out.indexOf(n) < 0) out.push(n);
    }
    return { ok: true, slots: out };
  }
  function opMsg(id, text, isErr) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || "";
    el.className = "op-msg" + (text ? (isErr ? " op-err" : " op-ok") : "");
  }
function fillDayLabels() {
    var m = dayLabels();
    var sub = document.getElementById("opSubDays");
    if (!sub) return;
    sub.innerHTML = "";
    for (var d = 1; d <= 5; d++) {
      var lbl = m[String(d)] || String(d);
      var wrap = document.createElement("label"); wrap.className = "op-chip";
      var cb = document.createElement("input"); cb.type = "checkbox"; cb.value = String(d); cb.id = "opSubDay" + d;
      var span = document.createElement("span"); span.textContent = lbl;
      wrap.appendChild(cb); wrap.appendChild(span); sub.appendChild(wrap);
    }
  }
  function selectedSubDays() {
    var out = [];
    document.querySelectorAll("#opSubDays input[type=checkbox]").forEach(function (cb) { if (cb.checked) out.push(parseInt(cb.value, 10)); });
    return out;
  }
  function pushDayRow(containerId, withInitial) {
    var box = document.getElementById(containerId); if (!box) return;
    if (box.children.length === 0 && withInitial) { addDayRowEl(box); }
  }
  function addDayRowEl(box) {
    var m = dayLabels();
    var row = document.createElement("div"); row.className = "op-day-row";
    var sel = document.createElement("select");
    for (var d = 1; d <= 5; d++) {
      var o = document.createElement("option"); o.value = String(d); o.textContent = m[String(d)] || String(d); sel.appendChild(o);
    }
    var inp = document.createElement("input"); inp.type = "text"; inp.placeholder = "слоты (пусто = весь день), напр. 1-4";
    var rm = document.createElement("button"); rm.type = "button"; rm.className = "op-row-del"; rm.textContent = "×";
    rm.onclick = function () { row.remove(); };
    row.appendChild(sel); row.appendChild(inp); row.appendChild(rm); box.appendChild(row);
  }
  function bindAddDayButtons() {
    document.getElementById("opRoomAddDay").onclick = function () { addDayRowEl(document.getElementById("opRoomRows")); };
    document.getElementById("opTeacherAddDay").onclick = function () { addDayRowEl(document.getElementById("opTeacherRows")); };
    document.getElementById("opClassAddDay").onclick = function () { addDayRowEl(document.getElementById("opClassRows")); };
    document.getElementById("opSchoolAddDay").onclick = function () { addDayRowEl(document.getElementById("opSchoolRows")); };
  }
  function collectDayRows(containerId) {
    var box = document.getElementById(containerId); if (!box) return [];
    var rows = box.querySelectorAll(".op-day-row");
    var out = [];
    rows.forEach(function (row) {
      var sel = row.querySelector("select");
      var inp = row.querySelector("input");
      if (sel && inp) out.push({ day: parseInt(sel.value, 10), text: inp.value });
    });
    return out;
  }

  /* Н4-4: привязка правил оперативки к сеткам: выбор сетки (первая заметная — активная), фильтр списка
   «все сетки»+выбранная сетка. Новое правило по умолчанию привязывается к выбранной сетке; в режиме «Все сетки» — общее (grid_id NULL). */
window.__opGridId = null;   /* выбранная сетка для оперативки: id (число) или null (все сетки) */
window.__opGridMap = {};    /* id -> name */
window.__opGridsList = [];
function opGridIdNum() {
  var g = window.__opGridId;
  try { if (g != null && g !== "" && g !== "all") return Number(g); } catch (e) {}
  return null;
}
function opRuleScopeGridId() {
  return opGridIdNum(); /* «Все сетки» (null) → общее правило; конкретная сетка → привязка к ней */
}
function opGridNameOf(gid) { return (window.__opGridMap && window.__opGridMap[String(gid)]) || ("Сетка " + String(gid)); }

async function loadOpGridChoices() {
  var api = await opApi();
  var grids = [];
  try { if (api && typeof api.get_grids === 'function') grids = (await api.get_grids()) || []; } catch (e) {}
  window.__opGridsList = Array.isArray(grids) ? grids : [];
  window.__opGridMap = {};
  var activeId = null;
  (window.__opGridsList || []).forEach(function (g) { window.__opGridMap[String(g.id)] = g.name || ("Сетка " + String(g.id)); if (g.is_active) activeId = Number(g.id); });
  var cur = opGridIdNum();
  var exists = (window.__opGridsList || []).some(function (g) { return Number(g.id) === Number(cur); });
  if ((cur == null || !exists) && activeId != null) window.__opGridId = Number(activeId);
  if ((window.__opGridsList || []).length === 0 && window.__opGridId == null) window.__opGridId = 1;
  renderOpGridPicker();
}

function renderOpGridPicker() {
  var pills = document.getElementById('opGridPills');
  var sel = document.getElementById('opGridSelect');
  var note = document.getElementById('opGridNote');
  var grids = window.__opGridsList || [];
  var isAll = (window.__opGridId == null || window.__opGridId === "" || window.__opGridId === 0 || window.__opGridId === "all");
  var chosenId = isAll ? null : Number(window.__opGridId);
  var activeId = null;
  grids.forEach(function (g) { if (g.is_active) activeId = Number(g.id); });

  function bindPillsHost(host) {
    host.querySelectorAll('.op-grid-pill, .op-all-pill').forEach(function (p) {
      p.onclick = function () {
        var v = p.dataset.gid;
        window.__opGridId = (v === 'all' || v === '0') ? null : Number(v);
        try { if (window.__opGridId) localStorage.setItem('op_grid_id', String(window.__opGridId)); else localStorage.removeItem('op_grid_id'); } catch (e) {}
        renderOpGridPicker();
        if (typeof reloadOpList === 'function') reloadOpList();
      };
    });
  }

  if (grids.length <= 6) {
    if (sel) sel.classList.add('c-none');
    if (pills) {
      var allActive = isAll;
      var html = '<button type="button" class="op-grid-pill op-all-pill' + (allActive ? ' is-active' : '') + '" data-gid="all">Все сетки</button>';
      grids.forEach(function (g) {
        var gid = Number(g.id);
        var isCur = isAll ? false : gid === chosenId;
        var curMark = g.is_active ? ' (текущая)' : '';
        html += '<button type="button" class="op-grid-pill' + (isCur ? ' is-active' : '') + '" data-gid="' + gid + '" title="' + esc(g.name || 'Сетка') + '">' + esc(g.name || 'Сетка') + curMark + '</button>';
      });
      pills.innerHTML = html;
      bindPillsHost(pills);
    }
  } else {
    if (pills) { try { pills.classList.add('c-none'); } catch (e) {} }
    if (sel) {
      sel.classList.remove('c-none');
      var opts = '<option value="all"' + (isAll ? ' selected' : '') + '>Все сетки</option>';
      grids.forEach(function (g) {
        var curMark = g.is_active ? ' (текущая)' : '';
        var selOpt = (!isAll && Number(g.id) === chosenId);
        opts += '<option value="' + Number(g.id) + '"' + (selOpt ? ' selected' : '') + '>' + esc(g.name || 'Сетка') + curMark + '</option>';
      });
      sel.innerHTML = opts;
      sel.onchange = function () {
        var v = sel.value;
        window.__opGridId = (v === 'all' || v === '0') ? null : Number(v);
        try { if (window.__opGridId) localStorage.setItem('op_grid_id', String(window.__opGridId)); else localStorage.removeItem('op_grid_id'); } catch (e) {}
        renderOpGridPicker();
        if (typeof reloadOpList === 'function') reloadOpList();
      };
    }
  }
  if (note) note.textContent = isAll
    ? 'Показаны правила всех сеток (общие и каждой сетки). Выберите конкретную сетку — новые правила будут привязаны к ней.'
    : 'Показаны правила «все сетки» + правила сетки «' + opGridNameOf(chosenId) + '». Новые правила — для сетки «' + opGridNameOf(chosenId) + '».';
}

async function openOperationalSection() {
    if (window.__isWelcomeActive) return;
    if (typeof setActiveSidebarItem === "function") setActiveSidebarItem("operational");
    var a = typeof waitForApi === "function" ? await waitForApi() : opApi();
    if (a && typeof a.set_last_section === "function") { try { await a.set_last_section("operational"); } catch (e) {} }
    if (typeof loadStrHintPrefs === "function") { try { await loadStrHintPrefs(); } catch (e) {} }
    var content = document.getElementById("content");
    if (!content) return;
    if (!window.__currentSchoolInfo || !window.__currentSchoolInfo.school_name) {
      content.innerHTML = '<div class="page-header"><h2>Оперативные правила</h2></div><div class="empty-box">Откройте файл школы, чтобы работать с оперативными правилами.</div>';
      return;
    }
    await renderOperationalPage();
  }
  window.openOperationalSection = openOperationalSection;

  async function renderOperationalPage() {
    var content = document.getElementById("content"); if (!content) return;
    var a = opApi();
    try { gOpts = (a && typeof a.get_operational_options === "function") ? await a.get_operational_options() : null; } catch (e) { gOpts = null; }
    try { gRules = (a && typeof a.list_operational_rules === "function") ? (await a.list_operational_rules(null, opGridIdNum())).rules || [] : []; } catch (e) { gRules = []; }
    var maxSlots = (gOpts && gOpts.max_slots) || 8;
    content.innerHTML =
      '<div class="page-header"><h2>Оперативные правила</h2><div class="op-caption">' + (typeof window.strHintBoxHtml === 'function' ? window.strHintBoxHtml('op', '<span class="str-hint-t">Временные правила — действуют до сброса. Постоянное (кабинеты, закрепления, недоступности по умолчанию) — в справочниках.</span>') : 'правила временные, действуют до сброса') + '</div></div>' +
      '<div class="op-wrap">' +
      '<div class="op-picker"><span class="op-picker-lbl">Правила</span><div class="op-grid-list" id="opGridPills"></div><select class="op-grid-select c-none" id="opGridSelect"></select><button type="button" class="btn btn-mini op-refresh" id="opReloadBtn" title="Обновить список">↻</button></div>' +
      '<div class="msg-muted op-picker-note" id="opGridNote">Показаны правила «все сетки» + правила выбранной сетки.</div>' +
      '<div class="op-add-card" id="opAddCard"><div class="op-add-head"><b>Добавить правило</b><span class="op-add-hint">«Все сетки» — общее правило; выбранная сетка — привязка к ней</span></div>' +
      '<div class="op-tabs" role="tablist" id="opKindTabs"></div><div class="op-forms" id="opForms"></div></div>' +
      '<div class="op-rules c-none" id="opRules"><div class="op-rules-head"><h3>Активные правила</h3><span class="op-count" id="opCount"></span></div>' +
      '<table class="op-table op-table-compact"><thead><tr><th>Вид</th><th>Кто / что</th><th>Когда</th><th></th></tr></thead><tbody id="opRulesBody"></tbody></table></div>' +
      '<div class="op-empty-box" id="opEmpty"></div>' +
      '<div id="opStatus" class="msg-muted c-none"></div>' +
      '</div>';
    renderOpEmpty();
    renderOpForms(maxSlots);
      var resetBtn = document.getElementById("opResetAll");
    if (resetBtn) resetBtn.onclick = onResetAll;
    if (typeof bindStrHintClosers === "function") bindStrHintClosers(content);
    /* Н4-9фикс: метаданные сеток (слоты, вторая смена, дни) + видимые опции для appended-модуля */
    window.__opMaxSlots = maxSlots;
    window.__currentOpOpts = gOpts || null;
    /* Н4-12: кэш «id класса → смена» opClassShiftOf не падает, если __currentOpOpts ещё не заполнен */
    (function () { var m = {}; (gOpts && gOpts.classes || []).forEach(function (c) { if (c && c.id != null) m[Number(c.id)] = Number(c.shift) || 1; }); window.__opClassShiftById = m; })();
    try { window.__opDayLabels = (gOpts && gOpts.study_days && gOpts.study_days.length) ? gOpts.study_days : ['Пн','Вт','Ср','Чт','Пт','Сб']; } catch (e) { window.__opDayLabels = ['Пн','Вт','Ср','Чт','Пт','Сб']; }
    try { window.__opShift2Start = (window.__currentSchoolInfo && Number(window.__currentSchoolInfo.shift2_start)) || 0; } catch (e) { window.__opShift2Start = 0; }
    /* Н4-14: лимит уроков 2-й смены (полная сетка, не обрезанная слотами дня) — единый источник на фронте */
    try { var _ml2 = (gOpts && gOpts.max_lessons_2 != null) ? Number(gOpts.max_lessons_2) : ((window.__currentSchoolInfo && window.__currentSchoolInfo.max_lessons_2 != null) ? Number(window.__currentSchoolInfo.max_lessons_2) : 0); window.__opMaxLessons2 = (isNaN(_ml2) || _ml2 < 0) ? 0 : _ml2; } catch (e) { window.__opMaxLessons2 = 0; }
    renderOpRules(maxSlots);
    bindOpFormButtons(maxSlots);
  if (typeof window.__opBootForms === 'function') { (function () { try { window.__opBootForms && window.__opBootForms(maxSlots); } catch (e) { console.error('[op boot]', e); } })(); }
    /* Н4-7: явный выбор сетки (первая заметная = активная) + фильтр списка по выбранной */
    (function () { if (typeof loadOpGridChoices === 'function') { loadOpGridChoices().then(function () { if (typeof reloadOpList === 'function') reloadOpList(); }).catch(function () {}); } })();
  }
function opRuleScopeObj(p) {
  if (!p || typeof p !== 'object') return p;
  var gid = opGridIdNum();
  if (gid == null) return p; /* «Все сетки»/нет сетки — общее правило (grid_id NULL); конкретная сетка — привязка к ней */
  return Object.assign({}, p, { grid_id: gid });
}
function opRuleTagText(rule) {
  if (!rule || rule.grid_id == null || rule.grid_id === 0 || String(rule.grid_id) === '') return '';
  var nm = opGridNameOf(rule.grid_id);
  return ' (' + (nm ? 'сетка ' + nm : 'grid ' + String(rule.grid_id)) + ')';
}
function kindShort(kind) { return (KIND_UI[kind] && KIND_UI[kind].short) || kind; }
  function kindTitle(kind) { return (KIND_UI[kind] && KIND_UI[kind].title) || kind; }

  function renderOpEmpty() {
    var empty = document.getElementById("opEmpty");
    if (!empty) return;
    if (gRules.length === 0) {
      empty.classList.remove("c-none");
      empty.innerHTML =
        '<div class="op-empty-title">Оперативных правил нет</div>' +
        '<div class="op-empty-text">Постоянное (закрепления кабинетов, отпуска, недоступности педагогов и классов) живёт в справочниках. ' +
        'Здесь заводится только временное: болезнь, ремонт кабинета, праздник, замена педагога. Действует до сброса — ' +
        'сброс очищает всё одним нажатием и освобождает завуча от ручной уборки.</div>';
    } else {
      empty.classList.add("c-none"); empty.innerHTML = "";
    }
    var wrap = document.getElementById("opRules");
    if (wrap) wrap.classList.toggle("c-none", gRules.length === 0);
  }

  function renderOpForms(maxSlots) {
    var forms = document.getElementById("opForms"); if (!forms) return;
    var keys = ["teacher_substitution", "room_unavailability", "teacher_unavailability", "class_unavailability", "school_unavailability"];
    var tabs = '<div class="op-tabs" role="tablist">';
    keys.forEach(function (k, i) { tabs += '<button type="button" class="op-tab-btn' + (i === 0 ? " active" : "") + '" data-op-form="' + k + '">' + esc(kindTitle(k)) + "</button>"; });
    tabs += "</div>";
    var body = "";
    body += '<div class="op-form' + (keys[0] === "teacher_substitution" ? "" : " c-none") + '" id="opFormTeacherSubstitution">' +
      '<div class="op-row"><label>Нагрузка</label><select id="opLoadSel"></select></div>' +
      '<div class="op-row"><label>Заместитель</label><select id="opSubSel"></select></div>' +
      '<div class="op-row"><label>Дни</label><div class="op-days" id="opSubDays"></div></div>' +
  '<div class="op-row"><div class="op-cands" id="opSubCandidates"></div></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSubstitution">Добавить</button><span class="op-msg" id="opMsgSub"></span></div>' +
  '<div class="op-actions"><button type="button" class="btn btn-mini" id="opSubCandidatesBtn">Подобрать кандидатов</button><span class="op-msg" id="opMsgSubCand"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormRoom">' +
      '<div class="op-row"><label>Кабинет</label><select id="opRoomSel"></select></div><div id="opRoomRows" class="op-day-rows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddRoom">Добавить</button><span class="op-msg" id="opMsgRoom"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormTeacher">' +
      '<div class="op-row"><label>Педагог</label><select id="opTeacherSel"></select></div><div id="opTeacherRows" class="op-day-rows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddTeacher">Добавить</button><span class="op-msg" id="opMsgTeacher"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormClass">' +
      '<div class="op-row"><label>Класс</label><select id="opClassSel"></select></div><div id="opClassRows" class="op-day-rows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddClass">Добавить</button><span class="op-msg" id="opMsgClass"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormSchool">' +
      '<div class="op-hint-sm">День/слот закрыт для всей школы — окно не заполняется ни у кого.</div><div id="opSchoolRows" class="op-day-rows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSchool">Добавить</button><span class="op-msg" id="opMsgSchool"></span></div></div>';
    var body = '';
    body += '<div class="op-form" id="opFormTeacherSubstitution"><div class="op-row"><label>Нагрузка</label><select id="opLoadSel"></select></div>' +
      '<div class="op-row"><label>Заместитель</label><select id="opSubSel"></select></div>' +
      '<div class="op-row"><label>Дни</label><div class="op-days" id="opSubDays"></div></div><div class="op-cands" id="opSubCandidates"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSubstitution">Добавить</button><span class="op-msg" id="opMsgSub"></span></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-mini" id="opSubCandidatesBtn">Подобрать кандидатов</button><span class="op-msg" id="opMsgSubCand"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormRoom"><div class="op-row"><label>Кабинет</label><select id="opRoomSel"></select></div><div class="op-grid-host" id="opRoomRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddRoom">OK</button><span class="op-msg" id="opMsgRoom"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormTeacher"><div class="op-row"><label>Педагог</label><select id="opTeacherSel"></select></div><div class="op-grid-host" id="opTeacherRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddTeacher">OK</button><span class="op-msg" id="opMsgTeacher"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormClass"><div class="op-row"><label>Класс</label><select id="opClassSel"></select></div><div class="op-grid-host" id="opClassRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddClass">OK</button><span class="op-msg" id="opMsgClass"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormSchool"><div class="op-hint-sm">День/слот закрыт для всей школы — окно не заполняется ни у кого.</div><div class="op-grid-host" id="opSchoolRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSchool">OK</button><span class="op-msg" id="opMsgSchool"></span></div></div>';
    forms.innerHTML = tabs + body;
    var body = '';
    body += '<div class="op-form" id="opFormTeacherSubstitution"><div class="op-row"><label>Нагрузка</label><select id="opLoadSel"></select></div>' +
      '<div class="op-row"><label>Заместитель</label><select id="opSubSel"></select></div>' +
      '<div class="op-row"><label>Дни</label><div class="op-days" id="opSubDays"></div></div><div class="op-cands" id="opSubCandidates"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSubstitution">Добавить</button><span class="op-msg" id="opMsgSub"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormRoom"><div class="op-row"><label>Кабинет</label><select id="opRoomSel"></select></div><div class="op-grid-host" id="opRoomRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddRoom">OK</button><span class="op-msg" id="opMsgRoom"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormTeacher"><div class="op-row"><label>Педагог</label><select id="opTeacherSel"></select></div><div class="op-grid-host" id="opTeacherRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddTeacher">OK</button><span class="op-msg" id="opMsgTeacher"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormClass"><div class="op-row"><label>Класс</label><select id="opClassSel"></select></div><div class="op-grid-host" id="opClassRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddClass">OK</button><span class="op-msg" id="opMsgClass"></span></div></div>';
    body += '<div class="op-form c-none" id="opFormSchool"><div class="op-hint-sm">День/слот закрыт для всей школы — окно не заполняется ни у кого.</div><div class="op-grid-host" id="opSchoolRows"></div>' +
      '<div class="op-actions"><button type="button" class="btn btn-primary" id="opAddSchool">OK</button><span class="op-msg" id="opMsgSchool"></span></div></div>';
    forms.innerHTML = tabs + body;
    forms.innerHTML = tabs + body;
    fillDayLabels();
    populateSelect("opLoadSel", (gOpts && gOpts.loads) || [], "label", "Не выбрана нагрузка");
    populateSelect("opSubSel", (gOpts && gOpts.teachers) || [], "name", "Не выбран заместитель");
    populateSelect("opRoomSel", (gOpts && gOpts.rooms) || [], "name", "Не выбран кабинет");
    populateSelect("opTeacherSel", (gOpts && gOpts.teachers) || [], "name", "Не выбран педагог");
    populateSelect("opClassSel", (gOpts && gOpts.classes) || [], "label", "Не выбран класс");
    bindOpFormButtons(maxSlots);
    bindOpTabs();
  }

  function bindOpTabs() {
    document.querySelectorAll(".op-tab-btn").forEach(function (btn) {
      btn.onclick = function () {
        document.querySelectorAll(".op-tab-btn").forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        var form = btn.getAttribute("data-op-form");
        document.querySelectorAll(".op-form").forEach(function (f) { f.classList.add("c-none"); });
        var target = document.getElementById("opForm" + (form === "teacher_substitution" ? "TeacherSubstitution" : form === "room_unavailability" ? "Room" : form === "teacher_unavailability" ? "Teacher" : form === "class_unavailability" ? "Class" : "School"));
        if (target) target.classList.remove("c-none");
      };
    });
  }
function ruleRowText(rule) {
    var m = dayLabels();
    if (rule.kind === "teacher_substitution") {
      var ds = (rule.days || []).map(function (d) { return m[String(d)] || String(d); });
      return { who: (rule.load_label || ("нагрузка " + (rule.load_id || ""))) + " → " + (rule.substitute_teacher_name || "заместитель"),
               when: ds.length ? ds.join(", ") : "—" };
    }
    var dayL = m[String(rule.day)] || String(rule.day);
    /* Н4-14: формулировка правила — ЕДИНАЯ (opSlotLabel сам даёт «Пн, физический слот …» с происхождением смены), без склеек дня. */
    var slotsArr = rule.slots && rule.slots.length ? rule.slots : [];
    var slotsTxt = slotsArr.length ? slotsArr.map(function (s) { return opSlotLabel(Number(rule.day), Number(s)); }).join('; ') : opSlotLabel(Number(rule.day), null);
    if (rule.kind === 'school_unavailability') return { who: 'Вся школа', when: slotsTxt };
    return { who: rule.label || ('запись ' + (rule.room_id || rule.teacher_id || rule.class_id || '')), when: slotsTxt };
  }

/* О-Ф2: ключ объекта правила для группировки (вид уже разделён списком kind) */
  function opRuleObjectKey(rule) {
    if (rule.kind === "school_unavailability") return "school";
    return String(rule.room_id != null ? rule.room_id : (rule.teacher_id != null ? rule.teacher_id : (rule.class_id != null ? rule.class_id : (rule.load_id != null ? rule.load_id : "?"))));
  }
  /* О-Ф2 (п.3): уровень сетки — «все сетки» (null/0) не смешивается с конкретной сеткой в одной группе */
  function opRuleGridLevel(rule) {
    var g = rule.grid_id;
    if (g == null || g === 0 || g === "0" || g === "") return "all";
    try { return "g" + String(Number(g)); } catch (e) { return "all"; }
  }
  /* О-Ф2 (п.1): сжать слоты в диапазоны — [1,2,3,7] -> "слоты 1-3, 7"; [] -> "весь день" */
  function opCompactSlotsText(slots) {
    var arr = (slots || []).slice().map(Number).filter(function (n) { return isFinite(n) && n > 0; });
    if (!arr.length) return "весь день";
    var uniq = []; arr.forEach(function (n) { if (uniq.indexOf(n) < 0) uniq.push(n); });
    uniq.sort(function (a, b) { return a - b; });
    var ranges = [], start = uniq[0], prev = uniq[0];
    for (var i = 1; i < uniq.length; i++) {
      if (uniq[i] === prev + 1) { prev = uniq[i]; }
      else { ranges.push([start, prev]); start = prev = uniq[i]; }
    }
    ranges.push([start, prev]);
    var parts = ranges.map(function (r) { return r[0] === r[1] ? String(r[0]) : String(r[0]) + "-" + String(r[1]); });
    return "слоты " + parts.join(", ");
  }
  /* О-Ф2 (п.1): все непустые слоты принадлежат только 1-й смене -> краткая подпись «(1-я смена)» */
  function opAllSlotsShift1(slots) {
    var arr = (slots || []).slice().map(Number).filter(function (n) { return isFinite(n) && n > 0; });
    if (!arr.length) return false;
    if (typeof opSlotOrigins !== "function") return false;
    return arr.every(function (s) { var os = opSlotOrigins(s); return os.length === 1 && os[0].shift === 1; });
  }
  /* О-Ф2: компактная подпись «Когда» группы дня — «Пн: слоты 1-8 (1-я смена)» / «Пн: весь день» */
  function opGroupWhen(day, slots) {
    var dayL = dayLabel(day);
    var slotsTxt = opCompactSlotsText(slots);
    if (slotsTxt === "весь день") return dayL + ": весь день";
    var s = dayL + ": " + slotsTxt;
    if (opAllSlotsShift1(slots)) s += " (1-я смена)";
    return s;
  }

  function renderOpRuleRow(body, rule) {
    var tr = document.createElement("tr");
    var tdKind = document.createElement("td");
    var chip = document.createElement("span"); chip.className = "op-kind-chip"; chip.textContent = kindShort(rule.kind); tdKind.appendChild(chip);
    var txt = ruleRowText(rule);
    var tdWho = document.createElement("td"); tdWho.textContent = txt.who + opRuleTagText(rule);
    var tdWhen = document.createElement("td"); tdWhen.textContent = txt.when;
    var tdDel = document.createElement("td");
    var btn = document.createElement("button"); btn.type = "button"; btn.className = "btn btn-mini op-del-btn"; btn.textContent = "Удалить";
    btn.setAttribute("data-kind", rule.kind); btn.setAttribute("data-id", String(rule.id));
    btn.onclick = function () {
      var kind = this.getAttribute("data-kind"), id = parseInt(this.getAttribute("data-id"), 10);
      if (!confirm("Удалить оперативное правило «" + kindShort(kind) + "»?")) return;
      var a = opApi();
      if (a && typeof a.delete_operational_rule === "function") {
        a.delete_operational_rule(kind, id).then(function (res) { if (res && res.ok) reloadOpList(); }).catch(function () {});
      }
    };
    tdDel.appendChild(btn);
    tr.appendChild(tdKind); tr.appendChild(tdWho); tr.appendChild(tdWhen); tr.appendChild(tdDel);
    body.appendChild(tr);
  }

  /* О-Ф2 (п.2): агрегированная строка «день: слоты …» — «Удалить» стирает ВСЕ правила группы (батч по id, без подтверждения) */
  function renderOpGroupRow(body, kind, day, slots, whoLabel, gridId, ids) {
    var tr = document.createElement("tr");
    var tdKind = document.createElement("td");
    var chip = document.createElement("span"); chip.className = "op-kind-chip"; chip.textContent = kindShort(kind); tdKind.appendChild(chip);
    var tdWho = document.createElement("td"); tdWho.textContent = (whoLabel || "Вся школа") + opRuleTagText({ grid_id: gridId });
    var tdWhen = document.createElement("td"); tdWhen.textContent = opGroupWhen(day, slots);
    var tdDel = document.createElement("td");
    var btn = document.createElement("button"); btn.type = "button"; btn.className = "btn btn-mini op-del-btn"; btn.textContent = "Удалить";
    btn.setAttribute("data-kind", kind); btn.setAttribute("data-ids", JSON.stringify(ids || []));
    btn.onclick = function () {
      var k = this.getAttribute("data-kind");
      var idsArr = JSON.parse(this.getAttribute("data-ids") || "[]");
      var a = opApi(); if (!a) return;
      if (typeof a.delete_operational_rules_batch === "function" && idsArr.length > 0) {
        a.delete_operational_rules_batch(k, idsArr).then(function (res) { if (res && res.ok) reloadOpList(); }).catch(function () {});
      } else if (idsArr.length === 1 && typeof a.delete_operational_rule === "function") {
        a.delete_operational_rule(k, idsArr[0]).then(function (res) { if (res && res.ok) reloadOpList(); }).catch(function () {});
      }
    };
    tdDel.appendChild(btn);
    tr.appendChild(tdKind); tr.appendChild(tdWho); tr.appendChild(tdWhen); tr.appendChild(tdDel);
    body.appendChild(tr);
  }
  function renderOpRules(maxSlots) {
    var body = document.getElementById("opRulesBody"); if (!body) return;
    var count = document.getElementById("opCount"); if (count) count.textContent = String(gRules.length);
    body.innerHTML = "";
    /* О-Ф1: группировка «Активные правила» по видам (порядок вкладок); О-Ф2: внутри вида — по (объект, уровень сетки, день) */
    var kindOrder = Object.keys(KIND_UI);
    var groupsByKind = {};
    gRules.forEach(function (rule) { var k = rule.kind || "teacher_substitution"; (groupsByKind[k] = groupsByKind[k] || []).push(rule); });
    var daySlotKinds = { school_unavailability: true, room_unavailability: true, teacher_unavailability: true, class_unavailability: true };
    kindOrder.forEach(function (kind) {
      var list = groupsByKind[kind];
      if (!list || !list.length) return;
      var hdr = document.createElement("tr"); hdr.className = "op-group-hdr";
      var th = document.createElement("td"); th.colSpan = 4; th.textContent = kindTitle(kind);
      th.style.background = "#ecefec"; th.style.fontWeight = "700"; th.style.textAlign = "left"; th.style.padding = "6px 8px"; th.style.borderTop = "2px solid #c9d6c9"; th.style.letterSpacing = ".2px";
      hdr.appendChild(th); body.appendChild(hdr);
      if (!daySlotKinds[kind]) {
        list.slice().sort(function (a, b) {
          var wa = String(ruleRowText(a).who || "").toLowerCase();
          var wb = String(ruleRowText(b).who || "").toLowerCase();
          return wa < wb ? -1 : wa > wb ? 1 : 0;
        }).forEach(function (rule) { renderOpRuleRow(body, rule); });
        return;
      }
      /* О-Ф2: одна строка на (объект, уровень сетки, день); слоты объединяются и сжимаются диапазоном */
      var dayGroups = {};
      list.forEach(function (rule) {
        var day = rule.day;
        if (day == null) { renderOpRuleRow(body, rule); return; }
        var key = opRuleObjectKey(rule) + "|" + opRuleGridLevel(rule) + "|" + String(day);
        if (!dayGroups[key]) dayGroups[key] = { kind: kind, day: day, gridId: rule.grid_id, whoLabel: null, ids: [], slots: [], wholeDay: false };
        var g = dayGroups[key];
        g.whoLabel = g.whoLabel || rule.label || (kind === "school_unavailability" ? "Вся школа" : ("запись " + (rule.room_id || rule.teacher_id || rule.class_id || "")));
        if (rule.slots && rule.slots.length) rule.slots.forEach(function (s) { if (g.slots.indexOf(s) < 0) g.slots.push(s); });
        else g.wholeDay = true;
        if (g.ids.indexOf(rule.id) < 0) g.ids.push(rule.id);
      });
      Object.keys(dayGroups).sort(function (ka, kb) {
        var ga = dayGroups[ka], gb = dayGroups[kb];
        var da = Number(ga.day) || 0, db = Number(gb.day) || 0;
        if (da !== db) return da - db;
        var wa = String(ga.whoLabel || "").toLowerCase(), wb = String(gb.whoLabel || "").toLowerCase();
        return wa < wb ? -1 : wa > wb ? 1 : 0;
      }).forEach(function (key) {
        var g = dayGroups[key];
        var slots = g.wholeDay ? [] : g.slots;
        renderOpGroupRow(body, g.kind, g.day, slots, g.whoLabel, g.gridId, g.ids);
      });
    });
  }

  async function reloadOpList() {
    var a = opApi();
    try { gRules = (a && typeof a.list_operational_rules === "function") ? (await a.list_operational_rules(null, opGridIdNum())).rules || [] : []; } catch (e) { gRules = []; }
    renderOpEmpty();
    renderOpRules(window.__opMaxSlots || 8);
  }

  function onAddSubstitution() {
    var loadSel = document.getElementById("opLoadSel"), subSel = document.getElementById("opSubSel");
    var loadId = parseInt(loadSel.value, 10), subId = parseInt(subSel.value, 10);
    var days = selectedSubDays();
    if (!loadSel.value) { opMsg("opMsgSub", "Выберите нагрузку", true); return; }
    if (!subSel.value) { opMsg("opMsgSub", "Выберите заместителя", true); return; }
    if (!days.length) { opMsg("opMsgSub", "Отметьте хотя бы один день", true); return; }
    var a = opApi();
    if (!a || typeof a.add_operational_rule !== "function") { opMsg("opMsgSub", "API недоступен", true); return; }
    a.add_operational_rule("teacher_substitution", opRuleScopeObj({ load_id: loadId, substitute_teacher_id: subId, days: days })).then(function (res) {
      if (res && res.ok) { opMsg("opMsgSub", "Добавлено: замена педагога"); reloadOpList(); document.querySelectorAll("#opSubDays input[type=checkbox]").forEach(function (cb) { cb.checked = false; }); }
      else opMsg("opMsgSub", (res && res.error) || "Ошибка добавления", true);
    }).catch(function () { opMsg("opMsgSub", "Ошибка добавления", true); });
  }
function onSuggestCandidates() {
    var loadSel = document.getElementById("opLoadSel"), days = selectedSubDays();
    var box = document.getElementById("opSubCandidates");
    if (!loadSel || !loadSel.value) { opMsg("opMsgSubCand", "Выберите нагрузку", true); return; }
    if (!days.length) { opMsg("opMsgSubCand", "Отметьте хотя бы один день", true); return; }
    if (!box) return;
    var a = opApi();
    if (!a || typeof a.get_substitution_candidates !== "function") { opMsg("opMsgSubCand", "API недоступно", true); return; }
    opMsg("opMsgSubCand", "Подбор кандидатов…", false);
    var loadId = parseInt(loadSel.value, 10);
    a.get_substitution_candidates(loadId, days).then(function (res) {
      if (!res || !res.ok) { opMsg("opMsgSubCand", (res && res.error) || "Ошибка подбора", true); return; }
      var all = (res.candidates_same_subject || []).concat(res.candidates_other || []);
      var daysJson = JSON.stringify(days);
      var html = "";
      if (!all.length) {
        html = '<div class="op-cands-empty">' + esc(res.no_candidates_reason || "Кандидатов нет") + "</div>";
      } else {
        html = '<div class="op-cands-title">Кандидаты (первые — ведут тот же предмет):</div>';
        (res.candidates_same_subject || []).forEach(function (c) {
          html += '<button type="button" class="op-cand-chip op-cand-same" data-load="' + loadId + '" data-sub="' + c.teacher_id + '" data-days="' + esc(daysJson) + '" title="' + esc(c.teacher_name + " — тот же предмет") + '">' + esc(c.teacher_name) + "</button>";
        });
        (res.candidates_other || []).forEach(function (c) {
          html += '<button type="button" class="op-cand-chip" data-load="' + loadId + '" data-sub="' + c.teacher_id + '" data-days="' + esc(daysJson) + '">' + esc(c.teacher_name) + "</button>";
        });
        html += '<div class="op-cands-hint">клик по кандидату — назначить замену в один клик</div>';
      }
      box.innerHTML = html;
      opMsg("opMsgSubCand", "", false);
    }).catch(function () { opMsg("opMsgSubCand", "Ошибка подбора", true); });
  }

  function bindEntityForm(kind, msgId, addBtnId, entitySelId, entityColId, rowsContainerId) {
    var btn = document.getElementById(addBtnId); if (!btn) return;
    btn.onclick = function () {
      var a = opApi();
      if (!a || typeof a.add_operational_rule !== "function") { opMsg(msgId, "API недоступен", true); return; }
      var sel = document.getElementById(entitySelId);
      var eid = parseInt(sel.value, 10);
      if (!sel.value) { opMsg(msgId, "Выберите запись справочника", true); return; }
      var rows = collectDayRows(rowsContainerId);
      if (!rows.length) { opMsg(msgId, "Добавьте хотя бы один день", true); return; }
      var order = [], firstErr = null;
      rows.forEach(function (r) {
        if (firstErr) return;
        var pr = parseSlots(r.text, window.__opMaxSlots || 8);
        if (!pr.ok) { firstErr = pr.error; return; }
        order.push({ day: r.day, slots: pr.slots });
      });
      if (firstErr) { opMsg(msgId, firstErr, true); return; }
      var obj = {}; obj[entityColId] = eid;
      order.forEach(function (it) { a.add_operational_rule(kind, opRuleScopeObj(Object.assign({}, obj, { day: it.day, slots: it.slots }))); });
      opMsg(msgId, "Добавлено: " + kindShort(kind) + " — " + order.length + " дн.");
      reloadOpList();
    };
  }
  function bindSchoolForm(msgId, addBtnId, rowsContainerId) {
    var btn = document.getElementById(addBtnId); if (!btn) return;
    btn.onclick = function () {
      var a = opApi();
      if (!a || typeof a.add_operational_rule !== "function") { opMsg(msgId, "API недоступен", true); return; }
      var rows = collectDayRows(rowsContainerId);
      if (!rows.length) { opMsg(msgId, "Добавьте хотя бы один день", true); return; }
      var order = [], firstErr = null;
      rows.forEach(function (r) { if (firstErr) return; var pr = parseSlots(r.text, window.__opMaxSlots || 8); if (!pr.ok) { firstErr = pr.error; return; } order.push({ day: r.day, slots: pr.slots }); });
      if (firstErr) { opMsg(msgId, firstErr, true); return; }
      order.forEach(function (it) { a.add_operational_rule("school_unavailability", opRuleScopeObj({ day: it.day, slots: it.slots })); });
      opMsg(msgId, "Добавлено: день/слот закрыт для всех — " + order.length + " дн.");
      reloadOpList();
    };
  }
  function bindOpFormButtons(maxSlots) {
    var btnSub = document.getElementById("opAddSubstitution"); if (btnSub) btnSub.onclick = onAddSubstitution;
    var candBtn = document.getElementById("opSubCandidatesBtn"); if (candBtn) candBtn.onclick = onSuggestCandidates;
    var candsBox = document.getElementById("opSubCandidates");
    if (candsBox) candsBox.onclick = function (e) {
      var chip = e.target.closest ? e.target.closest(".op-cand-chip") : null;
      if (!chip) return;
      var loadId = parseInt(chip.getAttribute("data-load"), 10), subId = parseInt(chip.getAttribute("data-sub"), 10);
      var days = JSON.parse(chip.getAttribute("data-days") || "[]");
      var a = opApi();
      if (!a || typeof a.add_operational_rule !== "function") { opMsg("opMsgSubCand", "API недоступно", true); return; }
      a.add_operational_rule("teacher_substitution", opRuleScopeObj({ load_id: loadId, substitute_teacher_id: subId, days: days })).then(function (res) {
        if (res && res.ok) { opMsg("opMsgSubCand", "Замена назначена", false); reloadOpList(); if (candsBox) candsBox.innerHTML = ""; }
        else opMsg("opMsgSubCand", (res && res.error) || "Ошибка назначения", true);
      }).catch(function () { opMsg("opMsgSubCand", "Ошибка назначения", true); });
    };
    bindEntityForm("room_unavailability", "opMsgRoom", "opAddRoom", "opRoomSel", "room_id", "opRoomRows");
    bindEntityForm("teacher_unavailability", "opMsgTeacher", "opAddTeacher", "opTeacherSel", "teacher_id", "opTeacherRows");
    bindEntityForm("class_unavailability", "opMsgClass", "opAddClass", "opClassSel", "class_id", "opClassRows");
    bindSchoolForm("opMsgSchool", "opAddSchool", "opSchoolRows");
  }
  async function onResetAll() {
    if (!confirm("Сбросить ВСЕ оперативные правила? Будут удалены временные правила (замены, недоступности, закрытые дни/слоты) одним нажатием. Постоянное в справочниках не трогается.")) return;
    var a = opApi();
    if (!a || typeof a.reset_operational_rules !== "function") return;
    var res = await a.reset_operational_rules().catch(function () { return { ok: false }; });
    if (res && res.ok) reloadOpList();
  }
  window.openOperationalSection = openOperationalSection;
  window.__opReloadList = reloadOpList;
})();

console.log('[LOAD] operational_section.js done');
/* Н4-9: экранирование */
function opEscX(s) { try { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); } catch (e) { return ''; } }

/* Н4-14: ЕДИНАЯ слот-математика (одна точка в коде, без копий по файлам).
   1-я смена: урок k = физический слот k (уроки 1..max1).
   2-я смена: урок k = физический слот shift2_start + k - 1 (урок 1 = слот s2, ... полная сетка по max_lessons_2, НЕ обрезанная слотами дня). */
function opShiftCfg() {
  var max1 = Number(window.__opMaxSlots || 8);
  if (!isFinite(max1) || max1 < 1) max1 = 8;
  var rawS2 = window.__opShift2Start;
  var s2 = (rawS2 != null) ? Number(rawS2) : 0;
  if (!isFinite(s2) || s2 < 2) s2 = 0;
  if (s2 > max1) s2 = max1;
  var rawM2 = (window.__opMaxLessons2 != null) ? Number(window.__opMaxLessons2) : 0;
  if (!isFinite(rawM2) || rawM2 < 0) rawM2 = 0;
  if (rawM2 > 128) rawM2 = 128;
  var day2 = (s2 > 1) ? Math.max(0, max1 - s2 + 1) : 0; /* слоты дня, доступные 2-й смене (фоллбэк, если max_lessons_2 не задан) */
  var max2 = (rawM2 > 0) ? rawM2 : day2;
  return { max1: max1, s2: s2, max2: max2, hasS2: (s2 > 1 && max2 > 0) };
}

/* Н4-14: урок смены -> физический слот (единая формула). */
function opLessonToSlot(shift, lesson) {
  var c = opShiftCfg();
  var l = Number(lesson);
  if (shift === 2 && c.hasS2) return c.s2 + l - 1;
  return l;
}

/* Н4-14: физический слот -> все происхождения (смена, урок). Для слотов стыка — два элемента. */
function opSlotOrigins(slot) {
  var c = opShiftCfg();
  var n = Number(slot);
  var out = [];
  if (n >= 1 && n <= c.max1) out.push({ shift: 1, lesson: n });
  if (c.hasS2) {
    var l2 = n - c.s2 + 1;
    if (l2 >= 1 && l2 <= c.max2) out.push({ shift: 2, lesson: l2 });
  }
  return out;
}

/* Н4-14: имя слота БЕЗ дня (для подписей строк/tooltip). Происхождение видно всегда. */
function opSlotName(slot) {
  if (slot == null || slot === '' || Number(slot) === 0) return 'весь день';
  var n = Number(slot);
  if (!n && n !== 0) return 'весь день';
  var origins = opSlotOrigins(slot);
  if (origins.length === 0) return 'физический слот ' + n;
  if (origins.length === 1) {
    var o = origins[0];
    return 'физический слот ' + n + ' (' + (o.shift === 2 ? '2-я смена: урок ' + o.lesson : '1-я смена: урок ' + o.lesson) + ')';
  }
  var a = origins[0], b = origins[1];
  var fmt = function (o) { return (o.shift === 2 ? '2-я смена: урок ' + o.lesson : '1-я смена: урок ' + o.lesson); };
  return 'физический слот ' + n + ' (' + fmt(a) + '; ' + fmt(b) + ')';
}

/* Н4-14: подпись правила/строки с днём (ЕДИНАЯ формулировка, без склеек). Пустой/нулевой слот = «весь день». */
function opSlotLabel(day, slot) {
  var m = (window.__opDayLabels && window.__opDayLabels.length) ? window.__opDayLabels : ['Пн','Вт','Ср','Чт','Пт','Сб'];
  var dayN = m[Number(day) - 1] || String(day);
  if (slot == null || slot === '' || Number(slot) === 0) return dayN + ' · весь день';
  var n = Number(slot);
  if (!n && n !== 0) return dayN + ' · весь день';
  return dayN + ', ' + opSlotName(n);
}

/* Н4-14: лимиты обеих смен (2-я смена — полная сетка по max_lessons_2). Обёртка над opShiftCfg для обратной совместимости. */
function opMaxLimits() {
  var c = opShiftCfg();
  return { max1: c.max1, s2: c.s2, max2: c.max2 };
}

/* Н4-12: класс смены из селектора (несколько источников + кэш-карта; не падает при пустом __currentOpOpts). До: всегда возвращал 1, если __currentOpOpts не заполнен. */
window.opClassShiftOf = function (selId) {
  var sel = document.getElementById(selId); if (!sel) return 1;
  var cid = Number(sel.value); if (!cid) return 1;
  var map = window.__opClassShiftById;
  if (map && Object.prototype.hasOwnProperty.call(map, cid)) return Number(map[cid]) || 1;
  var opts = window.__currentOpOpts || {};
  var cls = (opts.classes || []).find(function (c) { return Number(c.id) === cid; });
  return (cls && Number(cls.shift)) ? Number(cls.shift) : 1;
};

/* Н4-12: сбор «выключенных» физических слотов по дням (только дни с хотя бы одним слотом) */
window.opCollectOffs = function (kind) {
  var st = (window.__opGridState || {})[kind]; if (!st) return null;
  var out = {};
  (st.dayNums || []).forEach(function (dn) {
    var slots = Array.from((st.offs && st.offs[dn]) || []);
    if (slots.length) out[dn] = slots;
  });
  return out;
};

/* Н4-12: scope сетки (grid_id) для payload: конкретная сетка → её id; «Все сетки»/нет → null (общее правило) */
window.opGridScopeId = function () {
  var g = window.__opGridId;
  if (g == null || g === '' || g === 'all' || g === 0 || g === '0') return null;
  try { return Number(g); } catch (e) { return null; }
};

/* Н4-12: id мессадж-элемента вида */
window.__opMsgIdOf = function (kind) {
  return { room_unavailability: 'opMsgRoom', teacher_unavailability: 'opMsgTeacher', class_unavailability: 'opMsgClass', school_unavailability: 'opMsgSchool' }[kind] || 'opStatus';
};

/* Н4-12: глобальный вывод сообщения (вне IIFE) */
window.__opMsgG = function (id, text, isErr) {
  var el = document.getElementById(id); if (!el) return;
  el.textContent = text || '';
  el.className = 'op-msg' + (text ? (isErr ? ' op-err' : ' op-ok') : '');
};

/* Н4-12: построить эталонную сетку (две таблицы смен рядом). max2/s2 защищены от неверных значений (clamp сверху на 128, физ.слот от s2). */
window.opBuildDayGrid = function (kind, hostId, selId) {
  var host = document.getElementById(hostId); if (!host) return;
  var days = (window.__opDayLabels && window.__opDayLabels.length) ? window.__opDayLabels.slice() : ['Пн','Вт','Ср','Чт','Пт','Сб'];
  var m = (typeof opMaxLimits === 'function') ? opMaxLimits() : { max1: 8, s2: 0, max2: 0 };
  var useS1 = true, useS2 = true;
  if (kind === 'class_unavailability') { var cs = window.opClassShiftOf(selId); useS1 = cs === 1; useS2 = cs === 2; }
  var rows1 = [], rows2 = [];
  var cap1 = Math.min(Number(m.max1 || 0), 128);
  if (useS1) { for (var s = 1; s <= cap1; s++) rows1.push({ slot: s, lesson: s, shift: 1 }); }
  var cap2 = Math.min(Number(m.max2 || 0), 128);
  if (useS2) { for (var t = 1; t <= cap2; t++) rows2.push({ slot: (typeof opLessonToSlot === 'function') ? opLessonToSlot(2, t) : (Number(m.s2 || 0) + t - 1), lesson: t, shift: 2 }); }
  window.__opGridState = window.__opGridState || {};
  window.__opGridState[kind] = { hostId: hostId, days: days, dayNums: days.map(function (_, i) { return i + 1; }), rows1: rows1, rows2: rows2, offs: {} };
  var st = window.__opGridState[kind];

  /* Н4-14: подпись строки — из ЕДИНОЙ функции opSlotName (происхождение видно всегда, в т.ч. для слотов стыка). */
  function lessonTitle(r) {
    return 'Урок ' + r.lesson + (r.shift === 2 ? ' 2-й' : ' 1-й') + ' смены · ' + ((typeof opSlotName === 'function') ? opSlotName(r.slot) : ('физический слот ' + r.slot));
  }
  function dayHeader(i) { return '<th class="op-day" data-day="' + (i + 1) + '" title="Весь день: клик закрывает все уроки, повторный клик снимает (сброс дня)">' + opEscX(days[i]) + '</th>'; }
  function lessonCell(r, dn) { return '<td class="op-cell" data-day="' + dn + '" data-slot="' + r.slot + '" title="Клик: доступно / недоступно"></td>'; }

  var html = '<div class="op-day-grid">';
  if (useS1) {
    html += '<div class="op-shift-col"><div class="op-grid-title">1 смена</div><div class="op-grid op-grid-1"><table><thead><tr><th class="op-ag-corner">Урок</th>';
    days.forEach(function (d, i) { html += dayHeader(i); });
    html += '</tr></thead><tbody>';
    rows1.forEach(function (r) {
      html += '<tr><td class="op-lesson" data-slot="' + r.slot + '" title="' + opEscX(lessonTitle(r)) + ' · клик: урок на все дни">' + r.lesson + '</td>';
      st.dayNums.forEach(function (dn) { html += lessonCell(r, dn); });
      html += '</tr>';
    });
    html += '</tbody></table></div></div>';
  }
  if (useS2) {
    html += '<div class="op-shift-col"><div class="op-grid-title">2 смена</div><div class="op-grid op-grid-2"><table><thead><tr><th class="op-ag-corner">Урок</th>';
    days.forEach(function (d, i) { html += dayHeader(i); });
    html += '</tr></thead><tbody>';
    rows2.forEach(function (r) {
      html += '<tr><td class="op-lesson" data-slot="' + r.slot + '" title="' + opEscX(lessonTitle(r)) + ' · клик: урок на все дни">' + r.lesson + '</td>';
      st.dayNums.forEach(function (dn) { html += lessonCell(r, dn); });
      html += '</tr>';
    });
    html += '</tbody></table></div></div>';
  }
  html += '</div>';
  html += '<div class="op-grid-actions"><button type="button" class="btn btn-ok">OK</button></div>';
  host.innerHTML = html;

  var grids = host.querySelectorAll('.op-grid');
  grids.forEach(function (g) {
    g.querySelectorAll('.op-lesson').forEach(function (td) { td.onclick = function () { window.opToggleLesson(kind, Number(td.dataset.slot)); }; });
    g.querySelectorAll('.op-day').forEach(function (th) { th.onclick = function () { window.opToggleDay(kind, Number(th.dataset.day)); }; });
    g.querySelectorAll('.op-cell').forEach(function (td) { td.onclick = function () { window.opToggleCell(kind, Number(td.dataset.day), Number(td.dataset.slot)); }; });
  });
  host.querySelectorAll('.btn-ok').forEach(function (b) { b.onclick = function () { window.opSubmitDayGrid(kind, hostId, selId); }; });
  window.opRenderGrid(kind);
};
/* Н4-12: переключить весь день (каждый физ.слот — ОДИН раз, даже если в обеих сменных таблицах стыка 7|8; Set без дублей).
   День полностью закрыт (все слоты ✗) → повторный клик СНИМАЕТ правила дня (сброс); иначе — закрывает весь день. */
window.opToggleDay = function (kind, day) {
  var st = (window.__opGridState || {})[kind]; if (!st) return;
  var offs = st.offs[day] || new Set();
  var all = (st.rows1 || []).concat(st.rows2 || []);
  var seen = new Set(), slots = [];
  all.forEach(function (r) { if (r == null || seen.has(r.slot)) return; seen.add(r.slot); slots.push(r.slot); });
  var full = slots.length > 0 && slots.every(function (s) { return offs.has(s); });
  var next = new Set();
  if (!full) slots.forEach(function (s) { next.add(s); }); /* закрыть день; если full — оставить пустым (сброс) */
  st.offs[day] = next;
  window.opRenderGrid(kind);
};

/* Н4-12: переключить урок (физический слот) на ВСЕ дни недели — симметрия клику по дню. Один клик: доступно/недоступно. */
window.opToggleLesson = function (kind, slot) {
  var st = (window.__opGridState || {})[kind]; if (!st) return;
  var dayNums = st.dayNums || [];
  dayNums.forEach(function (dn) {
    var offs = st.offs[dn] || new Set();
    if (offs.has(slot)) offs.delete(slot); else offs.add(slot);
    st.offs[dn] = offs;
  });
  window.opRenderGrid(kind);
};

/* Н4-12: переключить одну ячейку (физический слот) */
window.opToggleCell = function (kind, day, slot) {
  var st = (window.__opGridState || {})[kind]; if (!st) return;
  var offs = st.offs[day] || new Set();
  if (offs.has(slot)) offs.delete(slot); else offs.add(slot);
  st.offs[day] = offs;
  window.opRenderGrid(kind);
};

/* Н4-12: отрисовать состояние ✓/✗ во всех таблицах по физ.слоту */
window.opRenderGrid = function (kind) {
  var st = (window.__opGridState || {})[kind]; if (!st) return;
  var host = st.hostId ? document.getElementById(st.hostId) : null;
  var grid = host ? host.querySelector('.op-day-grid') : document.querySelector('.op-day-grid');
  if (!grid) return;
  grid.querySelectorAll('.op-cell').forEach(function (td) {
    var day = Number(td.dataset.day), slot = Number(td.dataset.slot);
    var offs = st.offs[day] || new Set();
    td.className = 'op-cell ' + (offs.has(slot) ? 'off' : 'ok');
  });
};

/* Н4-12: отправить отмеченные слоты как оперативные правила (одно правило на день+физ.слот) и сбросить форму */
window.opSubmitDayGrid = function (kind, hostId, selId) {
  var a = (typeof window.opApi === 'function') ? window.opApi() : null;
  if (!a || typeof a.add_operational_rule !== 'function') { window.__opMsgG(window.__opMsgIdOf(kind), 'API недоступно', true); return; }
  var eColMap = { room_unavailability: 'room_id', teacher_unavailability: 'teacher_id', class_unavailability: 'class_id' };
  var eCol = eColMap[kind] || null;
  var eSel = selId ? document.getElementById(selId) : null;
  var eId = (eCol && eSel) ? Number(eSel.value) : 0;
  if (eCol && !eId) { window.__opMsgG(window.__opMsgIdOf(kind), 'Выберите запись справочника', true); return; }
  var offs = window.opCollectOffs(kind);
  if (!offs) { window.__opMsgG(window.__opMsgIdOf(kind), 'Сетка недоступности не построена', true); return; }
  var scope = window.opGridScopeId();
  var labelMap = { room_unavailability: 'Кабинет недоступен', teacher_unavailability: 'Педагог недоступен', class_unavailability: 'Класс недоступен', school_unavailability: 'День/слот закрыт для всех' };
  var dayCount = 0;
  Object.keys(offs).forEach(function (d) {
    var slots = offs[d];
    if (!slots || !slots.length) return;
    dayCount++;
    var payload = { day: Number(d), slots: slots };
    if (eCol && eId) payload[eCol] = eId;
    if (scope != null) payload.grid_id = scope;
    a.add_operational_rule(kind, payload);
  });
  if (dayCount === 0) { window.__opMsgG(window.__opMsgIdOf(kind), 'Отметьте хотя бы один слот (✗) или весь день кликом по шапке', true); return; }
  window.__opMsgG(window.__opMsgIdOf(kind), 'Добавлено: ' + (labelMap[kind] || kind) + ' — ' + dayCount + ' дн.', false);
  window.opBuildDayGrid(kind, hostId, selId);
  if (typeof window.__opReloadList === 'function') window.__opReloadList();
};

/* Н4-12: загрузка форм (вместо галочек Н4-9) — эталонная сетка для всех 4 видов недоступности + скрыть старые кнопки «OK» */
window.__opBootForms = function (maxSlots) {
  var kinds = [
    ['room_unavailability', 'opRoomRows', 'opRoomSel', 'opAddRoom'],
    ['teacher_unavailability', 'opTeacherRows', 'opTeacherSel', 'opAddTeacher'],
    ['class_unavailability', 'opClassRows', 'opClassSel', 'opAddClass'],
    ['school_unavailability', 'opSchoolRows', null, 'opAddSchool']
  ];
  kinds.forEach(function (it) {
    window.opBuildDayGrid(it[0], it[1], it[2]);
    var sel = document.getElementById(it[2]);
    if (sel) sel.onchange = function () { window.opBuildDayGrid(it[0], it[1], it[2]); };
    var oldBtn = document.getElementById(it[3]);
    if (oldBtn) { oldBtn.style.display = 'none'; oldBtn.onclick = null; }
  });
  var rb = document.getElementById('opReloadBtn');
  if (rb && typeof window.__opReloadList === 'function') rb.onclick = function () { window.__opReloadList(); };
};

/* Н4-12: пересборка сеток при переключении вкладки типа (идемпотентно) */
window.__opRebuildGrids = function () {
  var kinds = [['room_unavailability', 'opRoomRows', 'opRoomSel'], ['teacher_unavailability', 'opTeacherRows', 'opTeacherSel'], ['class_unavailability', 'opClassRows', 'opClassSel'], ['school_unavailability', 'opSchoolRows', null]];
  kinds.forEach(function (it) { try { window.opBuildDayGrid(it[0], it[1], it[2]); } catch (e) { console.error('[op grid rebuild]', e); } });
};

/* Н4-9фикс: глобальный API-доступ (кнопки добавления вне IIFE) */
if (typeof opApi !== 'function') {
  window.opApi = function () { try { return (window.pywebview && window.pywebview.api) || null; } catch (e) { return null; } };
}