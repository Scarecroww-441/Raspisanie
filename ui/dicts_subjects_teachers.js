window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('dicts_subjects_teachers.js'); console.log('[LOAD] dicts_subjects_teachers.js executed');
function renderSubjects(subjects) {
  __currentSubjects = subjects || [];
  __cachedSubjects = __currentSubjects;
  const container = document.getElementById('content');
  if (!container) return;

  let html = `
    <div class="page-header">
      <div>
        <h2>Справочники — Предметы</h2>
        <p class="page-subtitle">Всего предметов: ${__currentSubjects.length}</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary" id="openSubjectModal">+ Добавить предмет</button>
      </div>
    </div>
    ${renderDictsSubtabs('subjects')}
  `;

  if (__currentSubjects.length === 0) {
    html += `
      <div class="empty-box">
        <p class="c-m0"><strong>Предметы пока не заведены.</strong></p>
        <p class="c-mb0">Добавьте предметы по одному или вставьте списком.</p>
      </div>
    `;
  } else {
    html += `<div class="rooms-grid">`;
    for (const s of __currentSubjects) {
      const shortPart = s.short_name ? ` <span class="class-meta">(${esc(s.short_name)})</span>` : '';
      const planTags = (s.plan || []).map(p => {
        const grp = p.has_groups === 'yes' ? ', подгр.' : '';
        return `<span class="badge-subj">${esc(p.grade)} кл. · ${esc(p.hours_per_week)} ч.${grp}</span>`;
      });

      html += `
        <div class="room-card">
          <div class="room-top">
            <span class="room-title" style="display:flex;align-items:center;gap:7px;">
              <span>${esc(s.name)}${shortPart}</span>
            </span>
            <div class="room-actions">
              <button type="button" class="chip-edit edit-subj" data-id="${esc(s.id)}" title="Редактировать предмет">✎</button>
              <button type="button" class="chip-del del-subj" data-id="${esc(s.id)}" title="Удалить предмет">×</button>
            </div>
          </div>
          ${
            planTags.length
              ? `<div class="teacher-badges">${planTags.join('')}</div>`
              : `<div class="room-meta" style="color:#6b7280;">Параллели в учебном плане не отмечены</div>`
          }
        </div>
      `;
    }
    html += `</div>`;
  }

  container.innerHTML = html;
  bindDictsSubtabs();

  document.getElementById('openSubjectModal').onclick = () => openSubjectPopup({ mode: 'single' });

  document.querySelectorAll('.edit-subj').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.id, 10);
      const subj = __currentSubjects.find(item => Number(item.id) === id);
      if (subj) openSubjectPopup({ mode: 'edit', subj });
    };
  });

  document.querySelectorAll('.del-subj').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.id, 10);
      if (isNaN(id)) return;
      if (confirm('Удалить предмет? Он также исчезнет из учебного плана и привязок педагогов.')) {
        const api = await waitForApi();
        if (!api || typeof api.delete_subject !== 'function') return;
        await api.delete_subject(id);
        await loadSubjects();
      }
    };
  });
}

function openSubjectPopup({ mode = 'single', subj = null } = {}) {
  closeClassPopup();
  const isEdit = mode === 'edit' && subj;
  const planRows = isEdit && Array.isArray(subj.plan) ? subj.plan : [];

  const planReadonlyHtml = isEdit
    ? `
      <div class="form-row">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
          <label style="margin:0;">Параллели, часы и деление (учебный план)</label>
          <span class="msg-muted">редактируется в разделе Нагрузка</span>
        </div>
        ${
          planRows.length
            ? `<div class="check-box-grid">${
                planRows
                  .map(p => {
                    const grp = p.has_groups === 'yes' ? ' · делится' : '';
                    return `<span class="badge-subj" style="cursor:pointer;" data-go-loads-plan="1">${esc(p.grade)} кл. — ${esc(p.hours_per_week)} ч.${esc(grp)}</span>`;
                  })
                  .join('')
              }</div>`
            : `<div class="msg-muted">Строк плана пока нет. <button type="button" class="btn-mini" id="openLoadsPlanBtn">Перейти в Нагрузку</button></div>`
        }
      </div>
    `
    : `<div class="form-row"><span class="msg-muted">Параллели и часы задаются в разделе «Нагрузка» (вкладка «Учебный план»).</span></div>`;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card modal-wide" role="dialog" aria-modal="true">
        <div class="modal-top">
          ${
            isEdit
              ? `<strong>Редактирование: ${esc(subj.name)}</strong>`
              : `
                <div class="modal-tabs">
                  <button type="button" class="tab-btn" id="tabSubjSingle">Один предмет</button>
                  <button type="button" class="tab-btn" id="tabSubjBulk">Списком</button>
                </div>
              `
          }
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <div id="subjSinglePanel" class="c-none">
          <div class="form-grid">
            <label>Название предмета *
              <input id="subjName" type="text" placeholder="Например: Математика" value="${isEdit ? esc(subj.name) : ''}">
            </label>
            <label>Короткое имя (для сетки)
              <input id="subjShort" type="text" maxlength="12" placeholder="Например: Матем." value="${isEdit ? esc(subj.short_name || '') : ''}">
            </label>
          </div>

          ${planReadonlyHtml}

          <div id="subjError" class="msg-err c-none"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cancelSubjBtn">Отмена</button>
            <button type="button" class="btn btn-primary" id="submitSubjBtn">ОК</button>
          </div>
        </div>

        <div id="subjBulkPanel" class="c-none">
          <div class="form-row">
            <label>Список предметов по строкам (можно через «|» указать короткое имя) *
              <textarea id="subjBulkText" rows="7" placeholder="Русский язык | Рус. яз.&#10;Литература | Лит-ра&#10;Математика | Матем.&#10;Физика&#10;Информатика | Инф."></textarea>
            </label>
          </div>
          <div id="subjBulkError" class="msg-err c-none"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cancelSubjBulkBtn">Отмена</button>
            <button type="button" class="btn btn-primary" id="submitSubjBulkBtn">ОК</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  const backdrop = document.getElementById('classPopupBackdrop');
  const singlePanel = document.getElementById('subjSinglePanel');
  const bulkPanel = document.getElementById('subjBulkPanel');

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelSubjBtn').onclick = closeClassPopup;

  backdrop.querySelectorAll('[data-go-loads-plan], #openLoadsPlanBtn').forEach(el => {
    el.onclick = async () => {
      closeClassPopup();
      if (typeof openLoadsSection === 'function') {
        await openLoadsSection('plan');
      }
    };
  });

  if (isEdit) {
    singlePanel.style.display = 'block';
    document.getElementById('submitSubjBtn').onclick = () => submitSubjectForm(subj.id);
    document.getElementById('subjName')?.focus();
    return;
  }

  const tabSingle = document.getElementById('tabSubjSingle');
  const tabBulk = document.getElementById('tabSubjBulk');

  function setMode(targetMode) {
    const isSingle = targetMode === 'single';
    singlePanel.style.display = isSingle ? 'block' : 'none';
    bulkPanel.style.display = isSingle ? 'none' : 'block';
    tabSingle.classList.toggle('active', isSingle);
    tabBulk.classList.toggle('active', !isSingle);
    if (isSingle) document.getElementById('subjName')?.focus();
    else document.getElementById('subjBulkText')?.focus();
  }

  tabSingle.onclick = () => setMode('single');
  tabBulk.onclick = () => setMode('bulk');
  document.getElementById('cancelSubjBulkBtn').onclick = closeClassPopup;
  document.getElementById('submitSubjBtn').onclick = () => submitSubjectForm(null);
  document.getElementById('submitSubjBulkBtn').onclick = submitSubjectBulk;

  setMode(mode);
}

async function submitSubjectForm(subjectId = null) {
  const errEl = document.getElementById('subjError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const name = (document.getElementById('subjName').value || '').trim();
  const shortName = (document.getElementById('subjShort').value || '').trim();

  if (!name) {
    errEl.textContent = 'Укажите название предмета.';
    errEl.style.display = 'block';
    return;
  }

  try {
    const api = await waitForApi();
    if (subjectId != null) {
      if (!api || typeof api.update_subject !== 'function') throw new Error('Метод update_subject недоступен');
      await api.update_subject(subjectId, name, shortName, null, []);
    } else {
      if (!api || typeof api.add_subject !== 'function') throw new Error('Метод add_subject недоступен');
      await api.add_subject(name, shortName, null, []);
    }
    closeClassPopup();
    await loadSubjects();
  } catch (e) {
    const msg = String(e);
    if (msg.includes('предмет с таким названием уже есть')) {
      errEl.textContent = 'Предмет с таким названием уже есть.';
    } else {
      errEl.textContent = 'Ошибка сохранения предмета: ' + msg;
    }
    errEl.style.display = 'block';
  }
}

async function submitSubjectBulk() {
  const errEl = document.getElementById('subjBulkError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const rawText = document.getElementById('subjBulkText').value || '';
  if (!rawText.trim()) {
    errEl.textContent = 'Введите хотя бы один предмет.';
    errEl.style.display = 'block';
    return;
  }

  try {
    const api = await waitForApi();
    if (!api || typeof api.create_subjects_bulk !== 'function') {
      throw new Error('Метод create_subjects_bulk недоступен');
    }
    const res = await api.create_subjects_bulk(rawText);
    closeClassPopup();
    await loadSubjects();
    const skippedSubj = (res && res.skipped_names) || [];
    if (skippedSubj.length) {
      alert('Уже есть, пропущены: ' + skippedSubj.join(', '));
    }
  } catch (e) {
    errEl.textContent = 'Ошибка массового добавления: ' + String(e);
    errEl.style.display = 'block';
  }
}

function summarizeTeacherOff(offSlots, gridMeta) {
  if (!offSlots || !offSlots.length) return '';
  const lpd = gridMeta.lessons_per_day || 8;
  const byDay = new Map();
  for (const s of offSlots) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(Number(s.lesson_no));
  }
  const parts = [];
  for (const [day, lessons] of byDay.entries()) {
    const uniq = Array.from(new Set(lessons)).sort((a, b) => a - b);
    if (uniq.length >= lpd) parts.push(`${day} (весь день)`);
    else parts.push(`${day}: ${uniq.join(',')} ур.`);
  }
  return parts.join('; ');
}

function renderTeacherOffBlock(title, rows, days, offSet, shiftNum) {
  let html = `<div style="margin-top:8px;">`;
  html += `<div class="msg-muted" style="margin-bottom:4px;"><strong>${esc(title)}</strong></div>`;
  html += `<table class="off-table"><thead><tr><th>Урок</th>`;
  for (const d of days) {
    html += `<th><button type="button" class="off-day-btn" data-shift="${shiftNum}" data-toggle-day="${esc(d)}" title="Переключить весь день (${esc(title)})">${esc(d)}</button></th>`;
  }
  html += `</tr></thead><tbody>`;

  for (const row of rows) {
    const mirrorAttr = row.mirrorShift
      ? ` data-mirror-shift="${row.mirrorShift}" data-mirror-slot="${row.mirrorSlot}"`
      : '';
    html += `<tr><td><strong>${esc(row.label)}</strong></td>`;
    for (const d of days) {
      const key = `${d}|${row.slot}`;
      const isOff = offSet.has(key);
      html += `<td class="off-cell ${isOff ? 'is-off' : ''}" data-shift="${shiftNum}" data-day="${esc(d)}" data-lesson="${row.slot}"${mirrorAttr}>${isOff ? '✕' : '✓'}</td>`;
    }
    html += `</tr>`;
  }

  html += `</tbody></table></div>`;
  return html;
}

function renderTeachers(teachers) {
  __currentTeachers = teachers || [];
  const container = document.getElementById('content');
  if (!container) return;

  let html = `
    <div class="page-header">
      <div>
        <h2>Справочники — Педагоги</h2>
        <p class="page-subtitle">Всего педагогов: ${__currentTeachers.length}</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary" id="openTeacherModal">+ Добавить педагога</button>
      </div>
    </div>
    ${renderDictsSubtabs('teachers')}
  `;

  if (__currentTeachers.length === 0) {
    html += `
      <div class="empty-box">
        <p class="c-m0"><strong>Педагоги пока не добавлены.</strong></p>
        <p class="c-mb0">Добавьте педагога по одному (с предметами, закреплёнными кабинетами и недоступностью по урокам) или вставьте списком.</p>
      </div>
    `;
  } else {
    html += `<div class="teachers-list">`;
    for (const t of __currentTeachers) {
      const badges = [];
      for (const s of t.subjects || []) badges.push(`<span class="badge-subj">${esc(s.short_name || s.name)}</span>`);
      for (const r of t.rooms || []) badges.push(`<span class="badge-room">Каб. ${esc(r.name)}</span>`);
      for (const cl of t.homeroom_classes || []) badges.push(`<span class="badge-room">Классрук: ${esc(cl)}</span>`);
      const offSummary = summarizeTeacherOff(t.off_slots, __gridMeta);
      if (offSummary) badges.push(`<span class="badge-off">Не может: ${esc(offSummary)}</span>`);

      html += `
        <div class="teacher-card">
          <div class="teacher-top">
            <div>
              <button type="button" class="teacher-name-link" data-tid="${esc(t.id)}" style="cursor:pointer;background:none;border:none;padding:0;font:inherit;color:inherit;text-align:left;" title="Открыть неделю педагога">${esc(t.name)}</button>
              ${t.note ? ` <span class="teacher-note">— ${esc(t.note)}</span>` : ''}
            </div>
            <div class="room-actions">
              <button type="button" class="chip-edit edit-teacher" data-id="${esc(t.id)}" title="Редактировать педагога">✎</button>
              <button type="button" class="chip-del del-teacher" data-id="${esc(t.id)}" title="Удалить педагога">×</button>
            </div>
          </div>
          ${badges.length ? `<div class="teacher-badges">${badges.join('')}</div>` : ''}
        </div>
      `;
    }
    html += `</div>`;
  }

  container.innerHTML = html;
  bindDictsSubtabs();

  document.getElementById('openTeacherModal').onclick = () => openTeacherPopup({ mode: 'single' });

  document.querySelectorAll('.edit-teacher').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.id, 10);
      const teacher = __currentTeachers.find(item => Number(item.id) === id);
      if (teacher) openTeacherPopup({ mode: 'edit', teacher });
    };
  });

  document.querySelectorAll('.del-teacher').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.id, 10);
      if (isNaN(id)) return;
      if (confirm('Удалить педагога и его связи (предметы, кабинеты, окна)?')) {
        const api = await waitForApi();
        if (!api || typeof api.delete_teacher !== 'function') return;
        await api.delete_teacher(id);
        await loadTeachers();
      }
    };
  });

  document.querySelectorAll('.teacher-name-link[data-tid]').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.tid, 10);
      if (isNaN(id)) return;
      const t = __currentTeachers.find(x => Number(x.id) === id);
      if (t && typeof openTeacherWeekView === 'function') await openTeacherWeekView(id, t.name);
    };
  });
}

async function openTeacherPopup({ mode = 'single', teacher = null } = {}) {
  closeClassPopup();
  if (typeof loadStrHintPrefs === 'function') { try { await loadStrHintPrefs(); } catch (e) {} }
  const isEdit = mode === 'edit' && teacher;
  const offTableCaptionHtml = (typeof window.strHintBoxHtml === 'function')
    ? window.strHintBoxHtml('teacher_off', '<span class="str-hint-t">Постоянная занятость педагога — действует каждую неделю. Разовое (болезнь, курсы, ремонт) — в Оперативке.</span>')
    : '';

  const selectedSubjIds = new Set((isEdit ? teacher.subject_ids : []) || []);
  const selectedRoomIds = new Set((isEdit ? teacher.room_ids : []) || []);
  const offSet = new Set(
    ((isEdit ? teacher.off_slots : []) || []).map(s => `${s.day}|${Number(s.lesson_no)}`)
  );

  const days = __gridMeta.school_days || ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'];

  const subjectsSource = __cachedSubjects.length ? __cachedSubjects : __currentSubjects;
  const classesForHomeroom = (typeof __currentClasses !== 'undefined' && __currentClasses.length) ? __currentClasses : [];
  const hrCheckedIds = new Set((isEdit ? (teacher.homeroom_class_ids || []) : []).map(Number));
  const homeroomClassesHtml = classesForHomeroom.length
    ? classesForHomeroom.map(c => `
        <label class="pill-check">
          <input type="checkbox" class="t-hr-class-cb" value="${esc(c.id)}" ${c && c.id != null && hrCheckedIds.has(Number(c.id)) ? 'checked' : ''}>
          <span>${esc(c.label || `${c.parallel || ''}${c.letter || ''}`)}</span>
        </label>
      `).join('')
    : `<span class="msg-muted">Классы пока не заведены — добавьте их в «Справочники → Классы».</span>`;
  const subjectsHtml = subjectsSource.length
    ? subjectsSource.map(s => `
        <label class="pill-check">
          <input type="checkbox" class="t-subj-cb" value="${esc(s.id)}" ${selectedSubjIds.has(Number(s.id)) ? 'checked' : ''}>
          <span>${esc(s.name)}</span>
        </label>
      `).join('')
    : `<span class="msg-muted">Справочник предметов пока пуст — сначала заведите предметы во вкладке «Предметы».</span>`;

  const roomsHtml = __currentRooms.length
    ? __currentRooms.map(r => `
        <label class="pill-check">
          <input type="checkbox" class="t-room-cb" value="${esc(r.id)}" ${selectedRoomIds.has(Number(r.id)) ? 'checked' : ''}>
          <span>${esc(r.name)}</span>
        </label>
      `).join('')
    : `<span class="msg-muted">Кабинеты пока не заведены.</span>`;

  const { shift1Rows, shift2Rows, hasShift2 } = getShiftSlotMappings(__gridMeta);
  const shift1OffHtml = renderTeacherOffBlock('1 смена', shift1Rows, days, offSet, 1);
  const shift2OffHtml = hasShift2 ? renderTeacherOffBlock('2 смена', shift2Rows, days, offSet, 2) : '';
  const offTableHtml = hasShift2
    ? `<div class="two-col-grid two-col-off"><div class="t-sec">${shift1OffHtml}</div><div class="t-sec">${shift2OffHtml}</div></div>`
    : shift1OffHtml;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card modal-wide modal-xwide" role="dialog" aria-modal="true">
        <div class="modal-top">
          ${
            isEdit
              ? `<strong>Редактирование: ${esc(teacher.name)}</strong>`
              : `
                <div class="modal-tabs">
                  <button type="button" class="tab-btn" id="tabTeacherSingle">Один педагог</button>
                  <button type="button" class="tab-btn" id="tabTeacherBulk">Списком</button>
                </div>
              `
          }
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <div id="teacherSinglePanel" class="c-none">
          <div class="form-grid">
            <label>ФИО педагога *
              <input id="teacherName" type="text" placeholder="Иванова Мария Ивановна" value="${isEdit ? esc(teacher.name) : ''}">
            </label>
            <label>Примечание
              <input id="teacherNote" type="text" placeholder="Например: совместитель, 1 смена" value="${isEdit ? esc(teacher.note || '') : ''}">
            </label>
          </div>

          <div class="form-row modal-content-wrapper">
            <div class="two-col-grid">
              <div class="t-sec">
                <label>Предметы (кто что ведёт)</label>
                <div class="check-box-grid">${subjectsHtml}</div>
              </div>
              <div class="t-sec">
                <label>Закреплённые кабинеты</label>
                <div class="check-box-grid">${roomsHtml}</div>
              </div>
            </div>
          </div>

          <div class="form-row">
            <label>Классный руководитель классов (закрепление по классам, как кабинеты/предметы)</label>
            <div class="check-box-grid" id="teacherHomeroomClasses">${homeroomClassesHtml}</div>
          </div>

          <div class="form-row">
            <label>Недоступность (клик по ячейке или дню недели: ✕ = не может)</label>
            ${offTableCaptionHtml}
            ${offTableHtml}
          </div>

          <div id="teacherError" class="msg-err c-none"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cancelTeacherBtn">Отмена</button>
            <button type="button" class="btn btn-primary" id="submitTeacherBtn">ОК</button>
          </div>
        </div>

        <div id="teacherBulkPanel" class="c-none">
          <div class="form-row">
            <label>Список педагогов (по одному ФИО на строку) *
              <textarea id="teacherBulkText" rows="7" placeholder="Иванова Мария Ивановна&#10;Петров Сергей Александрович&#10;Сидорова Ольга Николаевна"></textarea>
            </label>
          </div>
          <div id="teacherBulkError" class="msg-err c-none"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cancelTeacherBulkBtn">Отмена</button>
            <button type="button" class="btn btn-primary" id="submitTeacherBulkBtn">ОК</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  if (typeof bindStrHintClosers === 'function') bindStrHintClosers();

  const backdrop = document.getElementById('classPopupBackdrop');
  const singlePanel = document.getElementById('teacherSinglePanel');
  const bulkPanel = document.getElementById('teacherBulkPanel');

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelTeacherBtn').onclick = closeClassPopup;

  function setOffCellVisual(cell, isOff) {
    cell.classList.toggle('is-off', isOff);
    cell.textContent = isOff ? '✕' : '✓';
  }

  // Источник правды — набор физических слотов offSet («день|физический слот»).
  // data-lesson ячейки = физический слот, поэтому строки «7|1»/«8|2» обеих смен несут
  // один и тот же физический слот и зеркалятся сами через refreshOffCells (без «урок N»/«урок M»).
  const offMax1 = parseInt(__gridMeta?.max_lessons_1 ?? __gridMeta?.lessons_per_day, 10) || 8;

  function offCellKey(cell) { return `${cell.dataset.day}|${cell.dataset.lesson}`; }

  function refreshOffCells() {
    document.querySelectorAll('.off-cell').forEach(cell => setOffCellVisual(cell, offSet.has(offCellKey(cell))));
  }

  // Клик по ячейке: ровно ОДИН физический слот. Снятие отметки 2-й смены не трогает
  // слоты, принадлежащие 1-й смене (стык «7|1»/«8|2» — это слоты 1-й смены).
  function toggleOffCell(cell, forceState = null) {
    const nextOff = forceState !== null ? forceState : !cell.classList.contains('is-off');
    const key = offCellKey(cell);
    if (nextOff) {
      offSet.add(key);
    } else {
      const slot = parseInt(cell.dataset.lesson, 10);
      const shiftNum = parseInt(cell.dataset.shift, 10);
      // Снятие работает всегда, кроме одного случая: клик по перекрытой строке 2-й смены
      // «7|1»/«8|2» — это физический слот 1-й смены, снятие из 2-й смены не трогает 1-ю (no-op).
      const sharedShift1Slot = shiftNum === 2 && slot >= 1 && slot <= offMax1;
      if (!sharedShift1Slot) offSet.delete(key);
    }
    refreshOffCells();
  }

  document.querySelectorAll('.off-cell').forEach(cell => {
    cell.onclick = () => toggleOffCell(cell);
  });

  document.querySelectorAll('.off-day-btn').forEach(btn => {
    btn.onclick = () => {
      const day = btn.dataset.toggleDay;
      const shiftNum = parseInt(btn.dataset.shift, 10);
      const dayCells = Array.from(
        document.querySelectorAll(`.off-cell[data-shift="${CSS.escape(shiftNum)}"][data-day="${CSS.escape(day)}"]`)
      );
      const keys = dayCells.map(c => offCellKey(c));
      const allOff = keys.every(k => offSet.has(k));
      if (allOff) {
        // Снять смену/день: только слоты этой смены. Стык «7|1»/«8|2» принадлежит 1-й смене — не трогаем.
        keys.forEach(k => {
          const slot = parseInt(k.split('|')[1], 10);
          // Снять смену/день: снять слоты этой смены. У 2-й смены перекрытые «7|1»/«8|2» — слоты
          // 1-й смены — не трогаем (иначе снятие 2-й смены стирало бы отметки 1-й).
          const sharedShift1Slot = shiftNum === 2 && slot >= 1 && slot <= offMax1;
          if (!sharedShift1Slot) offSet.delete(k);
        });
      } else {
        keys.forEach(k => offSet.add(k));
      }
      refreshOffCells();
    };
  });

  if (isEdit) {
    singlePanel.style.display = 'block';
    document.getElementById('submitTeacherBtn').onclick = () => submitTeacherForm(teacher.id);
    document.getElementById('teacherName')?.focus();
    return;
  }

  const tabSingle = document.getElementById('tabTeacherSingle');
  const tabBulk = document.getElementById('tabTeacherBulk');

  function setMode(targetMode) {
    const isSingle = targetMode === 'single';
    singlePanel.style.display = isSingle ? 'block' : 'none';
    bulkPanel.style.display = isSingle ? 'none' : 'block';
    tabSingle.classList.toggle('active', isSingle);
    tabBulk.classList.toggle('active', !isSingle);
    if (isSingle) document.getElementById('teacherName')?.focus();
    else document.getElementById('teacherBulkText')?.focus();
  }

  tabSingle.onclick = () => setMode('single');
  tabBulk.onclick = () => setMode('bulk');
  document.getElementById('cancelTeacherBulkBtn').onclick = closeClassPopup;
  document.getElementById('submitTeacherBtn').onclick = () => submitTeacherForm(null);
  document.getElementById('submitTeacherBulkBtn').onclick = submitTeacherBulk;

  setMode(mode);
}

async function submitTeacherHomeroom(teacherId) {
  const cbs = document.querySelectorAll('#teacherHomeroomClasses .t-hr-class-cb:checked');
  const ids = Array.from(cbs).map(el => parseInt(el.value, 10)).filter(n => !isNaN(n));
  const api = await waitForApi();
  if (api && typeof api.set_homeroom_classes === 'function' && teacherId != null) {
    await api.set_homeroom_classes(teacherId, ids);
  }
}

async function submitTeacherForm(teacherId = null) {
  const errEl = document.getElementById('teacherError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const name = (document.getElementById('teacherName').value || '').trim();
  const note = (document.getElementById('teacherNote').value || '').trim();

  if (!name) {
    errEl.textContent = 'Укажите ФИО педагога.';
    errEl.style.display = 'block';
    return;
  }

  const subjectIds = Array.from(document.querySelectorAll('.t-subj-cb:checked')).map(el => parseInt(el.value, 10));
  const roomIds = Array.from(document.querySelectorAll('.t-room-cb:checked')).map(el => parseInt(el.value, 10));
  const offSlots = Array.from(document.querySelectorAll('.off-cell.is-off')).map(cell => ({
    day: cell.dataset.day,
    lesson_no: parseInt(cell.dataset.lesson, 10)
  }));

  const dupTeacherMsg = 'педагог с таким ФИО уже есть';

  try {
    const api = await waitForApi();
    if (teacherId != null) {
      if (!api || typeof api.update_teacher !== 'function') throw new Error('Метод update_teacher недоступен');
      await api.update_teacher(teacherId, name, note, subjectIds, roomIds, offSlots);
      await submitTeacherHomeroom(teacherId);
      closeClassPopup();
      await loadTeachers();
    } else {
      if (!api || typeof api.add_teacher !== 'function') throw new Error('Метод add_teacher недоступен');
      try {
        const createdId = await api.add_teacher(name, note, subjectIds, roomIds, offSlots);
        if (createdId != null) await submitTeacherHomeroom(createdId);
        closeClassPopup();
        await loadTeachers();
      } catch (e) {
        const msg = String(e);
        if (msg.includes(dupTeacherMsg)) {
          if (confirm('Педагог с таким ФИО уже есть. Всё равно создать?')) {
            try {
              const api2 = await waitForApi();
              const createdId = await api2.add_teacher(name, note, subjectIds, roomIds, offSlots, true);
              if (createdId != null) await submitTeacherHomeroom(createdId);
              closeClassPopup();
              await loadTeachers();
            } catch (e2) {
              errEl.textContent = 'Ошибка сохранения педагога: ' + String(e2);
              errEl.style.display = 'block';
            }
          } else {
            errEl.textContent = 'Педагог с таким ФИО уже есть.';
            errEl.style.display = 'block';
          }
        } else {
          throw e;
        }
      }
    }
  } catch (e) {
    const msg = String(e);
    if (msg.includes(dupTeacherMsg)) {
      errEl.textContent = 'Педагог с таким ФИО уже есть.';
    } else {
      errEl.textContent = 'Ошибка сохранения педагога: ' + msg;
    }
    errEl.style.display = 'block';
  }
}

async function submitTeacherBulk() {
  const errEl = document.getElementById('teacherBulkError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const rawText = document.getElementById('teacherBulkText').value || '';
  if (!rawText.trim()) {
    errEl.textContent = 'Введите хотя бы одного педагога.';
    errEl.style.display = 'block';
    return;
  }

  try {
    const api = await waitForApi();
    if (!api || typeof api.create_teachers_bulk !== 'function') {
      throw new Error('Метод create_teachers_bulk недоступен');
    }
    const res = await api.create_teachers_bulk(rawText);
    closeClassPopup();
    await loadTeachers();
    const skippedT = (res && res.skipped_names) || [];
    if (skippedT.length) {
      alert('Уже есть, пропущены: ' + skippedT.join(', '));
    }
  } catch (e) {
    errEl.textContent = 'Ошибка массового добавления: ' + String(e);
    errEl.style.display = 'block';
  }
}

async function loadSubjects() {
  const api = await waitForApi();
  if (!api || typeof api.get_subjects !== 'function') {
    renderSubjects([]);
    return;
  }
  const subjects = await api.get_subjects();
  renderSubjects(subjects);
}

async function loadTeachers() {
  const api = await waitForApi();
  if (!api || typeof api.get_teachers !== 'function') {
    renderTeachers([]);
    return;
  }

  // КЧ3: чтобы в карточке педагога был список классов для «класс.рук.», держим классы под рукой.
  if (typeof api.get_classes === 'function') {
    try { __currentClasses = (await api.get_classes()) || []; } catch (e) {}
  }

  if (typeof api.get_schedule_grid_meta === 'function') {
    try {
      const meta = await api.get_schedule_grid_meta();
      if (meta && Array.isArray(meta.school_days) && meta.school_days.length) __gridMeta = meta;
    } catch (e) {}
  }

  if (typeof api.get_subjects === 'function') {
    try {
      __cachedSubjects = (await api.get_subjects()) || [];
    } catch (e) {}
  } else if (typeof api.get_subjects_brief === 'function') {
    try {
      __cachedSubjects = (await api.get_subjects_brief()) || [];
    } catch (e) {}
  }

  if (typeof api.get_rooms === 'function') {
    try {
      __currentRooms = (await api.get_rooms()) || [];
    } catch (e) {}
  }

  const teachers = await api.get_teachers();
  renderTeachers(teachers);
}
console.log('[LOAD] dicts_subjects_teachers.js done');