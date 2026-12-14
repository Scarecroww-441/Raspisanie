window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('dicts_classes_rooms.js'); console.log('[LOAD] dicts_classes_rooms.js executed');
function formatClassSize(size) {
  const m = {
    small: 'малый',
    standard: 'стандартный',
    big: 'большой'
  };
  return m[String(size || 'standard').toLowerCase()] || 'стандартный';
}

function getRoomNameByIdOrLabel(roomVal) {
  if (roomVal == null || String(roomVal).trim() === '') return '';
  const raw = String(roomVal).trim();
  const found = (__currentRooms || []).find(r => String(r.id) === raw || String(r.name) === raw);
  return found ? found.name : raw;
}

function groupClassesByGrade(classes) {
  const groups = new Map();
  for (const c of classes || []) {
    const g = Number(c.parallel);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  return Array.from(groups.entries()).sort((a, b) => a[0] - b[0]);
}

function renderClasses(classes) {
  __currentClasses = classes || [];
  const container = document.getElementById('content');
  if (!container) return;

  const total = __currentClasses.length;
  let html = `
    <div class="page-header">
      <div>
        <h2>Справочники — Классы</h2>
        <p class="page-subtitle">Всего классов: ${total}</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary" id="openClassModal">+ Добавить класс</button>
      </div>
    </div>
    ${renderDictsSubtabs('classes')}
  `;

  if (total === 0) {
    html += `
      <div class="empty-box">
        <p class="c-m0"><strong>В школе пока нет классов.</strong></p>
        <p class="c-mb0">Нажмите «+ Добавить класс» и создайте классы по одному или потоком (например, параллели <code>5-9</code>, буквы <code>А-Ж</code>).</p>
      </div>
    `;
  } else {
    const grouped = groupClassesByGrade(__currentClasses);
    for (const [grade, list] of grouped) {
      html += `<div class="grade-group">`;
      html += `<div class="grade-header-row">`;
      html += `<span class="grade-title" style="padding-top:0;">${esc(grade)} параллель</span>`;
      html += `<button type="button" class="btn-mini edit-grade" data-grade="${esc(grade)}" title="Массовое изменение параметров параллели">Массово</button>`;
      html += `</div>`;
      html += `<div class="grade-chips">`;

      list.forEach(c => {
        const label = `${esc(c.parallel)}${esc(c.letter)}`;
        const shiftNum = Number(c.shift) === 2 ? 2 : 1;
        const metaParts = [`${shiftNum} см.`];
        if (c.size && c.size !== 'standard') metaParts.push(esc(formatClassSize(c.size)));
        if (c.homeroom_room_id) {
          metaParts.push(`каб. ${esc(getRoomNameByIdOrLabel(c.homeroom_room_id))}`);
        }
        const meta = `<span class="class-meta">(${metaParts.join(', ')})</span>`;

        html += `<span class="class-chip">`;
        html += `<span>${label}</span>${meta}`;
        html += `<button type="button" class="chip-edit edit-one" data-id="${esc(c.id)}" title="Редактировать ${label}">✎</button>`;
        html += `<button type="button" class="chip-del del" data-id="${esc(c.id)}" title="Удалить ${label}">×</button>`;
        html += `</span>`;
      });

      html += `</div></div>`;
    }
  }

  container.innerHTML = html;
  bindDictsSubtabs();

  document.getElementById('openClassModal').onclick = () => openClassPopup({ mode: 'single' });

  document.querySelectorAll('.edit-one').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.id, 10);
      const cls = __currentClasses.find(item => Number(item.id) === id);
      if (cls) openClassPopup({ mode: 'edit', cls });
    };
  });

  document.querySelectorAll('.edit-grade').forEach(btn => {
    btn.onclick = () => {
      const grade = parseInt(btn.dataset.grade, 10);
      if (!isNaN(grade)) openGradeEditPopup(grade);
    };
  });

  document.querySelectorAll('.del').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.id, 10);
      if (isNaN(id)) return;
      if (confirm('Удалить класс?')) {
        const api = await waitForApi();
        if (!api) return;
        await api.delete_class(id);
        await loadClasses();
      }
    };
  });
}

async function openClassPopup({ mode = 'single', cls = null } = {}) {
  closeClassPopup();
  const isEdit = mode === 'edit' && cls;
  const hasShift2 = hasSecondShiftEnabled(__gridMeta);
  const currentShift = hasShift2 && isEdit && Number(cls.shift) === 2 ? 2 : 1;
  const currentSize = isEdit ? (cls.size || 'standard') : 'standard';
  const currentRoomVal = isEdit && cls.homeroom_room_id != null ? String(cls.homeroom_room_id).trim() : '';

  const roomOptionsHtml = (__currentRooms || []).map(r => {
    const selected = currentRoomVal === String(r.id) || currentRoomVal === String(r.name);
    return `<option value="${esc(r.id)}" ${selected ? 'selected' : ''}>${esc(r.name)}</option>`;
  }).join('');

  const homeroomControlHtml = (__currentRooms && __currentRooms.length > 0)
    ? `
      <label>Домашний кабинет (необязательно)
        <select id="singleRoom">
          <option value="">Не задан</option>
          ${roomOptionsHtml}
        </select>
      </label>
    `
    : `
      <label>Домашний кабинет (необязательно)</label>
      <div class="empty-select-hint">
        <span>Сначала создайте кабинет во вкладке «Кабинеты».</span>
        <button type="button" class="btn-mini" id="goToRoomsFromClass">К кабинетам</button>
      </div>
    `;

  // КЧ1: поле «Классный руководитель» (выбор из педагогов) — единственное место истины по классрукам.
  async function ensureTeachersForHomeroom() {
    if ((__currentTeachers && __currentTeachers.length) || typeof window === 'undefined') return;
    const api = await waitForApi();
    if (api && typeof api.get_teachers === 'function') {
      try { __currentTeachers = (await api.get_teachers()) || []; } catch (e) {}
    }
  }
  const _hrTeachersReady = await ensureTeachersForHomeroom();
  const homeroomOptionsHtml = (__currentTeachers || [])
    .map(t => `<option value="${esc(t.id)}" ${isEdit && cls && String(cls.homeroom_teacher_id) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');
  const homeroomTeacherControlHtml = `
    <label>Классный руководитель (необязательно)
      <select id="singleHomeroomTeacher">
        <option value="">Не назначен</option>
        ${homeroomOptionsHtml}
      </select>
    </label>
  `;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          ${
            isEdit
              ? `<strong>Редактирование класса ${esc(cls.parallel)}${esc(cls.letter)}</strong>`
              : `
                <div class="modal-tabs">
                  <button type="button" class="tab-btn" id="tabSingleMode">Один класс</button>
                  <button type="button" class="tab-btn" id="tabFlowMode">Потоком</button>
                </div>
              `
          }
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <div id="singleClassPanel" class="c-none">
          <div class="form-grid">
            <label>Параллель *
              <input id="singleGrade" type="number" min="1" placeholder="Например: 5" value="${isEdit ? esc(cls.parallel) : ''}">
            </label>
            <label>Буква *
              <input id="singleLetter" type="text" maxlength="2" placeholder="Например: А" value="${isEdit ? esc(cls.letter) : ''}">
            </label>
            ${hasShift2 ? `
              <label>Смена *
                <select id="singleShift">
                  <option value="1" ${currentShift === 1 ? 'selected' : ''}>1 смена</option>
                  <option value="2" ${currentShift === 2 ? 'selected' : ''}>2 смена</option>
                </select>
              </label>
            ` : `<input id="singleShift" type="hidden" value="1">`}
            <label>Размер класса
              <select id="singleSize">
                <option value="small" ${currentSize === 'small' ? 'selected' : ''}>малый</option>
                <option value="standard" ${currentSize === 'standard' ? 'selected' : ''}>стандартный</option>
                <option value="big" ${currentSize === 'big' ? 'selected' : ''}>большой</option>
              </select>
            </label>
            <label>Максимум уроков в день (1 смена, необязательно)
              <input id="singleMaxLessons1" type="number" min="1" max="12" placeholder="Из настроек смены" value="${isEdit && cls.max_lessons_1 != null ? esc(String(cls.max_lessons_1)) : ''}">
            </label>
            <label>Максимум уроков в день (2 смена, необязательно)
              <input id="singleMaxLessons2" type="number" min="1" max="12" placeholder="Из настроек смены" value="${isEdit && cls.max_lessons_2 != null ? esc(String(cls.max_lessons_2)) : ''}">
            </label>
          </div>
          <div class="form-row">${homeroomControlHtml}</div>
          <div class="form-row">${homeroomTeacherControlHtml}</div>
          <div id="singleError" class="msg-err c-none"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cancelSingleBtn">Отмена</button>
            <button type="button" class="btn btn-primary" id="submitSingleClass">ОК</button>
          </div>
        </div>

        <div id="flowClassPanel" class="c-none">
          <div class="form-grid">
            <label>Параллели *
              <input id="flowGrades" type="text" placeholder="5-9 или 10,11">
            </label>
            <label>Буквы *
              <input id="flowLetters" type="text" placeholder="А-Ж или Б,В">
            </label>
            ${hasShift2 ? `
              <label>Смена *
                <select id="flowShift">
                  <option value="1" selected>1 смена</option>
                  <option value="2">2 смена</option>
                </select>
              </label>
            ` : `<input id="flowShift" type="hidden" value="1">`}
            <label>Размер класса
              <select id="flowSize">
                <option value="small">малый</option>
                <option value="standard" selected>стандартный</option>
                <option value="big">большой</option>
              </select>
            </label>
          </div>
          <div class="form-row">
            <label>Игнорировать буквы
              <input id="flowIgnore" type="text" placeholder="Например: Ё или Е">
            </label>
          </div>
          <div class="modal-actions" style="justify-content:flex-start;margin-top:6px;">
            <button type="button" class="btn" id="flowParse">Распознать</button>
          </div>
          <div id="flowPreview" style="margin-top:10px;"></div>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  const backdrop = document.getElementById('classPopupBackdrop');
  const singlePanel = document.getElementById('singleClassPanel');
  const flowPanel = document.getElementById('flowClassPanel');

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelSingleBtn').onclick = closeClassPopup;

  // КЧ1: смена классного руководителя сохраняется сразу (класс → нагрузки «класс.рук.» переезжают автоматически).
  const hrSel = document.getElementById('singleHomeroomTeacher');
  if (hrSel && cls && cls.id != null) {
    hrSel.onchange = async () => {
      const api = await waitForApi();
      if (!api || typeof api.set_class_homeroom_teacher !== 'function') return;
      const val = hrSel.value === '' ? null : hrSel.value;
      await api.set_class_homeroom_teacher(cls.id, val);
      await loadClasses();
    };
  }

  const goRoomsBtn = document.getElementById('goToRoomsFromClass');
  if (goRoomsBtn) {
    goRoomsBtn.onclick = async () => {
      closeClassPopup();
      await openDictsTab('rooms');
    };
  }

  if (isEdit) {
    singlePanel.style.display = 'block';
    document.getElementById('submitSingleClass').onclick = () => submitSingleClass(cls.id);
    document.getElementById('singleGrade')?.focus();
    return;
  }

  const tabSingle = document.getElementById('tabSingleMode');
  const tabFlow = document.getElementById('tabFlowMode');

  function setMode(targetMode) {
    const isSingle = targetMode === 'single';
    singlePanel.style.display = isSingle ? 'block' : 'none';
    flowPanel.style.display = isSingle ? 'none' : 'block';
    tabSingle.classList.toggle('active', isSingle);
    tabFlow.classList.toggle('active', !isSingle);
    if (isSingle) document.getElementById('singleGrade')?.focus();
    else document.getElementById('flowGrades')?.focus();
  }

  tabSingle.onclick = () => setMode('single');
  tabFlow.onclick = () => setMode('flow');
  document.getElementById('flowParse').onclick = parseFlowInput;
  document.getElementById('submitSingleClass').onclick = () => submitSingleClass(null);

  setMode(mode);
}

function openGradeEditPopup(grade) {
  closeClassPopup();
  const countInGrade = __currentClasses.filter(c => Number(c.parallel) === Number(grade)).length;
  const hasShift2 = hasSecondShiftEnabled(__gridMeta);

  const shiftRowHtml = hasShift2
    ? `
        <div class="form-row">
          <label>Смена *
            <select id="bulkShift">
              <option value="1" selected>1 смена</option>
              <option value="2">2 смена</option>
            </select>
          </label>
          <label class="check-inline">
            <input type="checkbox" id="bulkUpdateShift" checked>
            Применить смену ко всей параллели
          </label>
        </div>
      `
    : `<input id="bulkShift" type="hidden" value="1"><input id="bulkUpdateShift" type="checkbox" class="c-none">`;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong>Массово: ${esc(grade)} параллель (${countInGrade} кл.)</strong>
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        ${shiftRowHtml}

        <div class="form-row">
          <label>Размер класса
            <select id="bulkSize">
              <option value="small">малый</option>
              <option value="standard" selected>стандартный</option>
              <option value="big">большой</option>
            </select>
          </label>
          <label class="check-inline">
            <input type="checkbox" id="bulkUpdateSize">
            Применить размер ко всей параллели
          </label>
        </div>

        <div class="form-row">
          <label>Домашний кабинет
            <input id="bulkRoom" type="text" placeholder="ID кабинета или пусто">
          </label>
          <label class="check-inline">
            <input type="checkbox" id="bulkUpdateRoom">
            Применить кабинет ко всей параллели
          </label>
        </div>

        <div class="form-row">
          <label>Максимум уроков в день (1 смена)
            <input id="bulkMaxLessons1" type="number" min="1" max="12" placeholder="Из настроек смены">
          </label>
          <label class="check-inline">
            <input type="checkbox" id="bulkUpdateMaxLessons1">
            Применить лимит 1-й смены ко всей параллели
          </label>
        </div>

        <div class="form-row">
          <label>Максимум уроков в день (2 смена)
            <input id="bulkMaxLessons2" type="number" min="1" max="12" placeholder="Из настроек смены">
          </label>
          <label class="check-inline">
            <input type="checkbox" id="bulkUpdateMaxLessons2">
            Применить лимит 2-й смены ко всей параллели
          </label>
        </div>

        <div id="bulkError" class="msg-err c-none"></div>
        <div class="modal-actions">
          <button type="button" class="btn" id="cancelBulkBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="submitBulkGrade">ОК</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  const backdrop = document.getElementById('classPopupBackdrop');
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelBulkBtn').onclick = closeClassPopup;
  document.getElementById('submitBulkGrade').onclick = () => submitGradeEdit(grade);
}

async function submitGradeEdit(grade) {
  const errEl = document.getElementById('bulkError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const updateShift = document.getElementById('bulkUpdateShift')?.checked || false;
  const updateSize = document.getElementById('bulkUpdateSize')?.checked || false;
  const updateRoom = document.getElementById('bulkUpdateRoom')?.checked || false;
  const updateMaxLessons1 = document.getElementById('bulkUpdateMaxLessons1')?.checked || false;
  const updateMaxLessons2 = document.getElementById('bulkUpdateMaxLessons2')?.checked || false;

  const shiftVal = parseInt(document.getElementById('bulkShift')?.value, 10) || 1;
  const sizeVal = document.getElementById('bulkSize')?.value || 'standard';
  const roomRaw = (document.getElementById('bulkRoom')?.value || '').trim();
  const roomVal = roomRaw === '' ? null : roomRaw;
  const ml1Raw = (document.getElementById('bulkMaxLessons1')?.value || '').trim();
  const ml2Raw = (document.getElementById('bulkMaxLessons2')?.value || '').trim();
  const ml1Val = ml1Raw === '' ? null : ml1Raw;
  const ml2Val = ml2Raw === '' ? null : ml2Raw;

  if (!updateShift && !updateSize && !updateRoom && !updateMaxLessons1 && !updateMaxLessons2) {
    errEl.textContent = 'Отметьте хотя бы один параметр для применения.';
    errEl.style.display = 'block';
    return;
  }
  if ((updateMaxLessons1 && (ml1Val == null || isNaN(parseInt(ml1Val, 10)) || parseInt(ml1Val, 10) < 1 || parseInt(ml1Val, 10) > 12))
      || (updateMaxLessons2 && (ml2Val == null || isNaN(parseInt(ml2Val, 10)) || parseInt(ml2Val, 10) < 1 || parseInt(ml2Val, 10) > 12))) {
    errEl.textContent = 'Лимит уроков в день: от 1 до 12 (или оставьте пустым — из настроек смены).';
    errEl.style.display = 'block';
    return;
  }

  try {
    const api = await waitForApi();
    if (!api || typeof api.update_grade_classes !== 'function') {
      throw new Error('Метод update_grade_classes недоступен');
    }
    await api.update_grade_classes(grade, shiftVal, updateShift, sizeVal, updateSize, roomVal, updateRoom, null, false, ml1Val, updateMaxLessons1, ml2Val, updateMaxLessons2);
    closeClassPopup();
    await loadClasses();
  } catch (e) {
    errEl.textContent = 'Ошибка обновления параллели: ' + String(e);
    errEl.style.display = 'block';
  }
}

async function submitSingleClass(classId = null) {
  const errEl = document.getElementById('singleError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const gradeVal = parseInt(document.getElementById('singleGrade').value, 10);
  const letterVal = (document.getElementById('singleLetter').value || '').trim();
  const shiftVal = parseInt(document.getElementById('singleShift').value, 10) || 1;
  const sizeVal = document.getElementById('singleSize').value || 'standard';
  const roomSelect = document.getElementById('singleRoom');
  const roomRaw = roomSelect ? String(roomSelect.value || '').trim() : '';
  const roomVal = roomRaw === '' ? null : roomRaw;
  const maxLessonsRaw = (document.getElementById('singleMaxLessons1').value || '').trim();
  const maxLessons2Raw = (document.getElementById('singleMaxLessons2').value || '').trim();
  const maxLessonsVal = maxLessonsRaw === '' ? null : maxLessonsRaw;
  const maxLessons2Val = maxLessons2Raw === '' ? null : maxLessons2Raw;
  const hrSelEl = document.getElementById('singleHomeroomTeacher');
  const hrRaw = hrSelEl && hrSelEl.value !== '' ? hrSelEl.value : null;

  if (isNaN(gradeVal) || gradeVal < 1) {
    errEl.textContent = 'Введите параллель (целое число от 1).';
    errEl.style.display = 'block';
    return;
  }
  if (!letterVal) {
    errEl.textContent = 'Введите букву класса.';
    errEl.style.display = 'block';
    return;
  }
  function normMaxLessons(v, label) {
    if (v == null) return null;
    const n = parseInt(v, 10);
    if (isNaN(n) || n < 1 || n > 12) {
      errEl.textContent = label + ': от 1 до 12 (или оставьте пустым — из настроек смены).';
      errEl.style.display = 'block';
      return 'INVALID';
    }
    return n;
  }
  const ml1Ok = normMaxLessons(maxLessonsVal, 'Максимум уроков в день (1 смена)');
  if (ml1Ok === 'INVALID') return;
  const ml2Ok = normMaxLessons(maxLessons2Val, 'Максимум уроков в день (2 смена)');
  if (ml2Ok === 'INVALID') return;

  try {
    const api = await waitForApi();
    if (classId != null) {
      if (!api || typeof api.update_class !== 'function') throw new Error('Метод update_class недоступен');
      await api.update_class(classId, gradeVal, letterVal, shiftVal, sizeVal, roomVal, maxLessonsVal, hrRaw, ml1Ok, ml2Ok);
    } else {
      if (!api || typeof api.add_class !== 'function') throw new Error('Метод add_class недоступен');
      const newId = await api.add_class(gradeVal, letterVal, shiftVal, sizeVal, roomVal, maxLessonsVal, hrRaw, ml1Ok, ml2Ok);
      if (newId != null && hrRaw != null && typeof api.set_class_homeroom_teacher === 'function') {
        await api.set_class_homeroom_teacher(newId, hrRaw);
      }
    }
    closeClassPopup();
    await loadClasses();
  } catch (e) {
    errEl.textContent = 'Ошибка сохранения: ' + String(e);
    errEl.style.display = 'block';
  }
}

async function parseFlowInput() {
  const grades = document.getElementById('flowGrades').value;
  const letters = document.getElementById('flowLetters').value;
  const ignore = document.getElementById('flowIgnore').value;
  const preview = document.getElementById('flowPreview');

  try {
    const api = await waitForApi();
    if (!api || typeof api.parse_class_input !== 'function') {
      throw new Error('Метод parse_class_input недоступен');
    }
    const res = await api.parse_class_input(grades, letters, ignore);
    if (res == null) {
      // Бэкенд не должен отдавать null, но если отдал — человеческое сообщение, а не TypeError.
      renderFlowPreview({ valid: [], errors: [{ fragment: 'ответ сервера', reason: 'Пустой ответ разбора. Проверьте ввод и попробуйте ещё раз.' }] });
      return;
    }
    renderFlowPreview(res);
  } catch (e) {
    preview.innerHTML = '<div class="msg-err">Ошибка разбора: ' + esc(String(e)) + '</div>';
  }
}

function renderFlowPreview(res) {
  // Защита от TypeError: Cannot read properties of null (reading 'valid'):
  // бэкенд мог вернуть null/не-объект, потоковый ввод — пустым или с ошибками.
  // Никогда не падаем: показываем человеческое сообщение вместо TypeError.
  const safe = (res && typeof res === 'object') ? res : {};
  const valid = Array.isArray(safe.valid) ? safe.valid : [];
  const skipped = Array.isArray(safe.skipped_existing) ? safe.skipped_existing : [];
  const duplicates = Array.isArray(safe.duplicates_in_input) ? safe.duplicates_in_input : [];
  const errors = Array.isArray(safe.errors) ? safe.errors : [];
  if (res == null) {
    errors.push({ fragment: 'ответ сервера', reason: 'Пустой ответ разбора. Проверьте ввод и попробуйте ещё раз.' });
  }

  window.__flowValid = valid;
  let h = '';

  if (valid.length) {
    h += '<div class="msg-ok"><strong>Создадутся ' + valid.length + ':</strong> ' +
      valid.map(c => esc(c && c.grade) + esc(c && c.letter)).join(', ') + '</div>';
  }
  if (skipped.length) {
    h += '<div class="msg-skip"><strong>Уже есть, пропущены:</strong> ' +
      skipped.map(c => esc(c && c.grade) + esc(c && c.letter)).join(', ') + '</div>';
  }
  if (duplicates.length) {
    h += '<div class="msg-skip"><strong>Повтор в вводе, пропущены:</strong> ' +
      duplicates.map(c => esc(c && c.grade) + esc(c && c.letter)).join(', ') + '</div>';
  }
  errors.forEach(e => {
    const frag = e && e.fragment ? String(e.fragment) : '';
    const reason = e && e.reason ? String(e.reason) : String(e || '');
    if (!frag && !reason) return;
    h += '<div class="msg-err">' + esc(frag + (reason ? (frag ? ': ' : '') + reason : '')) + '</div>';
  });
  if (!valid.length && !errors.length && !skipped.length && !duplicates.length) {
    h += '<div class="msg-err">Нечего создавать: пусто или всё уже существует.</div>';
  }

  h += '<div class="modal-actions">';
  h += '<button type="button" class="btn" id="cancelFlowBtn">Отмена</button>';
  if (valid.length) {
    h += '<button type="button" class="btn btn-primary" id="flowCreate">ОК</button>';
  }
  h += '</div>';

  const preview = document.getElementById('flowPreview');
  if (!preview) return;
  preview.innerHTML = h;

  document.getElementById('cancelFlowBtn').onclick = closeClassPopup;
  const btn = document.getElementById('flowCreate');
  if (btn) btn.onclick = createFlowClasses;
}

async function createFlowClasses() {
  if (!window.__flowValid || !window.__flowValid.length) return;
  try {
    const api = await waitForApi();
    if (!api || typeof api.create_classes !== 'function') {
      throw new Error('Метод create_classes недоступен');
    }
    const shiftVal = parseInt(document.getElementById('flowShift')?.value, 10) || 1;
    const sizeVal = document.getElementById('flowSize')?.value || 'standard';

    await api.create_classes(
      window.__flowValid.map(c => [c.grade, c.letter]),
      shiftVal,
      sizeVal,
      null
    );
    closeClassPopup();
    await loadClasses();
  } catch (e) {
    alert('Ошибка создания классов: ' + String(e));
  }
}

function renderRooms(rooms) {
  __currentRooms = rooms || [];
  const container = document.getElementById('content');
  if (!container) return;

  let html = `
    <div class="page-header">
      <div>
        <h2>Справочники — Кабинеты</h2>
        <p class="page-subtitle">Всего кабинетов: ${__currentRooms.length}</p>
      </div>
      <div class="toolbar">
        <button type="button" class="btn btn-primary" id="openRoomModal">+ Добавить кабинет</button>
      </div>
    </div>
    ${renderDictsSubtabs('rooms')}
  `;

  if (__currentRooms.length === 0) {
    html += `
      <div class="empty-box">
        <p class="c-m0"><strong>Кабинеты пока не заведены.</strong></p>
        <p class="c-mb0">Добавьте кабинеты с вместимостью (малый / стандартный / большой) и при необходимости профилем предмета или физической группой.</p>
      </div>
    `;
  } else {
    html += `<div class="rooms-grid">`;
    for (const r of __currentRooms) {
      const capLabel = formatClassSize(r.capacity);
      const specVal = r.specialization || r.subject_profile || '';
      const physVal = r.physical_group || '';
      const noteVal = r.note || r.notes || '';
      const tags = [];
      if (specVal) tags.push(`<span class="badge-subj">Профиль: ${esc(specVal)}</span>`);
      else tags.push(`<span class="room-soft-tag">Профиль: не указан</span>`);
      if (physVal) tags.push(`<span class="room-soft-tag">Физ. группа: ${esc(physVal)}</span>`);
      for (const t of r.assigned_teachers || []) tags.push(`<span class="badge-room" data-tid="${esc(t.id)}" style="cursor:pointer;" title="Неделя педагога: ${esc(t.name)}">${esc(t.name)}</span>`);

      html += `
        <div class="room-card">
          <div class="room-top">
            <span class="room-title">${esc(r.name)}</span>
            <div class="room-actions">
              <button type="button" class="chip-edit edit-room" data-id="${esc(r.id)}" title="Редактировать кабинет">✎</button>
              <button type="button" class="chip-del del-room" data-id="${esc(r.id)}" title="Удалить кабинет">×</button>
            </div>
          </div>
          <div class="room-meta">Вместимость: <strong>${esc(capLabel)}</strong></div>
          ${tags.length ? `<div class="teacher-badges">${tags.join('')}</div>` : ''}
          ${noteVal ? `<div class="room-meta" style="color:#6b7280;">${esc(noteVal)}</div>` : ''}
        </div>
      `;
    }
    html += `</div>`;
  }

  container.innerHTML = html;
  bindDictsSubtabs();

  document.getElementById('openRoomModal').onclick = () => openRoomPopup({ mode: 'create' });

  document.querySelectorAll('.edit-room').forEach(btn => {
    btn.onclick = () => {
      const id = parseInt(btn.dataset.id, 10);
      const room = __currentRooms.find(item => Number(item.id) === id);
      if (room) openRoomPopup({ mode: 'edit', room });
    };
  });

  document.querySelectorAll('.del-room').forEach(btn => {
    btn.onclick = async () => {
      const id = parseInt(btn.dataset.id, 10);
      if (isNaN(id)) return;
      if (confirm('Удалить кабинет?')) {
        const api = await waitForApi();
        if (!api || typeof api.delete_room !== 'function') return;
        await api.delete_room(id);
        await loadRooms();
      }
    };
  });

  document.querySelectorAll('.badge-room[data-tid]').forEach(el => {
    el.onclick = async () => {
      const id = parseInt(el.dataset.tid, 10);
      if (isNaN(id)) return;
      const name = (el.textContent || '').trim();
      if (typeof openTeacherWeekView === 'function') await openTeacherWeekView(id, name);
    };
  });
}

function openRoomPopup({ mode = 'create', room = null } = {}) {
  closeClassPopup();
  const isEdit = mode === 'edit' && room;
  const capVal = isEdit ? (room.capacity || 'standard') : 'standard';
  const specVal = isEdit ? String(room.specialization || room.subject_profile || '').trim() : '';
  const physVal = isEdit ? String(room.physical_group || '').trim() : '';
  const noteVal = isEdit ? String(room.note || room.notes || '').trim() : '';

  const subjectsSource = __cachedSubjects.length ? __cachedSubjects : __currentSubjects;
  const profileOptionsHtml = subjectsSource.map(s => {
    const label = s.name;
    const selected = specVal === label || specVal === String(s.short_name || '').trim();
    return `<option value="${esc(label)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');

  const singleFormHtml = `
    <div class="form-grid">
      <label>Номер / название *
        <input id="roomName" type="text" placeholder="Например: 101 или Спортзал" value="${isEdit ? esc(room.name) : ''}">
      </label>
      <label>Вместимость *
        <select id="roomCapacity">
          <option value="small" ${capVal === 'small' ? 'selected' : ''}>малый</option>
          <option value="standard" ${capVal === 'standard' ? 'selected' : ''}>стандартный</option>
          <option value="big" ${capVal === 'big' ? 'selected' : ''}>большой</option>
        </select>
      </label>
      <label>Профиль (предмет)
        <select id="roomProfile">
          <option value="">не указан</option>
          ${profileOptionsHtml}
        </select>
      </label>
      <label>Физическая группа
        <input id="roomPhysGroup" type="text" placeholder="Например: 101 (половинки)" value="${esc(physVal)}">
      </label>
    </div>

    <div class="form-row">
      <label>Примечание
        <input id="roomNote" type="text" placeholder="Например: актовый зал, проектор" value="${esc(noteVal)}">
      </label>
    </div>

    <div id="roomError" class="msg-err c-none"></div>
    <div class="modal-actions">
      <button type="button" class="btn" id="cancelRoomBtn">Отмена</button>
      <button type="button" class="btn btn-primary" id="submitRoomBtn">ОК</button>
    </div>
  `;

  const flowPanelHtml = `
    <div class="form-grid">
      <label>Диапазон / список *
        <input id="roomRange" type="text" placeholder="Например: 201-208 или 101, 103, 105">
      </label>
    </div>
    <div class="modal-actions" style="justify-content:flex-start;margin-top:6px;">
      <button type="button" class="btn" id="roomRangeParse">Предпросмотр</button>
    </div>
    <div id="roomRangePreview" style="margin-top:10px;"></div>
  `;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          ${isEdit
            ? `<strong>Редактирование кабинета ${esc(room.name)}</strong>`
            : `<div class="modal-tabs">
                 <button type="button" class="tab-btn" id="tabSingleRoomMode">Один кабинет</button>
                 <button type="button" class="tab-btn" id="tabFlowRoomMode">Потоком</button>
               </div>`
          }
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <div id="singleRoomPanel" class="c-none">${singleFormHtml}</div>
        <div id="flowRoomPanel" class="c-none">${flowPanelHtml}</div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  const backdrop = document.getElementById('classPopupBackdrop');
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelRoomBtn').onclick = closeClassPopup;
  document.getElementById('submitRoomBtn').onclick = () => submitRoomForm(isEdit ? room.id : null);

  const profSel = document.getElementById('roomProfile');
  if (profSel) profSel.value = specVal;

  if (isEdit) {
    document.getElementById('singleRoomPanel').style.display = 'block';
    document.getElementById('roomName')?.focus();
    return;
  }

  const tabSingle = document.getElementById('tabSingleRoomMode');
  const tabFlow = document.getElementById('tabFlowRoomMode');
  const singlePanel = document.getElementById('singleRoomPanel');
  const flowPanel = document.getElementById('flowRoomPanel');

  function setRoomMode(targetMode) {
    const isSingle = targetMode === 'single';
    singlePanel.style.display = isSingle ? 'block' : 'none';
    flowPanel.style.display = isSingle ? 'none' : 'block';
    tabSingle.classList.toggle('active', isSingle);
    tabFlow.classList.toggle('active', !isSingle);
    if (isSingle) document.getElementById('roomName')?.focus();
    else document.getElementById('roomRange')?.focus();
  }

  tabSingle.onclick = () => setRoomMode('single');
  tabFlow.onclick = () => setRoomMode('flow');
  document.getElementById('roomRangeParse').onclick = parseRoomRangePreview;

  setRoomMode('single');
}

async function submitRoomForm(roomId = null) {
  const errEl = document.getElementById('roomError');
  errEl.style.display = 'none';
  errEl.textContent = '';

  const name = (document.getElementById('roomName').value || '').trim();
  const capacity = document.getElementById('roomCapacity').value || 'standard';
  const specialization = (document.getElementById('roomProfile').value || '').trim();
  const physicalGroup = (document.getElementById('roomPhysGroup').value || '').trim();
  const note = (document.getElementById('roomNote').value || '').trim();

  if (!name) {
    errEl.textContent = 'Укажите номер или название кабинета.';
    errEl.style.display = 'block';
    return;
  }

  try {
    const api = await waitForApi();
    if (roomId != null) {
      if (!api || typeof api.update_room !== 'function') throw new Error('Метод update_room недоступен');
      await api.update_room(roomId, name, capacity, specialization, physicalGroup, note);
    } else {
      if (!api || typeof api.add_room !== 'function') throw new Error('Метод add_room недоступен');
      await api.add_room(name, capacity, specialization, physicalGroup, note);
    }
    closeClassPopup();
    await loadRooms();
  } catch (e) {
    errEl.textContent = 'Ошибка сохранения кабинета: ' + String(e);
    errEl.style.display = 'block';
  }
}

async function parseRoomRangePreview() {
  const input = document.getElementById('roomRange');
  const preview = document.getElementById('roomRangePreview');
  const text = input ? String(input.value || '') : '';
  if (preview) preview.innerHTML = '';

  try {
    const api = await waitForApi();
    if (!api || typeof api.parse_room_range !== 'function') {
      throw new Error('Метод parse_room_range недоступен');
    }
    const res = await api.parse_room_range(text);
    renderRoomRangePreview(res);
  } catch (e) {
    if (preview) preview.innerHTML = '<div class="msg-err">Ошибка разбора: ' + esc(String(e)) + '</div>';
  }
}

function renderRoomRangePreview(res) {
  window.__roomRangeValid = (res && res.valid) || [];
  window.__roomRangeAllNames = (res && res.all_names) || [];
  let h = '';

  if (window.__roomRangeValid.length) {
    h += '<div class="msg-ok"><strong>Создадутся ' + window.__roomRangeValid.length + ':</strong> ' +
      window.__roomRangeValid.map(n => esc(n)).join(', ') + '</div>';
  }
  if ((res && res.skipped_existing && res.skipped_existing.length) || 0) {
    h += '<div class="msg-skip"><strong>Уже есть, пропущены:</strong> ' +
      res.skipped_existing.map(n => esc(n)).join(', ') + '</div>';
  }
  if ((res && res.duplicates_in_input && res.duplicates_in_input.length) || 0) {
    h += '<div class="msg-skip"><strong>Повтор в вводе, пропущены:</strong> ' +
      res.duplicates_in_input.map(n => esc(n)).join(', ') + '</div>';
  }
  (res && res.errors || []).forEach(e => {
    h += '<div class="msg-err">' + esc(e.fragment) + ': ' + esc(e.reason) + '</div>';
  });

  if (!(res && res.errors && res.errors.length) && window.__roomRangeAllNames.length === 0) {
    h += '<div class="msg-err">Нечего создавать: пусто или все уже существуют.</div>';
  } else if (!(res && res.errors && res.errors.length) && window.__roomRangeValid.length === 0 && window.__roomRangeAllNames.length) {
    h += '<div class="msg-skip">Все из ввода уже существуют — добавление пропустит их.</div>';
  }

  h += '<div class="modal-actions">';
  h += '<button type="button" class="btn" id="cancelRoomRangeBtn">Отмена</button>';
  if (window.__roomRangeAllNames.length) {
    h += '<button type="button" class="btn btn-primary" id="roomRangeCreate">ОК</button>';
  }
  h += '</div>';

  const preview = document.getElementById('roomRangePreview');
  if (!preview) return;
  preview.innerHTML = h;

  document.getElementById('cancelRoomRangeBtn').onclick = closeClassPopup;
  const btn = document.getElementById('roomRangeCreate');
  if (btn) btn.onclick = createRoomFlow;
}

async function createRoomFlow() {
  const names = window.__roomRangeAllNames || [];
  if (!names.length) return;
  const preview = document.getElementById('roomRangePreview');
  if (!preview) return;

  try {
    const api = await waitForApi();
    if (!api || typeof api.create_rooms !== 'function') {
      throw new Error('Метод create_rooms недоступен');
    }
    const res = await api.create_rooms(names);
    await loadRooms();
    window.__roomRangeAllNames = [];
    window.__roomRangeValid = [];
    preview.innerHTML = '<div class="msg-ok"><strong>Добавлено ' +
      (res && res.created_count != null ? res.created_count : 0) + ', пропущено ' +
      (res && res.skipped_count != null ? res.skipped_count : 0) + '.</strong></div>';
  } catch (e) {
    preview.innerHTML = '<div class="msg-err">Ошибка добавления: ' + esc(String(e)) + '</div>';
  }
}

async function loadClasses() {
  const api = await waitForApi();
  if (!api) return;
  if (typeof api.get_rooms === 'function') {
    try {
      __currentRooms = (await api.get_rooms()) || [];
    } catch (e) {}
  }
  const classes = await api.get_classes();
  renderClasses(classes);
}

async function loadRooms() {
  const api = await waitForApi();
  if (typeof api?.get_subjects === 'function') {
    try {
      __cachedSubjects = (await api.get_subjects()) || [];
    } catch (e) {}
  } else if (typeof api?.get_subjects_brief === 'function') {
    try {
      __cachedSubjects = (await api.get_subjects_brief()) || [];
    } catch (e) {}
  }
  if (!api || typeof api.get_rooms !== 'function') {
    renderRooms([]);
    return;
  }
  const rooms = await api.get_rooms();
  renderRooms(rooms);
}
console.log('[LOAD] dicts_classes_rooms.js done');