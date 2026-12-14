
let __currentLoadsTab = 'plan';
let __planGrades = [];
let __selectedPlanGrade = null;
let __planRows = [];
let __planSubjects = [];
let __planStatusMsg = '';
let __planErrorMsg = '';
let __planHighlightRowId = null;
let __loadsCtx = null;
let __selectedLoadClassId = null;
let __loadsStatusMsg = '';
let __loadsErrorMsg = '';
let __selectedTeacherLoadId = null;
let __teacherLoadsCtx = null;

const LOADS_TABS = [
  { id: 'plan', label: 'Учебный план' },
  { id: 'classes', label: 'Нагрузки классов' },
  { id: 'teachers', label: 'Нагрузки педагога' }
];

function getClassCapacityInfo(shiftNum) {
  const info = __loadsCtx?.school_info || (typeof __gridMeta !== 'undefined' ? __gridMeta : {}) || {};
  const rawDays = info.study_days ?? info.school_days;
  const daysCount = Array.isArray(rawDays)
    ? rawDays.length
    : parseInt(rawDays, 10);
  const isShift2 = Number(shiftNum) === 2;
  const lessonsPerDay = isShift2
    ? parseInt(info.max_lessons_2, 10)
    : parseInt(info.max_lessons_1 ?? info.lessons_per_day, 10);

  const valid = !isNaN(daysCount) && daysCount > 0 && !isNaN(lessonsPerDay) && lessonsPerDay > 0;
  return {
    daysCount: valid ? daysCount : 0,
    lessonsPerDay: valid ? lessonsPerDay : 0,
    capacity: valid ? daysCount * lessonsPerDay : null
  };
}

function getClassChipMeta(cls, loadsForClass, planHoursMap, conflictCount) {
  const capInfo = getClassCapacityInfo(cls && cls.shift);
  // B20: конфликты/уточнения чипа — из единого источника __schedCellIssues (те же проверки, что красят ячейки), если доступен
  const checks = (typeof window !== 'undefined' && typeof window.schedClassChecks === 'function') ? window.schedClassChecks(cls && cls.id) : null;
  const cc = (checks && checks.conflictCount != null) ? checks.conflictCount : (conflictCount == null ? 0 : conflictCount);
  const clc = (checks && checks.clarifyCount != null) ? checks.clarifyCount : 0;
  const statusMeta = classChipStatus(loadsForClass, planHoursMap, cc, clc, Number((cls && cls.hours_basket) || 0));

  const nHours = statusMeta.nHours;
  const extraLoads = (loadsForClass || []).filter(l => l != null && l.parent_load_id == null && Number(l.is_extra || 0) === 1);
  const extraHours = extraLoads.reduce((sum, l) => sum + (parseInt(l.hours, 10) || 0), 0);
  const overHours = capInfo.capacity != null && nHours > capInfo.capacity ? (nHours - capInfo.capacity) : 0;

  return {
    status: statusMeta.status,
    priority: statusMeta.priority,
    nHours,
    extraHours,
    mHours: statusMeta.mHours,
    hasPlan: statusMeta.hasPlan,
    kTeachers: statusMeta.kTeachers,
    lCount: statusMeta.lCount,
    overHours,
    capInfo,
    conflictCount: statusMeta.conflictCount,
    clarifyCount: statusMeta.clarifyCount,
  };
}

function getChipStyle(status, isSelected) {
  // B5: единый стиль чипа — делегирует classChipStyle (цвет = статус, выбранность = рамка)
  return classChipStyle(status, isSelected);
}

function renderLoadsSubtabs(activeTab = 'plan') {
  return `
    <div class="subtabs" role="tablist">
      ${LOADS_TABS.map(t => {
        return `
          <button
            type="button"
            class="subtab-btn ${t.id === activeTab ? 'active' : ''}"
            data-loads-tab="${t.id}"
          >${esc(t.label)}</button>
        `;
      }).join('')}
    </div>
  `;
}

function bindLoadsSubtabs() {
  document.querySelectorAll('[data-loads-tab]').forEach(btn => {
    btn.onclick = async () => {
      const tab = btn.dataset.loadsTab;
      if (!tab) return;
      await openLoadsSection(tab);
    };
  });
}

async function fetchPlanSubjects(api) {
  if (typeof __cachedSubjects !== 'undefined' && Array.isArray(__cachedSubjects) && __cachedSubjects.length) {
    return __cachedSubjects;
  }
  if (typeof __currentSubjects !== 'undefined' && Array.isArray(__currentSubjects) && __currentSubjects.length) {
    return __currentSubjects;
  }
  if (api && typeof api.get_subjects === 'function') {
    try {
      const list = (await api.get_subjects()) || [];
      if (typeof __cachedSubjects !== 'undefined') __cachedSubjects = list;
      return list;
    } catch (_) {}
  }
  return [];
}

async function loadPlanTabData() {
  __planErrorMsg = '';
  const api = await waitForApi();
  if (!api) return;

  __planSubjects = await fetchPlanSubjects(api);

  if (typeof api.get_plan_grades === 'function') {
    try {
      __planGrades = (await api.get_plan_grades()) || [];
    } catch (e) {
      __planGrades = [];
      __planErrorMsg = 'Не удалось загрузить параллели: ' + String(e);
    }
  } else {
    const gradeSet = new Set();
    for (const c of (typeof __currentClasses !== 'undefined' ? __currentClasses : [])) {
      const g = Number(c.parallel);
      if (!isNaN(g) && g >= 1) gradeSet.add(g);
    }
    __planGrades = Array.from(gradeSet).sort((a, b) => a - b);
  }

  if (!__planGrades.length) {
    __selectedPlanGrade = null;
    __planRows = [];
    renderLoadsSectionView();
    return;
  }

  if (!__planGrades.includes(Number(__selectedPlanGrade))) {
    __selectedPlanGrade = __planGrades[0];
  }

  if (typeof api.get_plan === 'function') {
    try {
      __planRows = (await api.get_plan(__selectedPlanGrade)) || [];
    } catch (e) {
      __planRows = [];
      __planErrorMsg = 'Не удалось загрузить учебный план: ' + String(e);
    }
  } else {
    __planRows = [];
  }

  renderLoadsSectionView();
}

function renderPlanTabBody() {
  if (!__planGrades.length) {
    return `
      <div class="empty-box" id="loadsTabBody">
        <p class="c-m0"><strong>В школе пока нет классов с параллелями.</strong></p>
        <p class="c-mb0">Сначала добавьте классы в разделе «Справочники → Классы», чтобы выбирать параллель для учебного плана.</p>
      </div>
    `;
  }

  const usedSubjectIds = new Set((__planRows || []).map(r => Number(r.subject_id)));
  const availableSubjects = (__planSubjects || []).filter(s => !usedSubjectIds.has(Number(s.id)));

  const gradeOptionsHtml = __planGrades
    .map(g => `<option value="${esc(g)}" ${Number(g) === Number(__selectedPlanGrade) ? 'selected' : ''}>${esc(g)} параллель</option>`)
    .join('');

  const subjectOptionsHtml = availableSubjects.length
    ? `<option value="">Выберите предмет для добавления...</option>` +
      availableSubjects
        .map(s => {
          const shortLbl = s.short_name ? ` (${s.short_name})` : '';
          return `<option value="${esc(s.id)}">${esc(s.name + shortLbl)}</option>`;
        })
        .join('')
    : `<option value="">Все предметы справочника уже добавлены в план этой параллели</option>`;

  const totalHours = (__planRows || []).reduce((acc, r) => acc + (parseInt(r.hours_per_week, 10) || 0), 0);

  const isNewRow = (row) => __planHighlightRowId != null && Number(row.id) === Number(__planHighlightRowId);

  const displayPlanRows = [...(__planRows || [])].sort((a, b) => {
    const aNew = isNewRow(a) ? 1 : 0;
    const bNew = isNewRow(b) ? 1 : 0;
    if (aNew !== bNew) return bNew - aNew;
    return String(a.subject_name).localeCompare(String(b.subject_name), 'ru', { sensitivity: 'base' });
  });

  const tableRowsHtml = (__planRows || []).length
    ? displayPlanRows
        .map(row => {
          const shortBadge = row.short_name
            ? ` <span class="class-meta">(${esc(row.short_name)})</span>`
            : '';
          const isDivided = Number(row.has_groups) === 1 || row.has_groups === 'yes';
          const isNew = isNewRow(row);
          const newBadge = isNew
            ? ` <span class="plan-row-new-badge">новое</span>`
            : '';

          return `
            <tr data-plan-id="${esc(row.id)}" ${isNew ? 'class="plan-row-new"' : ''}>
              <td><strong>${esc(row.subject_name)}</strong>${shortBadge}${newBadge}</td>
              <td style="width:120px;">
                <input
                  type="number"
                  class="plan-row-hours"
                  data-plan-id="${esc(row.id)}"
                  min="0"
                  max="99"
                  value="${esc(row.hours_per_week ?? 0)}"
                  style="width:76px;font-size:14px;padding:5px 8px;"
                >
              </td>
              <td style="width:160px;">
                <label style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;">
                  <input
                    type="checkbox"
                    class="plan-row-groups"
                    data-plan-id="${esc(row.id)}"
                    ${isDivided ? 'checked' : ''}
                  >
                  <span>делится на подгруппы</span>
                </label>
              </td>
              <td style="width:60px;text-align:right;">
                <button
                  type="button"
                  class="chip-del plan-row-del"
                  data-plan-id="${esc(row.id)}"
                  title="Удалить строку из плана"
                >×</button>
              </td>
            </tr>
          `;
        })
        .join('')
    : `
      <tr>
        <td colspan="4" class="msg-muted" style="text-align:center;padding:16px;">
          Для ${esc(__selectedPlanGrade)} параллели строки учебного плана ещё не добавлены.
        </td>
      </tr>
    `;

  return `
    <div id="loadsTabBody">
      <div class="toolbar" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <label style="display:inline-flex;align-items:center;gap:8px;margin:0;">
            <span>Параллель:</span>
            <select id="planGradeSelect" class="c-pad-sm">${gradeOptionsHtml}</select>
          </label>
          <span class="badge-subj">Строк: ${(__planRows || []).length} · Сумма часов: ${totalHours}</span>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <select id="planAddSubjectSelect" class="c-pad-sm" ${availableSubjects.length ? '' : 'disabled'}>
            ${subjectOptionsHtml}
          </select>
          <input
            type="number"
            id="planAddHours"
            class="c-pad-sm"
            min="0"
            max="99"
            value="2"
            style="width:76px;font-size:14px;padding:5px 8px;"
          >
          <label style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;font-size:13px;">
            <input type="checkbox" id="planAddGroups" style="cursor:pointer;">
            <span>делится на подгруппы</span>
          </label>
          <button type="button" class="btn btn-primary c-pad-md" id="planAddRowBtn" ${availableSubjects.length ? '' : 'disabled'}>
            + Добавить
          </button>
          <button type="button" class="btn c-pad-md" id="applyPlanToGradeBtn">
            Применить план к параллели
          </button>
        </div>
      </div>

      ${__planErrorMsg ? `<div class="msg-err c-mb">${esc(__planErrorMsg)}</div>` : ''}
      ${__planStatusMsg ? `<div class="msg-ok c-mb">${esc(__planStatusMsg)}</div>` : ''}

      <table class="data-table c-w100">
        <thead>
          <tr>
            <th class="c-left">Предмет</th>
            <th class="c-left">Часов в неделю</th>
            <th class="c-left">Подгруппы</th>
            <th class="c-right"></th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
        </tbody>
      </table>
    </div>
  `;
}

function bindPlanTabEvents() {
  const gradeSel = document.getElementById('planGradeSelect');
  if (gradeSel) {
    gradeSel.onchange = async () => {
      __selectedPlanGrade = parseInt(gradeSel.value, 10);
      __planStatusMsg = '';
      __planHighlightRowId = null;
      await loadPlanTabData();
    };
  }

  const addBtn = document.getElementById('planAddRowBtn');
  const subjSel = document.getElementById('planAddSubjectSelect');
  const hoursInp = document.getElementById('planAddHours');
  const groupsCb = document.getElementById('planAddGroups');
  if (addBtn && subjSel) {
    addBtn.onclick = async () => {
      __planStatusMsg = '';
      __planErrorMsg = '';
      const subjId = parseInt(subjSel.value, 10);
      if (isNaN(subjId)) {
        __planErrorMsg = 'Выберите предмет из списка.';
        renderLoadsSectionView();
        return;
      }

      let hoursVal = hoursInp ? parseInt(hoursInp.value, 10) : 2;
      if (isNaN(hoursVal) || hoursVal < 0) hoursVal = 0;
      if (hoursVal > 99) hoursVal = 99;
      if (hoursInp) hoursInp.value = String(hoursVal);
      const hasGroups = groupsCb && groupsCb.checked ? 1 : 0;

      const api = await waitForApi();
      if (!api || typeof api.add_plan_row !== 'function') {
        __planErrorMsg = 'Метод add_plan_row недоступен в API.';
        renderLoadsSectionView();
        return;
      }

      const res = await api.add_plan_row(__selectedPlanGrade, subjId, hoursVal, hasGroups);
      if (res && res.ok === false) {
        __planErrorMsg = res.error || 'Не удалось добавить строку плана.';
        renderLoadsSectionView();
        return;
      }

      if (res && res.id != null) {
        __planHighlightRowId = res.id;
      }
      __planStatusMsg = 'Строка добавлена в план.';
      await loadPlanTabData();
    };
  }

  const applyBtn = document.getElementById('applyPlanToGradeBtn');
  if (applyBtn) {
    applyBtn.onclick = () => openApplyPlanPreviewModal();
  }

  async function saveRowInline(planId) {
    const hoursInput = document.querySelector(`.plan-row-hours[data-plan-id="${CSS.escape(String(planId))}"]`);
    const groupsInput = document.querySelector(`.plan-row-groups[data-plan-id="${CSS.escape(String(planId))}"]`);
    if (!hoursInput || !groupsInput) return;

    let hoursVal = parseInt(hoursInput.value, 10);
    if (isNaN(hoursVal) || hoursVal < 0) hoursVal = 0;
    if (hoursVal > 99) hoursVal = 99;
    hoursInput.value = String(hoursVal);

    const hasGroups = groupsInput.checked ? 1 : 0;
    const api = await waitForApi();
    if (!api || typeof api.update_plan_row !== 'function') return;

    const res = await api.update_plan_row(planId, hoursVal, hasGroups);
    if (res && res.ok === false) {
      __planErrorMsg = res.error || 'Ошибка сохранения строки плана.';
      renderLoadsSectionView();
      return;
    }

    __planErrorMsg = '';
    await loadPlanTabData();
  }

  document.querySelectorAll('.plan-row-hours').forEach(inp => {
    inp.onchange = async () => {
      const id = parseInt(inp.dataset.planId, 10);
      if (!isNaN(id)) await saveRowInline(id);
    };
  });

  document.querySelectorAll('.plan-row-groups').forEach(cb => {
    cb.onchange = async () => {
      const id = parseInt(cb.dataset.planId, 10);
      if (!isNaN(id)) await saveRowInline(id);
    };
  });

  document.querySelectorAll('.plan-row-del').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.planId, 10);
      if (isNaN(id)) return;
      const api = await waitForApi();
      if (!api || typeof api.delete_plan_row !== 'function') return;
      await api.delete_plan_row(id);
      __planStatusMsg = 'Строка удалена из плана.';
      await loadPlanTabData();
    };
  });
}

async function loadClassLoadsTabData() {
  __loadsErrorMsg = '';
  const api = await waitForApi();
  if (!api || typeof api.get_loads_context !== 'function') {
    __loadsErrorMsg = 'Метод get_loads_context недоступен в API.';
    renderLoadsSectionView();
    return;
  }

  __loadsCtx = await api.get_loads_context(__selectedLoadClassId);
  if (__loadsCtx && __loadsCtx.selected_class_id != null) {
    __selectedLoadClassId = Number(__loadsCtx.selected_class_id);
  }
  renderLoadsSectionView();
}

function renderClassLoadsTabBody() {
  if (!__loadsCtx || !(__loadsCtx.classes || []).length) {
    return `
      <div class="empty-box" id="loadsTabBody">
        <p class="c-m0"><strong>В школе пока нет классов.</strong></p>
        <p class="c-mb0">Создайте классы в разделе «Справочники → Классы», чтобы назначать нагрузки.</p>
      </div>
    `;
  }

  const classes = __loadsCtx.classes || [];
  const activeClass = classes.find(c => Number(c.id) === Number(__selectedLoadClassId)) || classes[0];
  const subjects = __loadsCtx.subjects || [];
  const planHoursMap = __loadsCtx.plan_hours_map || {};
  const unassignedPlanSet = new Set((__loadsCtx.unassigned_plan_subject_ids || []).map(Number));
  const teachersBySubj = __loadsCtx.teachers_by_subject || {};
  const loads = __loadsCtx.loads || [];

  const sortedClasses = [...classes].sort((a, b) => {
    const loadsA = Number(a.id) === Number(activeClass.id) ? loads : (a.loads || []);
    const loadsB = Number(b.id) === Number(activeClass.id) ? loads : (b.loads || []);
    const mapA = Number(a.id) === Number(activeClass.id) ? planHoursMap : (a.plan_hours_map || {});
    const mapB = Number(b.id) === Number(activeClass.id) ? planHoursMap : (b.plan_hours_map || {});
    const ma = getClassChipMeta(a, loadsA, mapA);
    const mb = getClassChipMeta(b, loadsB, mapB);
    if (ma.priority !== mb.priority) return ma.priority - mb.priority;
    return String(a.label).localeCompare(String(b.label), 'ru');
  });

  const chipsHtml = sortedClasses.map(c => {
    const cLoads = Number(c.id) === Number(activeClass.id) ? loads : (c.loads || []);
    const cMap = Number(c.id) === Number(activeClass.id) ? planHoursMap : (c.plan_hours_map || {});
    const meta = getClassChipMeta(c, cLoads, cMap);
    const isSelected = Number(c.id) === Number(activeClass.id);
    const dotHtml = classChipConflictDot(meta.conflictCount, meta.status);
    const tip = classChipTooltip(meta);
    return `
      <button
        type="button"
        class="class-chip status-${meta.status} ${isSelected ? 'is-selected' : ''}"
        data-class-id="${esc(c.id)}"
        title="${esc(tip)}"
        style="padding:7px 13px;font-size:14px;border-radius:8px;cursor:pointer;${getChipStyle(meta.status, isSelected)}"
      >
        ${esc(c.label)}${dotHtml}
      </button>
    `;
  }).join('');

  const activeMeta = getClassChipMeta(activeClass, loads, planHoursMap);

  const extraBadgeHtml = activeMeta.extraHours > 0
    ? `<span class="badge-subj">+ ${esc(activeMeta.extraHours)} доп</span>`
    : '';

  const counterHtml = activeMeta.hasPlan
    ? `
      <span style="font-size:14px;">
        По плану: <strong>${activeMeta.nHours}</strong> из <strong>${activeMeta.mHours}</strong> ч · учителя: <strong>${activeMeta.kTeachers}</strong> из <strong>${activeMeta.lCount}</strong>
      </span>
      ${extraBadgeHtml}
    `
    : `
      <span class="msg-muted" style="font-size:14px;">План параллели не заполнен</span>
      <button type="button" class="btn" id="goToPlanFromNoPlanCounterBtn" data-grade="${esc(activeClass.grade)}" style="font-size:13px;padding:4px 10px;">
        Открыть учебный план
      </button>
      ${extraBadgeHtml}
    `;

  const overflowHtml = activeMeta.overHours > 0
    ? `<div style="width:100%;color:#b91c1c;font-weight:600;font-size:13px;margin-top:2px;">на ${activeMeta.overHours} часов больше, чем влезает в неделю (${activeMeta.capInfo.daysCount} дней × ${activeMeta.capInfo.lessonsPerDay} уроков)</div>`
    : '';

  const hasPlan = !!activeMeta.hasPlan;
  const availableSubjects = subjects.filter(s => unassignedPlanSet.has(Number(s.id)));
  const canAddSubject = hasPlan && availableSubjects.length > 0;

  let subjControlHtml;
  if (!hasPlan) {
    subjControlHtml = `
      <span class="msg-muted" style="font-size:14px;">План параллели не заполнен</span>
      <button type="button" class="btn" id="goToPlanFromNoPlanAddBtn" data-grade="${esc(activeClass.grade)}" style="font-size:13px;padding:4px 10px;">
        Открыть учебный план
      </button>`;
  } else if (!availableSubjects.length) {
    subjControlHtml = `<span class="msg-muted" style="font-size:14px;">Все предметы плана параллели уже добавлены</span>`;
  } else {
    subjControlHtml = `<select id="loadAddSubjectSelect" class="c-pad-sm">` + [
      `<option value="">Выберите предмет...</option>`,
      ...availableSubjects.map(s => {
        const sid = Number(s.id);
        const pHrs = planHoursMap[String(sid)];
        return `<option value="${esc(sid)}">${esc(s.name)} [в плане: ${pHrs ?? 0} ч.]</option>`;
      }),
    ].join('') + `</select>`;
  }

  const sameGradeOtherClasses = classes.filter(
    c => String(c.grade) === String(activeClass.grade) && Number(c.id) !== Number(activeClass.id)
  );

  const childrenByParent = new Map();
  for (const l of loads) {
    if (l.parent_load_id != null) {
      const pid = Number(l.parent_load_id);
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(l);
    }
  }
  const rootLoads = loads.filter(l => l.parent_load_id == null);

  function renderTeacherSelectHtml(item, isSubgroup = false) {
    const sid = Number(item.subject_id);
    const allowedTeachers = teachersBySubj[String(sid)] || [];
    const allowedIds = new Set(allowedTeachers.map(t => Number(t.id)));
    const curTid = item.teacher_id != null ? Number(item.teacher_id) : null;
    // КЧ1: «класс.рук.» — пункт первым, с подставляемой фамилией классрука класса в скобках.
    const cls = (__loadsCtx?.classes || []).find(c => Number(c.id) === Number(item.class_id));
    const hrName = cls && cls.homeroom_teacher_name ? cls.homeroom_teacher_name : '';
    const isHr = Number(item.teacher_is_homeroom || 0) === 1;
    const hrLabel = hrName ? `класс.рук. (${hrName})` : 'класс.рук.';

    let opts = `<option value="homeroom" ${isHr ? 'selected' : ''}>${esc(hrLabel)}</option>`;
    opts += `<option value="" ${(!isHr && curTid == null) ? 'selected' : ''}>Не назначен</option>`;
    for (const t of allowedTeachers) {
      opts += `<option value="${esc(t.id)}" ${(!isHr && Number(t.id) === curTid) ? 'selected' : ''}>${esc(t.name)}</option>`;
    }
    if (!allowedTeachers.length) {
      opts += `<option value="" disabled>нет педагогов с этим предметом, назначить всё равно</option>`;
    }
    if (!isHr && curTid != null && !allowedIds.has(curTid)) {
      opts += `<option value="${esc(curTid)}" selected>${esc(item.teacher_name || `Педагог #${curTid}`)} (вне списка предмета)</option>`;
    }

    const clsName = isSubgroup ? 'sub-row-teacher' : 'load-row-teacher';
    const dataAttr = isSubgroup ? `data-sub-id="${esc(item.id)}" data-parent-id="${esc(item.parent_load_id)}"` : `data-load-id="${esc(item.id)}"`;
    let out = `<select class="${clsName}" ${dataAttr} data-prev-teacher="${curTid ?? ''}" style="font-size:13px;padding:5px 7px;">${opts}</select>`;
    // КЧ1: классрук не назначен — красная причина в строке нагрузки.
    if (item.homeroom_unresolved) {
      out += `<div class="msg-err" style="margin-top:3px;font-size:11px;padding:2px 6px;">назначь классрука класса</div>`;
    }
    return out;
  }

  function renderPairModeSelectHtml(item, isSubgroup = false) {
    const pm = Number(item.pair_mode || 0);
    const clsName = isSubgroup ? 'sub-row-pair' : 'load-row-pair';
    const attr = isSubgroup ? `data-sub-id="${esc(item.id)}"` : `data-load-id="${esc(item.id)}"`;
    return `
      <select class="${clsName}" ${attr} style="font-size:13px;padding:5px 7px;">
        <option value="0" ${pm === 0 ? 'selected' : ''}>можно</option>
        <option value="1" ${pm === 1 ? 'selected' : ''}>нельзя</option>
        <option value="2" ${pm === 2 ? 'selected' : ''}>любит (двойка)</option>
      </select>
    `;
  }

  const rowsHtml = rootLoads.map(item => {
    const subs = childrenByParent.get(Number(item.id)) || [];
    const isSplit = subs.length > 0;
    const srcBadge = item.source === 'plan'
      ? ` <span class="class-meta">(из плана)</span>`
      : ` <span class="class-meta">(вручную)</span>`;
    const isExtra = Number(item.is_extra || 0) === 1;

    if (!isSplit) {
      const hrsVal = Number(item.hours || 0);
      const pmVal = Number(item.pair_mode || 0);
      const oddPairWarn = (pmVal === 2 && hrsVal % 2 !== 0)
        ? `<div style="color:#b45309;font-size:12px;margin-top:3px;">один урок останется непарным</div>`
        : '';

      return `
        <tr data-load-id="${esc(item.id)}">
          <td>
            <div><strong>${esc(item.subject_name)}</strong>${srcBadge}${item.pair_id ? ` <span style="padding:2px 8px;border-radius:6px;background:#e0e7ff;color:#3730a3;border:1px solid #c7d2fe;font-size:11px;font-weight:600;" title="Эта нагрузка ходит в один слот с «${esc(item.pair_other_subject || 'предметом')}» (пара предметов): часы и уроки у каждого свои, связь можно развязать в любой момент">в паре с ${esc(item.pair_other_subject || 'предметом')}</span>` : ''}</div>
            <input
              type="text"
              class="load-row-note"
              data-load-id="${esc(item.id)}"
              value="${esc(item.note || '')}"
              placeholder="Примечание..."
              style="margin-top:4px;font-size:12px;padding:3px 6px;width:100%;max-width:220px;"
            >
            ${oddPairWarn}
          </td>
          <td>${renderTeacherSelectHtml(item, false)}</td>
          <td style="width:110px;">
            <input
              type="number"
              class="load-row-hours"
              data-load-id="${esc(item.id)}"
              min="0"
              max="99"
              value="${esc(hrsVal)}"
              style="width:72px;font-size:14px;padding:5px 7px;"
            >
          </td>
          <td class="c-w130">${renderPairModeSelectHtml(item, false)}</td>
          <td style="width:150px;">
            <div style="display:flex;flex-direction:column;gap:4px;">
              <label style="display:inline-flex;align-items:center;gap:5px;margin:0;font-size:12px;cursor:pointer;">
                <input type="checkbox" class="load-row-extra" data-load-id="${esc(item.id)}" ${isExtra ? 'checked' : ''}>
                <span>дополнительная</span>
              </label>
              <button type="button" class="btn load-split-btn" data-load-id="${esc(item.id)}" style="font-size:12px;padding:3px 8px;width:fit-content;">
                Разделить на подгруппы
              </button>
              ${item.pair_id ? `<button type="button" class="btn-mini" data-unbind-pair="${esc(item.pair_id)}" title="Развязать пару предметов: связь снимается, уже поставленные уроки обеих нагрузок остаются" style="font-size:11px;padding:2px 6px;width:fit-content;">Развязать пару</button>` : ''}
            </div>
          </td>
          <td style="width:46px;text-align:right;">
            <button type="button" class="chip-del load-row-del" data-load-id="${esc(item.id)}" title="Удалить нагрузку">×</button>
          </td>
        </tr>
      `;
    }

    const parentHrs = Number(item.hours || 0);

    // Д1.1: половина деления ВСЕГДА предмет родителя. Выпадающий список предметов
    // у половин убран. «Старые» деления, где предметы половин различаются (тестовое
    // Био/История), не ломаем: плашка + смену предметов не предлагаем.
    const halfSubjIds = subs.map(s => Number(s.subject_id));
    const legacySplit = subs.length > 0
      && (new Set(halfSubjIds).size > 1 || halfSubjIds.some(sid => sid !== Number(item.subject_id)));
    const legacyBadgeHtml = legacySplit
      ? ` <span style="padding:2px 8px;border-radius:6px;background:#fee2e2;color:#9b1c1c;border:1px solid #fca5a5;font-size:11px;font-weight:600;">Создано по старым правилам, пересоздай как пару предметов</span>`
      : '';

    const parentHeaderRow = `
      <tr data-load-id="${esc(item.id)}" style="background:#f8fafc;">
        <td colspan="2">
          <strong>${esc(item.subject_name)}</strong>${srcBadge}${legacyBadgeHtml}
          <span class="class-meta" style="margin-left:6px;">(по подгруппам)</span>
        </td>
        <td style="width:110px;">
          <input
            type="number"
            class="load-parent-hours"
            data-load-id="${esc(item.id)}"
            min="0"
            max="99"
            value="${esc(parentHrs)}"
            style="width:72px;font-size:14px;padding:5px 7px;"
          >
        </td>
        <td class="c-w130"><span class="class-meta">общие часы</span></td>
        <td style="width:150px;">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <label style="display:inline-flex;align-items:center;gap:5px;margin:0;font-size:12px;cursor:pointer;">
              <input type="checkbox" class="load-row-extra" data-load-id="${esc(item.id)}" ${isExtra ? 'checked' : ''}>
              <span>дополнительная</span>
            </label>
            <button type="button" class="btn load-merge-btn" data-load-id="${esc(item.id)}" style="font-size:12px;padding:3px 8px;width:fit-content;">
              Объединить
            </button>
          </div>
        </td>
        <td style="width:46px;text-align:right;">
          <button type="button" class="chip-del load-row-del" data-load-id="${esc(item.id)}" title="Удалить нагрузку">×</button>
        </td>
      </tr>
    `;

    const subRows = subs.map((ch, idx) => {
      const labelTxt = ch.subgroup_label || `половина ${idx + 1}`;
      const chPm = Number(ch.pair_mode || 0);
      const chOddWarn = (chPm === 2 && parentHrs % 2 !== 0)
        ? `<div style="color:#b45309;font-size:11px;">один урок останется непарным</div>`
        : '';

      return `
        <tr data-sub-id="${esc(ch.id)}" data-parent-id="${esc(item.id)}">
          <td style="padding-left:24px;">
            <span class="badge-subj">${esc(item.subject_name)}</span>${legacyBadgeHtml}
            <span class="class-meta">${esc(labelTxt)}</span>
            ${chOddWarn}
          </td>
          <td>${renderTeacherSelectHtml(ch, true)}</td>
          <td><span class="class-meta">${esc(parentHrs)} ч. (общ.)</span></td>
          <td>${renderPairModeSelectHtml(ch, true)}</td>
          <td></td>
          <td></td>
        </tr>
      `;
    }).join('');

    return parentHeaderRow + subRows;
  }).join('');

  const tableOrEmptyHtml = loads.length
    ? `
      <table class="data-table c-w100">
        <thead>
          <tr>
            <th class="c-left">Предмет / подгруппа</th>
            <th class="c-left">Учитель</th>
            <th class="c-left">Часов в неделю</th>
            <th class="c-left">Двойные уроки</th>
            <th class="c-left">Деление / доп</th>
            <th class="c-right"></th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `
    : `
      <div class="empty-box" style="margin-top:8px;">
        <p class="c-m0"><strong>Нагрузок нет. Примените план параллели.</strong></p>
        <button type="button" class="btn btn-primary c-pad-md" id="goToPlanFromEmptyClassBtn" data-grade="${esc(activeClass.grade)}">
          Перейти в учебный план (${esc(activeClass.grade)} параллель)
        </button>
      </div>
    `;

  return `
    <div id="loadsTabBody">
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
        ${chipsHtml}
      </div>

      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding:8px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
        <strong style="font-size:16px;">${esc(activeClass.label)}</strong>
        <span class="badge-subj">${esc(activeClass.shift)} смена</span>
        ${counterHtml}
        ${overflowHtml}
      </div>

      <div class="toolbar" style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;">
          <label class="c-flex-col">
            <span>Предмет</span>
            ${subjControlHtml}
          </label>
          <label class="c-flex-col">
            <span>Учитель</span>
            <select id="loadAddTeacherSelect" class="c-pad-sm">
              <option value="">Не назначен</option>
            </select>
          </label>
          <label class="c-flex-col">
            <span>Часов в неделю</span>
            <input id="loadAddHoursInput" type="number" min="0" max="99" placeholder="Часы" style="width:90px;font-size:14px;padding:6px 8px;">
          </label>
          <label class="c-flex-col">
            <span>Двойные уроки</span>
            <select id="loadAddPairModeSelect" class="c-pad-sm">
              <option value="0" selected>можно</option>
              <option value="1">нельзя</option>
              <option value="2">обязательно</option>
            </select>
          </label>
          <label style="display:inline-flex;align-items:center;gap:5px;margin:0;padding-bottom:6px;font-size:13px;cursor:pointer;">
            <input id="loadAddExtraCb" type="checkbox">
            <span>дополнительная</span>
          </label>
          <button type="button" class="btn btn-primary" id="loadAddBtn"${canAddSubject ? '' : ' disabled'} style="padding:7px 14px;font-size:14px;">+ Добавить</button>
          <button type="button" class="btn" id="createSubjectPairBtn" data-create-pair-btn="1" title="Два разных предмета класса ходят в ОДИН слот двумя подгруппами (эталон «Био/Геом»). Часы и уроки у каждого предмета свои — это не деление." style="padding:7px 14px;font-size:14px;">Пара предметов…</button>
        </div>

        <button
          type="button"
          class="btn"
          id="openDonorCopyBtn"
          style="padding:7px 14px;font-size:14px;"
          ${sameGradeOtherClasses.length ? '' : 'disabled title="Нет других классов в этой параллели"'}
        >
          Скопировать из др. класса
        </button>
      </div>

      ${__loadsErrorMsg ? `<div class="msg-err c-mb">${esc(__loadsErrorMsg)}</div>` : ''}
      ${__loadsStatusMsg ? `<div class="msg-ok c-mb">${esc(__loadsStatusMsg)}</div>` : ''}

      ${tableOrEmptyHtml}
    </div>
  `;
}

function bindClassLoadsTabEvents() {
  document.querySelectorAll('#loadsTabBody .class-chip[data-class-id]').forEach(btn => {
    btn.onclick = async () => {
      const cid = parseInt(btn.dataset.classId, 10);
      if (isNaN(cid)) return;
      __selectedLoadClassId = cid;
      __loadsStatusMsg = '';
      await loadClassLoadsTabData();
    };
  });

  const donorBtn = document.getElementById('openDonorCopyBtn');
  if (donorBtn) {
    donorBtn.onclick = () => openCopyFromDonorModal();
  }

  const goPlanBtn = document.getElementById('goToPlanFromEmptyClassBtn');
  if (goPlanBtn) {
    goPlanBtn.onclick = async () => {
      const g = parseInt(goPlanBtn.dataset.grade, 10);
      if (!isNaN(g)) __selectedPlanGrade = g;
      await openLoadsSection('plan');
    };
  }

  const goPlanCounterBtn = document.getElementById('goToPlanFromNoPlanCounterBtn');
  if (goPlanCounterBtn) {
    goPlanCounterBtn.onclick = async () => {
      const g = parseInt(goPlanCounterBtn.dataset.grade, 10);
      if (!isNaN(g)) __selectedPlanGrade = g;
      await openLoadsSection('plan');
    };
  }

  const goPlanAddBtn = document.getElementById('goToPlanFromNoPlanAddBtn');
  if (goPlanAddBtn) {
    goPlanAddBtn.onclick = async () => {
      const g = parseInt(goPlanAddBtn.dataset.grade, 10);
      if (!isNaN(g)) __selectedPlanGrade = g;
      await openLoadsSection('plan');
    };
  }

  const subjSel = document.getElementById('loadAddSubjectSelect');
  const hrsInp = document.getElementById('loadAddHoursInput');
  if (subjSel) {
    subjSel.onchange = () => {
      if (hrsInp) hrsInp.value = '';
      refillAddTeacherSelect();
    };
  }

  const addBtn = document.getElementById('loadAddBtn');
  const teachSel = document.getElementById('loadAddTeacherSelect');
  const pmSel = document.getElementById('loadAddPairModeSelect');
  const extCb = document.getElementById('loadAddExtraCb');
  if (addBtn && subjSel && teachSel && hrsInp) {
    addBtn.onclick = async () => {
      __loadsErrorMsg = '';
      __loadsStatusMsg = '';
      const sid = parseInt(subjSel.value, 10);
      if (isNaN(sid)) {
        __loadsErrorMsg = 'Выберите предмет из списка.';
        renderLoadsSectionView();
        return;
      }

      const tidRaw = teachSel.value;
      const isHr = tidRaw === 'homeroom';
      const tid = isHr ? null : (tidRaw ? parseInt(tidRaw, 10) : null);
      const hrsVal = hrsInp.value.trim() === '' ? null : parseInt(hrsInp.value, 10);
      const pmVal = pmSel ? parseInt(pmSel.value, 10) : 0;
      const extVal = extCb && extCb.checked ? 1 : 0;

      const api = await waitForApi();
      if (!api || typeof api.add_load !== 'function') {
        __loadsErrorMsg = 'Метод add_load недоступен в API.';
        renderLoadsSectionView();
        return;
      }

      const res = await api.add_load(__selectedLoadClassId, sid, tid, hrsVal, pmVal, extVal, '', isHr ? 1 : 0);
      if (res && res.ok === false) {
        __loadsErrorMsg = res.error || 'Не удалось добавить нагрузку.';
        renderLoadsSectionView();
        return;
      }

      __loadsStatusMsg = 'Нагрузка добавлена.';
      await loadClassLoadsTabData();
    };
  }

  // Обычная строка: автоделение при выборе второго учителя
  document.querySelectorAll('.load-row-teacher, .sub-row-teacher').forEach(sel => {
    sel.onchange = async () => {
      const id = parseInt(sel.dataset.loadId || sel.dataset.subId, 10);
      if (isNaN(id)) return;
      const prevTid = sel.dataset.prevTeacher ? parseInt(sel.dataset.prevTeacher, 10) : null;
      const isHr = sel.value === 'homeroom';
      const newTid = isHr ? null : (sel.value ? parseInt(sel.value, 10) : null);
      const api = await waitForApi();
      if (!api) return;

      if (!isHr && prevTid != null && newTid != null && prevTid !== newTid && typeof api.split_load === 'function') {
        const sp = await api.split_load(id, newTid);
        if (sp && sp.ok === false) {
          __loadsErrorMsg = sp.error || 'Не удалось разделить на подгруппы.';
          renderLoadsSectionView();
          return;
        }
        __loadsStatusMsg = 'Нагрузка автоматически разделена на две подгруппы.';
        await loadClassLoadsTabData();
        return;
      }

      if (typeof api.update_load === 'function') {
        const payload = isHr ? {teacher_is_homeroom: 1, teacher_id: null} : {teacher_id: newTid, teacher_is_homeroom: 0};
        const res = await api.update_load(id, payload);
        if (res && res.ok === false) {
          __loadsErrorMsg = res.error || 'Ошибка обновления учителя.';
          renderLoadsSectionView();
          return;
        }
      }
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-row-hours').forEach(inp => {
    inp.onchange = async () => {
      const id = parseInt(inp.dataset.loadId, 10);
      if (isNaN(id)) return;
      let hrs = parseInt(inp.value, 10);
      if (isNaN(hrs) || hrs < 0) hrs = 0;
      if (hrs > 99) hrs = 99;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      await api.update_load(id, {hours: hrs});
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-row-pair').forEach(sel => {
    sel.onchange = async () => {
      const id = parseInt(sel.dataset.loadId, 10);
      if (isNaN(id)) return;
      const pm = parseInt(sel.value, 10) || 0;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      // А9v3: «Двойные уроки» пишут и pair_mode (старый механизм А5), и double_mode
      // (флаг решателя А9: 0=можно/1=нельзя/2=любит). Без double_mode флаг до решателя не доходит.
      await api.update_load(id, {pair_mode: pm, double_mode: pm});
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-row-extra').forEach(cb => {
    cb.onchange = async () => {
      const id = parseInt(cb.dataset.loadId, 10);
      if (isNaN(id)) return;
      const ext = cb.checked ? 1 : 0;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      await api.update_load(id, {is_extra: ext});
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-row-note').forEach(inp => {
    inp.onchange = async () => {
      const id = parseInt(inp.dataset.loadId, 10);
      if (isNaN(id)) return;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      await api.update_load(id, {note: inp.value});
      await loadClassLoadsTabData();
    };
  });

  // Кнопки «Разделить на подгруппы» и «Объединить»
  document.querySelectorAll('.load-split-btn').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.loadId, 10);
      if (isNaN(id)) return;
      const api = await waitForApi();
      if (!api || typeof api.split_load !== 'function') {
        __loadsErrorMsg = 'Метод split_load недоступен в API.';
        renderLoadsSectionView();
        return;
      }

      const existingComps = Array.from(new Set(
        (__loadsCtx?.loads || [])
          .map(l => String(l.comp_key || '').trim())
          .filter(Boolean)
      ));

      let chosenComp = existingComps.length ? existingComps[0] : 'Общий';
      if (existingComps.length) {
        const listText = existingComps.map((c, idx) => `${idx + 1}. Совпадает с «${c}»`).join('\n');
        const choice = window.prompt(
          `Выберите состав подгрупп для этого класса:\n${listText}\n0. Новый состав...\n\nВведите номер или название:`,
          '1'
        );
        if (choice === null) return;
        const trimmed = choice.trim();
        const num = parseInt(trimmed, 10);
        if (!Number.isNaN(num) && num >= 1 && num <= existingComps.length) {
          chosenComp = existingComps[num - 1];
        } else if (num === 0 || trimmed === '') {
          const customName = window.prompt('Введите название нового состава подгрупп:', 'Новый состав');
          if (customName === null) return;
          chosenComp = customName.trim() || 'Общий';
        } else {
          chosenComp = trimmed;
        }
      }

      const res = await api.split_load(id, null, chosenComp);
      if (res && res.ok === false) {
        __loadsErrorMsg = res.error || 'Не удалось разделить нагрузку.';
        renderLoadsSectionView();
        return;
      }
      __loadsStatusMsg = `Нагрузка разделена (состав: «${res.comp_key || chosenComp}»).`;
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-merge-btn').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.loadId, 10);
      if (isNaN(id)) return;
      const api = await waitForApi();
      if (!api || typeof api.merge_load !== 'function') {
        __loadsErrorMsg = 'Метод merge_load недоступен в API.';
        renderLoadsSectionView();
        return;
      }
      const res = await api.merge_load(id);
      if (res && res.ok === false) {
        __loadsErrorMsg = res.error || 'Не удалось объединить подгруппы.';
        renderLoadsSectionView();
        return;
      }
      __loadsStatusMsg = 'Подгруппы объединены.';
      await loadClassLoadsTabData();
    };
  });

  // Строки-половинки (часы общие с родителем, задаются только учитель и режим пар)
  document.querySelectorAll('.sub-row-teacher').forEach(sel => {
    sel.onchange = async () => {
      const subId = parseInt(sel.dataset.subId, 10);
      if (isNaN(subId)) return;
      const isHr = sel.value === 'homeroom';
      const tid = isHr ? null : (sel.value ? parseInt(sel.value, 10) : null);
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      const payload = isHr ? {teacher_is_homeroom: 1, teacher_id: null} : {teacher_id: tid, teacher_is_homeroom: 0};
      await api.update_load(subId, payload);
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.sub-row-pair').forEach(sel => {
    sel.onchange = async () => {
      const subId = parseInt(sel.dataset.subId, 10);
      if (isNaN(subId)) return;
      const pm = parseInt(sel.value, 10) || 0;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      // А9v3: половинка деления — те же два флага, что у строки нагрузки.
      await api.update_load(subId, {pair_mode: pm, double_mode: pm});
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-parent-hours').forEach(inp => {
    inp.onchange = async () => {
      const id = parseInt(inp.dataset.loadId, 10);
      if (isNaN(id)) return;
      let hrs = parseInt(inp.value, 10);
      if (isNaN(hrs) || hrs < 0) hrs = 0;
      if (hrs > 99) hrs = 99;
      const api = await waitForApi();
      if (!api || typeof api.update_load !== 'function') return;
      await api.update_load(id, {hours: hrs});
      await loadClassLoadsTabData();
    };
  });

  document.querySelectorAll('.load-row-del').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.loadId, 10);
      if (isNaN(id)) return;
      const api = await waitForApi();
      if (!api || typeof api.delete_load !== 'function') return;
      await api.delete_load(id);
      __loadsStatusMsg = 'Нагрузка удалена.';
      await loadClassLoadsTabData();
    };
  });
// КЧ1: «класс.рук.» в выпадающем списке педагога при добавлении — синхронизируем после рендера.
  refillAddTeacherSelect();
}

async function openCopyFromDonorModal() {
  try {
    const classes = __loadsCtx?.classes || [];
    const activeClass = classes.find(c => Number(c.id) === Number(__selectedLoadClassId)) || classes[0];
    if (!activeClass) return;

    const sameGradeClasses = classes.filter(c => String(c.grade) === String(activeClass.grade));
    const candidateDonors = sameGradeClasses.filter(c => Number(c.id) !== Number(activeClass.id));
    if (!candidateDonors.length) {
      __loadsErrorMsg = 'В этой параллели нет других классов для копирования.';
      renderLoadsSectionView();
      return;
    }

    const defaultDonor = candidateDonors.find(c => (c.loads || []).length > 0) || candidateDonors[0];
    let selectedDonorId = Number(defaultDonor.id);
    let selectedTargetIds = new Set([Number(activeClass.id)]);

    const api = await waitForApi();
    if (!api || typeof api.preview_copy_from_donor !== 'function' || typeof api.copy_loads_from_donor !== 'function') {
      __loadsErrorMsg = 'Методы копирования из класса недоступны в API (перезапустите программу).';
      renderLoadsSectionView();
      return;
    }

    closePlanPreviewModal();

    async function refreshPreviewBody() {
      const prev = await api.preview_copy_from_donor(selectedDonorId, Array.from(selectedTargetIds));
      const bodyEl = document.getElementById('donorCopyPreviewBody');
      if (!bodyEl) return;

      if (!prev || prev.ok === false) {
        bodyEl.innerHTML = `<div class="msg-err">${esc(prev?.error || 'Не удалось построить предпросмотр')}</div>`;
        return;
      }

      const toCreate = prev.to_create || [];
      const toUpdate = prev.to_update || [];
      const unchanged = prev.unchanged || [];
      const protectedItems = prev.manual_protected || [];

      const createHtml = toCreate.length
        ? `<div style="font-size:13px;padding:5px 8px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;margin-top:4px;"><strong style="color:#166534;">Будет создано (${toCreate.length}):</strong> ${esc(toCreate.map(x => `${x.class_label} · ${x.subject_name} (${x.hours} ч.)`).join(', '))}</div>`
        : '';
      const updateHtml = toUpdate.length
        ? `<div style="font-size:13px;padding:5px 8px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;color:#92400e;margin-top:4px;"><strong>Изменится (${toUpdate.length}):</strong> ${esc(toUpdate.map(x => `${x.class_label} · ${x.subject_name} (${x.old_hours} → ${x.new_hours} ч.)`).join(', '))}</div>`
        : '';
      const protHtml = protectedItems.length
        ? `<div class="msg-muted" style="font-size:12px;margin-top:4px;">Ручные правки сохраняются (${protectedItems.length}): ${esc(protectedItems.map(x => `${x.class_label} · ${x.subject_name}`).join(', '))}</div>`
        : '';

      bodyEl.innerHTML = `
        <div style="font-size:13px;color:#374151;margin-bottom:6px;">
          В классе-доноре предметов: <strong>${esc(prev.donor_count || 0)}</strong> · Создано: <strong>${toCreate.length}</strong> · Изменится: <strong>${toUpdate.length}</strong> · Без изменений: <strong>${unchanged.length}</strong>
        </div>
        ${createHtml}${updateHtml}${protHtml}
      `;
    }

    function renderModalContent() {
      const donorOptionsHtml = candidateDonors.map(c => `
        <option value="${esc(c.id)}" ${Number(c.id) === selectedDonorId ? 'selected' : ''}>
          ${esc(c.label)} (строк: ${(c.loads || []).length})
        </option>
      `).join('');

      const targetChipsHtml = sameGradeClasses
        .filter(c => Number(c.id) !== selectedDonorId)
        .map(c => {
          const active = selectedTargetIds.has(Number(c.id));
          const st = active
            ? 'background:#dcfce7;color:#166534;border:1px solid #86efac;font-weight:600;'
            : 'background:#f3f4f6;color:#4b5563;border:1px solid #d1d5db;';
          return `
            <button
              type="button"
              class="donor-target-chip"
              data-class-id="${esc(c.id)}"
              style="padding:6px 12px;font-size:14px;border-radius:8px;cursor:pointer;${st}"
            >${active ? '✓ ' : ''}${esc(c.label)}</button>
          `;
        }).join('');

      return `
        <div id="planPreviewBackdrop" class="modal-backdrop">
          <div class="modal-card modal-wide" role="dialog" aria-modal="true" style="max-height:86vh;overflow:auto;">
            <div class="modal-top">
              <strong>Скопировать нагрузки из другого класса (${esc(activeClass.grade)} параллель)</strong>
              <button type="button" class="modal-close" id="closePlanPreviewBtn" title="Закрыть">✕</button>
            </div>

            <div class="form-row">
              <label style="display:flex;align-items:center;gap:10px;margin:0;">
                <strong>Откуда копировать:</strong>
                <select id="donorClassSelect" class="c-pad-sm">${donorOptionsHtml}</select>
              </label>
            </div>

            <div class="form-row">
              <strong>Куда скопировать (выберите чипами):</strong>
              <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">${targetChipsHtml}</div>
            </div>

            <div class="form-row" id="donorCopyPreviewBody">
              <div class="msg-muted">Загрузка предпросмотра...</div>
            </div>

            <div class="modal-actions">
              <button type="button" class="btn" id="cancelPlanPreviewBtn">Отмена</button>
              <button type="button" class="btn btn-primary" id="confirmDonorCopyBtn" style="font-size:14px;padding:7px 16px;">Заполнить</button>
            </div>
          </div>
        </div>
      `;
    }

    document.body.insertAdjacentHTML('beforeend', renderModalContent());

    function bindModalEvents() {
      const backdrop = document.getElementById('planPreviewBackdrop');
      if (!backdrop) return;
      backdrop.addEventListener('click', e => {
        if (e.target === backdrop) closePlanPreviewModal();
      });
      document.getElementById('closePlanPreviewBtn').onclick = closePlanPreviewModal;
      document.getElementById('cancelPlanPreviewBtn').onclick = closePlanPreviewModal;

      const dSel = document.getElementById('donorClassSelect');
      if (dSel) {
        dSel.onchange = async () => {
          selectedDonorId = parseInt(dSel.value, 10);
          selectedTargetIds.delete(selectedDonorId);
          if (!selectedTargetIds.size) selectedTargetIds.add(Number(activeClass.id));
          backdrop.outerHTML = renderModalContent();
          bindModalEvents();
          await refreshPreviewBody();
        };
      }

      document.querySelectorAll('.donor-target-chip').forEach(chip => {
        chip.onclick = async () => {
          const cid = Number(chip.dataset.classId);
          if (selectedTargetIds.has(cid)) selectedTargetIds.delete(cid);
          else selectedTargetIds.add(cid);
          backdrop.outerHTML = renderModalContent();
          bindModalEvents();
          await refreshPreviewBody();
        };
      });

      document.getElementById('confirmDonorCopyBtn').onclick = async () => {
        const res = await api.copy_loads_from_donor(selectedDonorId, Array.from(selectedTargetIds));
        closePlanPreviewModal();
        if (!res || res.ok === false) {
          __loadsErrorMsg = res?.error || 'Не удалось скопировать нагрузки.';
          renderLoadsSectionView();
          return;
        }
        __loadsStatusMsg = `Применено: создано ${res.created || 0}, изменено ${res.updated || 0}, без учителя ${res.unassigned || 0}`;
        await loadClassLoadsTabData();
      };
    }

    bindModalEvents();
    await refreshPreviewBody();
  } catch (err) {
    __loadsErrorMsg = 'Ошибка открытия окна копирования: ' + String(err);
    renderLoadsSectionView();
  }
}

function refillAddTeacherSelect() {
  const subjSel = document.getElementById('loadAddSubjectSelect');
  const teachSel = document.getElementById('loadAddTeacherSelect');
  const hrsInp = document.getElementById('loadAddHoursInput');
  if (!subjSel || !teachSel) return;

  const sid = parseInt(subjSel.value, 10);
  const teachersBySubj = __loadsCtx?.teachers_by_subject || {};
  const planHoursMap = __loadsCtx?.plan_hours_map || {};

  // КЧ1: «класс.рук.» — всегда первым пунктом (фамилия классрука класса в скобках, если назначен).
  const cls = (__loadsCtx?.classes || []).find(c => Number(c.id) === Number(__selectedLoadClassId));
  const hrName = cls && cls.homeroom_teacher_name ? cls.homeroom_teacher_name : '';
  const hrLabel = hrName ? `класс.рук. (${hrName})` : 'класс.рук.';
  let html = `<option value="homeroom">${esc(hrLabel)}</option>`;
  html += `<option value="">Не назначен</option>`;
  if (!isNaN(sid)) {
    const list = teachersBySubj[String(sid)] || [];
    for (const t of list) {
      html += `<option value="${esc(t.id)}">${esc(t.name)}</option>`;
    }
    if (!list.length) {
      html += `<option value="" disabled>нет педагогов с этим предметом, назначить всё равно</option>`;
    }
    if (hrsInp && planHoursMap[String(sid)] != null && hrsInp.value === '') {
      hrsInp.value = String(planHoursMap[String(sid)]);
    }
  }
  teachSel.innerHTML = html;
}

async function loadTeacherLoadsTabData() {
  __loadsErrorMsg = '';
  const api = await waitForApi();
  if (!api || typeof api.get_teacher_loads !== 'function') {
    __loadsErrorMsg = 'Метод get_teacher_loads недоступен в API.';
    renderLoadsSectionView();
    return;
  }

  __teacherLoadsCtx = await api.get_teacher_loads(__selectedTeacherLoadId);
  if (__teacherLoadsCtx && __teacherLoadsCtx.selected_teacher_id != null) {
    __selectedTeacherLoadId = Number(__teacherLoadsCtx.selected_teacher_id);
  }
  renderLoadsSectionView();
}

function renderTeacherLoadsTabBody() {
  const ctx = __teacherLoadsCtx;
  if (!ctx || !(ctx.teachers || []).length) {
    return `
      <div class="empty-box" id="loadsTabBody">
        <p class="c-m0"><strong>В справочнике пока нет педагогов.</strong></p>
        <p class="c-mb0">Добавьте педагогов в разделе «Справочники → Педагоги».</p>
      </div>
    `;
  }

  const teachers = ctx.teachers || [];
  const items = ctx.items || [];
  const totalHours = Number(ctx.total_hours || 0);

  const teacherOptionsHtml = teachers
    .map(t => `<option value="${esc(t.id)}" ${Number(t.id) === Number(__selectedTeacherLoadId) ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  const rowsHtml = items.length
    ? items.map(it => {
        const subBadge = it.parent_load_id != null
          ? ` <span class="badge-subj">${esc(it.subgroup_label || 'подгруппа')}</span>`
          : '';
        return `
          <tr class="teacher-load-jump-row" data-class-id="${esc(it.class_id)}" style="cursor:pointer;" title="Открыть в «Нагрузках классов»">
            <td><strong>${esc(it.class_label)}</strong></td>
            <td><strong>${esc(it.subject_name)}</strong>${subBadge}</td>
            <td class="c-w130"><strong>${esc(it.hours)} ч.</strong></td>
            <td style="width:150px;text-align:right;"><span class="class-meta">Открыть класс →</span></td>
          </tr>
        `;
      }).join('')
    : `
      <tr>
        <td colspan="4" class="msg-muted" style="text-align:center;padding:16px;">
          У выбранного педагога пока нет назначенных нагрузок.
        </td>
      </tr>
    `;

  return `
    <div id="loadsTabBody">
      <div class="toolbar" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
        <label style="display:inline-flex;align-items:center;gap:8px;margin:0;">
          <span>Педагог:</span>
          <select id="teacherLoadsSelect" style="font-size:14px;padding:6px 8px;min-width:220px;">${teacherOptionsHtml}</select>
        </label>
        <span class="badge-subj" style="font-size:14px;padding:5px 10px;">Всего часов: <strong>${esc(totalHours)}</strong></span>
        <button type="button" class="btn" id="openTeacherWeekBtn" ${Number(__selectedTeacherLoadId) ? '' : 'disabled'} style="font-size:13px;padding:5px 11px;">Неделя педагога</button>
      </div>

      ${__loadsErrorMsg ? `<div class="msg-err c-mb">${esc(__loadsErrorMsg)}</div>` : ''}

      <table class="data-table c-w100">
        <thead>
          <tr>
            <th class="c-left">Класс</th>
            <th class="c-left">Предмет / подгруппа</th>
            <th class="c-left">Часов в неделю</th>
            <th class="c-right">Переход</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function bindTeacherLoadsTabEvents() {
  const sel = document.getElementById('teacherLoadsSelect');
  if (sel) {
    sel.onchange = async () => {
      const tid = parseInt(sel.value, 10);
      if (isNaN(tid)) return;
      __selectedTeacherLoadId = tid;
      await loadTeacherLoadsTabData();
    };
  }

  const wkBtn = document.getElementById('openTeacherWeekBtn');
  if (wkBtn) {
    wkBtn.onclick = async () => {
      const s = document.getElementById('teacherLoadsSelect');
      const tid = s ? parseInt(s.value, 10) : NaN;
      if (isNaN(tid) || !tid) { __loadsErrorMsg = 'Выберите педагога из списка.'; renderLoadsSectionView(); return; }
      const t = (__teacherLoadsCtx && __teacherLoadsCtx.teachers || []).find(x => Number(x.id) === tid);
      if (typeof openTeacherWeekView === 'function') await openTeacherWeekView(tid, t ? t.name : '');
    };
  }

  document.querySelectorAll('.teacher-load-jump-row[data-class-id]').forEach(tr => {
    tr.onclick = async () => {
      const cid = parseInt(tr.dataset.classId, 10);
      if (isNaN(cid)) return;
      __selectedLoadClassId = cid;
      __loadsStatusMsg = '';
      await openLoadsSection('classes');
    };
  });
}

function renderLoadsSectionView() {
  const container = document.getElementById('content');
  if (!container) return;

  const current = __currentLoadsTab === 'offplan' ? 'plan' : (__currentLoadsTab || 'plan');
  const titles = {
    plan: 'Учебный план',
    classes: 'Нагрузки классов',
    teachers: 'Нагрузки педагога'
  };
  const subtitles = {
    plan: 'Сколько часов какого предмета должно быть у каждого класса параллели',
    classes: 'Кто и сколько часов ведёт у этого класса',
    teachers: 'Чья это нагрузка и сколько часов выходит у педагога'
  };

  let bodyHtml = '';
  if (current === 'plan') {
    bodyHtml = renderPlanTabBody();
  } else if (current === 'classes') {
    bodyHtml = renderClassLoadsTabBody();
  } else {
    bodyHtml = renderTeacherLoadsTabBody();
  }

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>Нагрузка — ${esc(titles[current] || 'Учебный план')}</h2>
        <p class="page-subtitle">${esc(subtitles[current] || '')}</p>
      </div>
    </div>
    ${renderLoadsSubtabs(current)}
    ${bodyHtml}
  `;

  bindLoadsSubtabs();
  if (current === 'plan') {
    bindPlanTabEvents();
  } else if (current === 'classes') {
    bindClassLoadsTabEvents();
  } else if (current === 'teachers') {
    bindTeacherLoadsTabEvents();
  }
}

async function openLoadsSection(tab = null) {
  if (window.__isWelcomeActive) return;
  if (tab) __currentLoadsTab = tab;
  // У4: уход с вкладки «Расписание» закрывает меню ячейки (поповер в body).
  if (typeof closeSchedCellMenu === 'function') closeSchedCellMenu();

  if (typeof setActiveSidebarItem === 'function') {
    setActiveSidebarItem('loads');
  }

  // У13: состояние «скрыть индикатор конфликтов» переживает перезапуск (app_state.json ui_prefs).
  const api = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (api && typeof api.get_ui_prefs === 'function') {
    try {
      if (typeof loadClassIndicatorsPref === 'function') await loadClassIndicatorsPref();
    } catch (_) {}
  }

  const a = typeof waitForApi === 'function' ? await waitForApi() : null;
  if (a && typeof a.set_last_section === 'function') {
    try {
      await a.set_last_section('loads');
    } catch (_) {}
  }

  const current = __currentLoadsTab === 'offplan' ? 'plan' : (__currentLoadsTab || 'plan');
  if (current === 'plan') {
    await loadPlanTabData();
  } else if (current === 'classes') {
    await loadClassLoadsTabData();
  } else {
    await loadTeacherLoadsTabData();
  }
  renderLoadsSectionView();
}

function closePlanPreviewModal() {
  const backdrop = document.getElementById('planPreviewBackdrop');
  if (backdrop) backdrop.remove();
}

async function openApplyPlanPreviewModal() {
  if (__selectedPlanGrade == null) return;
  const api = await waitForApi();
  if (!api || typeof api.get_apply_plan_dialog_data !== 'function') {
    __planErrorMsg = 'Метод get_apply_plan_dialog_data недоступен в API.';
    renderLoadsSectionView();
    return;
  }

  const dlg = await api.get_apply_plan_dialog_data(__selectedPlanGrade);
  if (!dlg || dlg.ok === false) {
    __planErrorMsg = dlg?.error || 'Не удалось открыть диалог применения плана.';
    renderLoadsSectionView();
    return;
  }

  closePlanPreviewModal();

  const classes = dlg.classes || [];
  const subjects = dlg.subjects || [];
  const prev = dlg.preview || {};

  // КЧ3: «класс.рук.» при применении плана к параллели (необязательно) — педагоги для выпадающего списка.
  let applyTeachers = [];
  try { applyTeachers = (await api.get_teachers()) || []; } catch (e) {}

  const classChipsHtml = classes.length
    ? classes.map(c => `
        <button
          type="button"
          class="apply-class-chip is-selected"
          data-class-id="${esc(c.id)}"
          style="padding:6px 12px;font-size:14px;border-radius:8px;cursor:pointer;background:#dcfce7;color:#166534;border:1px solid #86efac;font-weight:600;"
        >✓ ${esc(c.label)}</button>
      `).join('')
    : `<span class="msg-muted">Нет классов в этой параллели</span>`;

  function planTeacherOptionsHtml(teachers, defaultTid, mode) {
    const emptyLabel = mode === 'choose' ? '— выбрать педагога —' : 'Не назначен';
    let opts = `<option value="">${emptyLabel}</option>`;
    for (const t of teachers || []) {
      const sel = defaultTid != null && Number(t.id) === Number(defaultTid) ? 'selected' : '';
      opts += `<option value="${esc(t.id)}" ${sel}>${esc(t.label)}</option>`;
    }
    return opts;
  }

  const subjectTeacherRowsHtml = subjects.length
    ? subjects.map(s => {
        const tList = s.teachers || [];
        const isDividing = s.dividing === true || Number(s.has_groups) === 1;

        if (!isDividing) {
          const badgeHtml = s.mode === 'choose'
            ? `<span style="padding:2px 8px;border-radius:6px;background:#fef9c3;color:#854d0e;border:1px solid #fde047;font-size:12px;font-weight:600;">выбрать</span>`
            : '';
          const optsHtml = planTeacherOptionsHtml(tList, s.default_teacher_id, s.mode);

          return `
            <tr>
              <td style="padding:5px 8px;white-space:nowrap;"><strong>${esc(s.subject_name)}</strong> <span class="class-meta">(${esc(s.hours_per_week)} ч.)</span></td>
              <td style="padding:5px 8px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <select class="apply-subj-teacher-sel" data-subject-id="${esc(s.subject_id)}" style="font-size:14px;padding:5px 8px;min-width:220px;">
                    ${optsHtml}
                  </select>
                  ${badgeHtml}
                </div>
              </td>
            </tr>
          `;
        }

        const mode1 = s.mode_half1 || s.mode;
        const mode2 = s.mode_half2 || s.mode;
        const badge1Html = mode1 === 'choose'
          ? `<span style="padding:2px 8px;border-radius:6px;background:#fef9c3;color:#854d0e;border:1px solid #fde047;font-size:12px;font-weight:600;">выбрать</span>`
          : '';
        const badge2Html = mode2 === 'choose'
          ? `<span style="padding:2px 8px;border-radius:6px;background:#fef9c3;color:#854d0e;border:1px solid #fde047;font-size:12px;font-weight:600;">выбрать</span>`
          : '';
        const opts1Html = planTeacherOptionsHtml(tList, s.default_teacher_id_half1, mode1);
        const opts2Html = planTeacherOptionsHtml(tList, s.default_teacher_id_half2, mode2);

        return `
          <tr>
            <td style="padding:5px 8px;white-space:nowrap;"><strong>${esc(s.subject_name)}</strong> <span class="class-meta">(${esc(s.hours_per_week)} ч., делится)</span></td>
            <td style="padding:5px 8px;">
              <div style="display:flex;flex-direction:column;gap:6px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-size:12px;color:#475569;min-width:176px;">Педагог половины 1</span>
                  <select class="apply-subj-teacher-sel" data-subject-id="${esc(s.subject_id)}" data-half="1" style="font-size:14px;padding:5px 8px;min-width:220px;">
                    ${opts1Html}
                  </select>
                  ${badge1Html}
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-size:12px;color:#475569;min-width:176px;">Педагог половины 2</span>
                  <select class="apply-subj-teacher-sel" data-subject-id="${esc(s.subject_id)}" data-half="2" style="font-size:14px;padding:5px 8px;min-width:220px;">
                    ${opts2Html}
                  </select>
                  ${badge2Html}
                </div>
              </div>
            </td>
          </tr>
        `;
      }).join('')
    : `<tr><td colspan="2" class="msg-muted" style="padding:10px;">В плане параллели пока нет строк</td></tr>`;

  function groupItemsBySubject(items, labelBuilder) {
    const map = new Map();
    for (const it of items) {
      const title = labelBuilder(it);
      if (!map.has(title)) {
        map.set(title, { title, classes: [] });
      }
      map.get(title).classes.push(it.class_label);
    }
    return Array.from(map.values());
  }

  function buildPreviewHtml(selectedIdsSet) {
    const filterByClass = it => selectedIdsSet.has(Number(it.class_id));
    const toCreate = (prev.to_create || []).filter(filterByClass);
    const toUpdate = (prev.to_update || []).filter(filterByClass);
    const unchanged = (prev.unchanged || []).filter(filterByClass);
    const conflicts = (prev.manual_conflicts || []).filter(filterByClass);
    const manualOther = (prev.manual_other || []).filter(filterByClass);
    const toDelete = (prev.to_delete || []).filter(filterByClass);




    const summaryBar = `
      <div style="display:flex;flex-wrap:wrap;gap:10px;padding:7px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:13px;margin-bottom:10px;">
        <span style="color:#15803d;font-weight:600;">Будет создано: ${toCreate.length}</span>
        <span>·</span>
        <span style="color:#b45309;font-weight:600;">Изменится: ${toUpdate.length}</span>
        <span>·</span>
        <span class="msg-muted">Останется как есть: ${unchanged.length}</span>
        ${manualOther.length ? `<span>·</span><span>Вручную (не трогаем): ${manualOther.length}</span>` : ''}
      </div>
    `;

    const groupedCreate = groupItemsBySubject(toCreate, it => `${it.subject_name} (${it.hours} ч.)`);
    const createdBlock = groupedCreate.length
      ? `
        <div class="form-row">
          <strong style="color:#15803d;">Будет создано (${toCreate.length})</strong>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:4px;max-height:140px;overflow:auto;">
            ${groupedCreate.map(g => `
              <div style="font-size:13px;padding:4px 8px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;">
                <strong style="color:#166534;">+ ${esc(g.title)}</strong> → ${esc(g.classes.join(', '))}
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const groupedUpdate = groupItemsBySubject(toUpdate, it => `${it.subject_name}: ${it.old_hours} → ${it.new_hours} ч.`);
    const updatedBlock = groupedUpdate.length
      ? `
        <div class="form-row">
          <strong style="color:#b45309;">Изменится (${toUpdate.length})</strong>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:4px;max-height:110px;overflow:auto;">
            ${groupedUpdate.map(g => `
              <div style="font-size:13px;padding:4px 8px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;color:#92400e;">
                <strong>⟳ ${esc(g.title)}</strong> → ${esc(g.classes.join(', '))}
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const conflictsBlock = conflicts.length
      ? `
        <div class="form-row">
          <strong>Ручные правки с расхождением часов (${conflicts.length})</strong>
          <ul class="rel-list" style="margin-top:4px;">${conflicts.map(it => `
            <li class="rel-item" style="flex-wrap:wrap;gap:8px;padding:5px 8px;">
              <span><strong>${esc(it.class_label)} · ${esc(it.subject_name)}</strong> — вручную: ${esc(it.manual_hours)} ч, план: ${esc(it.plan_hours)} ч</span>
              <select class="plan-conflict-choice" data-load-id="${esc(it.load_id)}" style="font-size:13px;padding:4px 8px;">
                <option value="manual" selected>Оставить ручные (${esc(it.manual_hours)} ч)</option>
                <option value="plan">Взять из плана (${esc(it.plan_hours)} ч)</option>
              </select>
            </li>
          `).join('')}</ul>
        </div>
      `
      : '';

    const deleteBlock = toDelete.length
      ? `
        <div class="form-row">
          <strong style="color:#b91c1c;">Будет удалено — отметьте для подтверждения (${toDelete.length})</strong>
          <ul class="rel-list" style="margin-top:4px;">${toDelete.map(it => `
            <li class="rel-item" style="padding:5px 8px;">
              <label style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;">
                <input type="checkbox" class="plan-del-load-cb" value="${esc(it.load_id)}">
                <span style="color:#b91c1c;">Удалить ${esc(it.class_label)} · ${esc(it.subject_name)} (${esc(it.hours)} ч.)</span>
              </label>
            </li>
          `).join('')}</ul>
        </div>
      `
      : '';

    const manualNote = manualOther.length
      ? `<div class="msg-muted" style="font-size:12px;margin-top:4px;">Ручные нагрузки без расхождения (${manualOther.length}): ${esc(manualOther.map(it => `${it.class_label} · ${it.subject_name}`).join(', '))} — сохранятся без изменений.</div>`
      : '';

    return summaryBar + createdBlock + updatedBlock + conflictsBlock + deleteBlock + manualNote;
  }

  const selectedClassIds = new Set(classes.map(c => Number(c.id)));

  const html = `
    <div id="planPreviewBackdrop" class="modal-backdrop">
      <div class="modal-card modal-wide" role="dialog" aria-modal="true" style="max-height:88vh;overflow:auto;">
        <div class="modal-top">
          <strong>Применить план к ${esc(__selectedPlanGrade)} параллели</strong>
          <button type="button" class="modal-close" id="closePlanPreviewBtn" title="Закрыть">✕</button>
        </div>

        <div class="form-row">
          <strong>1. Классы параллели (снимите лишние при необходимости)</strong>
          <div id="applyPlanClassChips" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
            ${classChipsHtml}
          </div>
        </div>

        <div class="form-row">
          <strong>2. Педагоги по предмету на параллель</strong>
          <table class="data-table" style="width:100%;border-collapse:collapse;margin-top:6px;">
            <tbody>${subjectTeacherRowsHtml}</tbody>
          </table>
        </div>

        <div id="applyPlanPreviewSections">
          ${buildPreviewHtml(selectedClassIds)}
        </div>

        <div class="form-row">
          <label style="display:flex;align-items:center;gap:10px;margin:0;">
            <strong>3. Классный руководитель на параллель (необязательно)</strong>
            <select id="applyPlanHomeroomSel" class="c-pad-sm" style="font-size:13px;padding:5px 8px;">
              <option value="">не назначен</option>
              ${applyTeachers.map(t => `<option value="${esc(t.id)}">${esc(t.name || 'Педагог')}</option>`).join('')}
            </select>
          </label>
        </div>

        <div class="modal-actions">
          <button type="button" class="btn" id="cancelPlanPreviewBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="confirmApplyPlanBtn" style="font-size:14px;padding:7px 16px;">Применить</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);
  const backdrop = document.getElementById('planPreviewBackdrop');
  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) closePlanPreviewModal();
  });
  document.getElementById('closePlanPreviewBtn').onclick = closePlanPreviewModal;
  document.getElementById('cancelPlanPreviewBtn').onclick = closePlanPreviewModal;

  document.querySelectorAll('.apply-class-chip').forEach(chip => {
    chip.onclick = () => {
      const cid = Number(chip.dataset.classId);
      if (selectedClassIds.has(cid)) {
        selectedClassIds.delete(cid);
        chip.classList.remove('is-selected');
        chip.style.background = '#f3f4f6';
        chip.style.color = '#4b5563';
        chip.style.borderColor = '#d1d5db';
        chip.textContent = chip.textContent.replace(/^✓\s*/, '');
      } else {
        selectedClassIds.add(cid);
        chip.classList.add('is-selected');
        chip.style.background = '#dcfce7';
        chip.style.color = '#166534';
        chip.style.borderColor = '#86efac';
        if (!chip.textContent.startsWith('✓ ')) chip.textContent = '✓ ' + chip.textContent;
      }
      const sectionsEl = document.getElementById('applyPlanPreviewSections');
      if (sectionsEl) sectionsEl.innerHTML = buildPreviewHtml(selectedClassIds);
    };
  });

  document.getElementById('confirmApplyPlanBtn').onclick = async () => {
    const subjTeachers = {};
    const halfBySubj = {};
    document.querySelectorAll('.apply-subj-teacher-sel').forEach(sel => {
      const sid = String(sel.dataset.subjectId);
      const half = sel.dataset.half ? String(sel.dataset.half) : '1';
      if (!halfBySubj[sid]) halfBySubj[sid] = {};
      halfBySubj[sid][half] = sel.value ? parseInt(sel.value, 10) : null;
    });
    for (const sid of Object.keys(halfBySubj)) {
      const h = halfBySubj[sid] || {};
      if ('2' in h) {
        subjTeachers[sid] = [h['1'] ?? null, h['2'] ?? null];
      } else {
        subjTeachers[sid] = h['1'] ?? null;
      }
    }
    const conflictChoices = {};
    document.querySelectorAll('.plan-conflict-choice').forEach(sel => {
      conflictChoices[String(sel.dataset.loadId)] = sel.value;
    });
    const deleteIds = Array.from(document.querySelectorAll('.plan-del-load-cb:checked'))
      .map(cb => parseInt(cb.value, 10))
      .filter(n => !isNaN(n));

    const homeroomSel = document.getElementById('applyPlanHomeroomSel');
    const homeroomTid = homeroomSel && homeroomSel.value ? parseInt(homeroomSel.value, 10) : null;

    const res = await api.apply_plan_to_grade(__selectedPlanGrade, {
      class_ids: Array.from(selectedClassIds),
      subject_teachers: subjTeachers,
      conflict_choices: conflictChoices,
      delete_load_ids: deleteIds,
      homeroom_teacher_id: homeroomTid,
    });
    closePlanPreviewModal();

    if (!res || res.ok === false) {
      __planErrorMsg = res?.error || 'Не удалось применить план.';
      renderLoadsSectionView();
      return;
    }

    const extraDel = res.deleted ? `, удалено ${res.deleted}` : '';
    __planStatusMsg = `Применено: создано ${res.created || 0}, изменено ${res.updated || 0}, без учителя ${res.unassigned || 0}${extraDel}`;
    await loadPlanTabData();
  };
}
/* Д1.2 «пара предметов»: создание/развязка пары (экран Нагрузки). */
function subjectPairEligibleLoads() {
  const cid = Number(__selectedLoadClassId);
  const loads = (__loadsCtx?.loads || []);
  if (!cid) return [];
  // только ОБЫЧНЫЕ нагрузки класса (не половины деления) с часами и не уже в паре
  return loads.filter(l => Number(l.class_id) === cid && l.parent_load_id == null && l.pair_id == null && Number(l.is_extra || 0) === 0 && Number(l.hours || 0) > 0)
    .map(l => ({ id: Number(l.id), name: l.subject_name || l.short_name || 'Предмет' }));
}

function openSubjectPairModal(triggerEl) {
  const cid = Number(__selectedLoadClassId);
  if (!cid) { __loadsStatusMsg = 'Сначала выберите класс.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
  const old = document.getElementById('subjectPairModal');
  if (old) old.remove();
  const pop = document.createElement('div');
  pop.id = 'subjectPairModal';
  pop.className = 'ov-place-popover';
  pop.style.position = 'fixed';
  pop.style.zIndex = '9999';
  pop.style.maxWidth = '360px';
  pop.style.width = '320px';
  pop.style.background = '#fff';
  pop.style.border = '1px solid #cbd5e1';
  pop.style.borderRadius = '8px';
  pop.style.boxShadow = '0 8px 24px rgba(15,23,42,.18)';
  pop.style.padding = '6px 10px';
  pop.style.visibility = 'hidden';
  const eligible = subjectPairEligibleLoads();
  if (eligible.length < 2) {
    __loadsErrorMsg = 'Для пары нужно минимум две обычные нагрузки этого класса с остатком часов.';
    if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView();
    pop.remove();
    return;
  }
  const opts = eligible.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
  pop.innerHTML = `
    <div class="ov-pm-head" style="display:flex;justify-content:space-between;align-items:center;margin:2px 0 6px;">
      <span style="font-size:13px;"><strong>Создать пару предметов</strong> — класс ${esc(String(cid))}</span>
      <button type="button" class="ov-pm-close" id="subjectPairModalClose" title="Закрыть" style="font-size:13px;line-height:1;background:none;border:none;cursor:pointer;color:#64748b;">✕</button>
    </div>
    <div class="ov-pm-list" style="display:flex;flex-direction:column;gap:8px;padding:4px 0;">
      <label style="font-size:12px;color:#475569;display:flex;flex-direction:column;gap:3px;">Первая нагрузка <select id="subjectPairFirst" style="font-size:12px;padding:3px 6px;"></select></label>
      <label style="font-size:12px;color:#475569;display:flex;flex-direction:column;gap:3px;">Вторая нагрузка <select id="subjectPairSecond" style="font-size:12px;padding:3px 6px;"></select></label>
      <div style="font-size:11px;color:#64748b;">Два разных предмета одного класса ходят в ОДИН слот двумя подгруппами (эталон «Био/Геом»). Часы и уроки у каждой нагрузки свои — это не деление.</div>
      <button type="button" class="btn btn-primary" id="subjectPairCreateBtn" style="font-size:12px;padding:5px 10px;">Создать пару</button>
    </div>
  `;
  Array.from(pop.querySelectorAll('#subjectPairFirst,#subjectPairSecond')).forEach(sel => { sel.innerHTML = opts; });
  document.body.appendChild(pop);
  // позиционировать вплотную к кнопке «Пара предметов…», по возможности справа
  const anchor = (triggerEl && triggerEl.closest) ? triggerEl.closest('[data-create-pair-btn]') : triggerEl;
  const pw = pop.offsetWidth || 320;
  const ph = pop.offsetHeight || 240;
  let left = 12, top = 12;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    left = r.right + 4;
    top = r.top;
    if (left + pw > (window.innerWidth || 1200) - 8) left = Math.max(8, r.left - pw - 4);
    if (top + ph > (window.innerHeight || 800) - 8) top = Math.max(8, (window.innerHeight || 800) - ph - 8);
  }
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  pop.style.visibility = 'visible';
  const aSel = document.getElementById('subjectPairFirst'), bSel = document.getElementById('subjectPairSecond');
  const forbidSame = () => {
    if (!aSel || !bSel) return;
    const av = aSel.value;
    [...bSel.options].forEach(o => { o.disabled = String(o.value) === String(av); });
    if (bSel.value === av) { const ok = [...bSel.options].find(o => !o.disabled); if (ok) bSel.value = ok.value; }
  };
  if (aSel) aSel.onchange = forbidSame;
  if (bSel) bSel.onchange = forbidSame;
  forbidSame();
  const closeBtn = document.getElementById('subjectPairModalClose');
  if (closeBtn) closeBtn.onclick = () => { pop.remove(); };
  const createBtn = document.getElementById('subjectPairCreateBtn');
  if (createBtn) createBtn.onclick = async () => {
    const a = parseInt(aSel.value, 10); const b = parseInt(bSel.value, 10);
    if (isNaN(a) || isNaN(b) || a === b) { __loadsErrorMsg = 'Выберите две разные нагрузки.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
    const api = await waitForApi();
    if (!api || typeof api.create_subject_pair !== 'function') { __loadsErrorMsg = 'Метод create_subject_pair недоступен — обновите приложение.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
    const res = await api.create_subject_pair(cid, a, b);
    if (!res || res.ok === false) { __loadsErrorMsg = res?.error || 'Не удалось создать пару.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
    __loadsStatusMsg = 'Пара предметов создана.';
    pop.remove();
    if (typeof loadClassLoadsTabData === 'function') await loadClassLoadsTabData();
    if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView();
  };
}

document.addEventListener('click', async (ev) => {
  const t = ev.target;
  if (!t || !t.closest) return;
  if (t.closest('[data-create-pair-btn]')) { const tb = t.closest && t.closest('[data-create-pair-btn]'); ev.preventDefault(); openSubjectPairModal(tb || t); return; }
  const ub = t.closest('[data-unbind-pair]');
  if (ub) {
    ev.preventDefault();
    const pid = parseInt(ub.dataset.unbindPair, 10);
    if (isNaN(pid)) return;
    const api = await waitForApi();
    if (!api || typeof api.unbind_subject_pair !== 'function') { __loadsErrorMsg = 'Метод unbind_subject_pair недоступен — обновите приложение.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
    const res = await api.unbind_subject_pair(pid);
    if (!res || res.ok === false) { __loadsErrorMsg = res?.error || 'Не удалось развязать пару.'; if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView(); return; }
    __loadsStatusMsg = 'Пара развязана (уроки остались).';
    if (typeof loadClassLoadsTabData === 'function') await loadClassLoadsTabData();
    if (typeof renderLoadsSectionView === 'function') renderLoadsSectionView();
  }
});
