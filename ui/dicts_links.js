window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('dicts_links.js'); console.log('[LOAD] dicts_links.js executed');
function showCardStatus(cardId, text) {
  const card = document.getElementById(cardId);
  if (!card || !text) return;
  const el = card.querySelector('.rel-card-status');
  if (!el) return;
  el.textContent = text;
  clearTimeout(el.__statusTimer);
  el.__statusTimer = setTimeout(() => {
    const current = document.getElementById(cardId)?.querySelector('.rel-card-status');
    if (current) current.textContent = '';
  }, 2500);
}

function openUnlinkConfirmModal(message, onConfirm) {
  closeClassPopup();

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong>Подтверждение</strong>
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <p class="rel-confirm-text">${esc(message)}</p>
        <div id="unlinkConfirmErr" class="msg-err c-none"></div>

        <div class="modal-actions">
          <button type="button" class="btn" id="cancelUnlinkBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="confirmUnlinkBtn">Убрать связь</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', html);

  const backdrop = document.getElementById('classPopupBackdrop');
  const errEl = document.getElementById('unlinkConfirmErr');
  const confirmBtn = document.getElementById('confirmUnlinkBtn');

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeClassPopup();
  });
  document.addEventListener('keydown', onModalEsc);
  document.getElementById('closePopupBtn').onclick = closeClassPopup;
  document.getElementById('cancelUnlinkBtn').onclick = closeClassPopup;

  confirmBtn.onclick = async () => {
    confirmBtn.disabled = true;
    errEl.style.display = 'none';
    errEl.textContent = '';
    try {
      await onConfirm();
      closeClassPopup();
    } catch (e) {
      confirmBtn.disabled = false;
      errEl.textContent = 'Ошибка при удалении связи: ' + String(e);
      errEl.style.display = 'block';
    }
  };

  confirmBtn.focus();
}

function buildTeacherSubjectsCardHtml(data) {
  const tSubjects = data?.teacher_subjects || [];
  const rowsHtml = tSubjects.length
    ? `<ul class="rel-list">${tSubjects.map(item => {
        const tName = item.teacher_name;
        const tId = item.teacher_id;
        const subs = item.subject_items || (item.subjects || []).map(s => ({ id: null, name: s }));
        const subText = subs.map(s => esc(s.name)).join(', ');
        const unlinkBtns = subs
          .filter(s => s.id != null && tId != null)
          .map(s => `
            <button
              type="button"
              class="rel-unlink-btn unlink-teacher-subject"
              data-teacher-id="${esc(tId)}"
              data-subject-id="${esc(s.id)}"
              data-teacher-name="${esc(tName)}"
              data-subject-name="${esc(s.name)}"
              title="Отвязать ${esc(s.name)}"
            >×</button>
          `).join('');

        return `
          <li class="rel-item">
            <span class="rel-key">${esc(tName)}</span>
            <span class="rel-val" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
              <span>${subText}</span>
              ${unlinkBtns}
            </span>
          </li>
        `;
      }).join('')}</ul>`
    : `<p class="msg-muted">Предметы пока не привязаны к педагогам.</p>`;

  return `
    <div class="rel-card-head">
      <h3>Педагоги ↔ Предметы <span class="rel-count">${tSubjects.length}</span></h3>
      <div class="rel-card-actions">
        <span class="rel-card-status"></span>
        <button type="button" class="btn-mini" id="linkTeacherSubjectBtn">Связать</button>
      </div>
    </div>
    ${rowsHtml}
  `;
}

function buildTeacherRoomsCardHtml(data) {
  const tRooms = data?.teacher_rooms || [];
  const rowsHtml = tRooms.length
    ? `<ul class="rel-list">${tRooms.map(item => {
        const tName = item.teacher_name;
        const tId = item.teacher_id;
        const rooms = item.room_items || (item.rooms || []).map(r => ({ id: null, name: r }));
        const roomText = rooms.map(r => `Каб. ${esc(r.name)}`).join(', ');
        const unlinkBtns = rooms
          .filter(r => r.id != null && tId != null)
          .map(r => `
            <button
              type="button"
              class="rel-unlink-btn unlink-teacher-room"
              data-teacher-id="${esc(tId)}"
              data-room-id="${esc(r.id)}"
              data-teacher-name="${esc(tName)}"
              data-room-name="${esc(r.name)}"
              title="Отвязать каб. ${esc(r.name)}"
            >×</button>
          `).join('');

        return `
          <li class="rel-item">
            <span class="rel-key">${esc(tName)}</span>
            <span class="rel-val" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
              <span>${roomText}</span>
              ${unlinkBtns}
            </span>
          </li>
        `;
      }).join('')}</ul>`
    : `<p class="msg-muted">Кабинеты пока не закреплены за педагогами.</p>`;

  return `
    <div class="rel-card-head">
      <h3>Педагоги ↔ Кабинеты <span class="rel-count">${tRooms.length}</span></h3>
      <div class="rel-card-actions">
        <span class="rel-card-status"></span>
        <button type="button" class="btn-mini" id="linkTeacherRoomBtn">Связать</button>
      </div>
    </div>
    ${rowsHtml}
  `;
}

function bindTeacherSubjectsCardEvents() {
  const card = document.getElementById('relCardTeacherSubjects');
  if (!card) return;

  const linkBtn = card.querySelector('#linkTeacherSubjectBtn');
  if (linkBtn) linkBtn.onclick = () => openLinkConstructorModal('teacher_subject');

  card.querySelectorAll('.unlink-teacher-subject').forEach(btn => {
    btn.onclick = () => {
      const tid = parseInt(btn.dataset.teacherId, 10);
      const sid = parseInt(btn.dataset.subjectId, 10);
      const tName = btn.dataset.teacherName || '';
      const sName = btn.dataset.subjectName || '';
      if (isNaN(tid) || isNaN(sid)) return;

      openUnlinkConfirmModal(`Убрать связь «${tName}» — «${sName}»?`, async () => {
        const api = await waitForApi();
        if (!api || typeof api.remove_teacher_subject !== 'function') {
          throw new Error('Метод remove_teacher_subject недоступен');
        }
        const res = await api.remove_teacher_subject(tid, sid);
        await refreshTeacherSubjectsCard();
        showCardStatus('relCardTeacherSubjects', res?.message || 'Связь убрана');
      });
    };
  });
}

function bindTeacherRoomsCardEvents() {
  const card = document.getElementById('relCardTeacherRooms');
  if (!card) return;

  const linkBtn = card.querySelector('#linkTeacherRoomBtn');
  if (linkBtn) linkBtn.onclick = () => openLinkConstructorModal('teacher_room');

  card.querySelectorAll('.unlink-teacher-room').forEach(btn => {
    btn.onclick = () => {
      const tid = parseInt(btn.dataset.teacherId, 10);
      const rid = parseInt(btn.dataset.roomId, 10);
      const tName = btn.dataset.teacherName || '';
      const rName = btn.dataset.roomName || '';
      if (isNaN(tid) || isNaN(rid)) return;

      openUnlinkConfirmModal(`Убрать связь «${tName}» — «Каб. ${rName}»?`, async () => {
        const api = await waitForApi();
        if (!api || typeof api.remove_teacher_room !== 'function') {
          throw new Error('Метод remove_teacher_room недоступен');
        }
        const res = await api.remove_teacher_room(tid, rid);
        await refreshTeacherRoomsCard();
        showCardStatus('relCardTeacherRooms', res?.message || 'Связь убрана');
      });
    };
  });
}

async function refreshTeacherSubjectsCard() {
  const api = await waitForApi();
  if (!api || typeof api.get_relations_overview !== 'function') return;
  const fresh = await api.get_relations_overview();
  __relationsData = fresh || {};
  const card = document.getElementById('relCardTeacherSubjects');
  if (card) {
    card.innerHTML = buildTeacherSubjectsCardHtml(__relationsData);
    bindTeacherSubjectsCardEvents();
  }
}

async function refreshTeacherRoomsCard() {
  const api = await waitForApi();
  if (!api || typeof api.get_relations_overview !== 'function') return;
  const fresh = await api.get_relations_overview();
  __relationsData = fresh || {};
  const card = document.getElementById('relCardTeacherRooms');
  if (card) {
    card.innerHTML = buildTeacherRoomsCardHtml(__relationsData);
    bindTeacherRoomsCardEvents();
  }
}

async function openLinkConstructorModal(kind) {
  closeClassPopup();

  const api = await waitForApi();
  let options = { teachers: [], subjects: [], rooms: [] };
  let loadError = '';

  if (!api || typeof api.get_link_constructor_options !== 'function') {
    loadError = 'Метод get_link_constructor_options недоступен в API';
  } else {
    try {
      options = (await api.get_link_constructor_options()) || options;
    } catch (e) {
      loadError = 'Не удалось загрузить списки: ' + String(e);
    }
  }

  const isSubjectLink = kind === 'teacher_subject';
  const title = isSubjectLink ? 'Связать: Педагог ↔ Предмет' : 'Связать: Педагог ↔ Кабинет';
  const secondLabel = isSubjectLink ? 'Предмет' : 'Кабинет';
  const secondEmptyText = isSubjectLink
    ? 'Сначала создайте предмет в Справочниках'
    : 'Сначала создайте кабинет в Справочниках';
  const secondTargetTab = isSubjectLink ? 'subjects' : 'rooms';

  const teachers = options.teachers || [];
  const secondList = isSubjectLink ? (options.subjects || []) : (options.rooms || []);

  const firstBlockHtml = teachers.length
    ? `
      <label>Педагог *
        <select id="linkFirstSelect">
          <option value="">Выберите...</option>
          ${teachers.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}
        </select>
      </label>
    `
    : `
      <label>Педагог *</label>
      <div class="link-empty-box">
        <span>Сначала создайте педагога в Справочниках</span>
        <button type="button" class="btn-mini" data-go-tab="teachers">К педагогам</button>
      </div>
    `;

  const secondBlockHtml = secondList.length
    ? `
      <label>${esc(secondLabel)} *
        <select id="linkSecondSelect">
          <option value="">Выберите...</option>
          ${secondList.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}
        </select>
      </label>
    `
    : `
      <label>${esc(secondLabel)} *</label>
      <div class="link-empty-box">
        <span>${esc(secondEmptyText)}</span>
        <button type="button" class="btn-mini" data-go-tab="${esc(secondTargetTab)}">Перейти</button>
      </div>
    `;

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong>${esc(title)}</strong>
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        <div class="form-row">${firstBlockHtml}</div>
        <div class="form-row">${secondBlockHtml}</div>

        <div id="linkConstructorMsg" class="msg-err" style="${loadError ? 'display:block;' : 'display:none;'}">${esc(loadError)}</div>

        <div class="modal-actions">
          <button type="button" class="btn" id="cancelLinkBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="createLinkBtn" disabled>Создать связь</button>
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
  document.getElementById('cancelLinkBtn').onclick = closeClassPopup;

  document.querySelectorAll('[data-go-tab]').forEach(btn => {
    btn.onclick = async () => {
      const targetTab = btn.dataset.goTab;
      closeClassPopup();
      if (targetTab) await openDictsTab(targetTab);
    };
  });

  const firstSel = document.getElementById('linkFirstSelect');
  const secondSel = document.getElementById('linkSecondSelect');
  const createBtn = document.getElementById('createLinkBtn');
  const msgEl = document.getElementById('linkConstructorMsg');

  function syncCreateButton() {
    const hasFirst = Boolean(firstSel && firstSel.value);
    const hasSecond = Boolean(secondSel && secondSel.value);
    createBtn.disabled = !(hasFirst && hasSecond);
    if (msgEl && !loadError) {
      msgEl.style.display = 'none';
      msgEl.textContent = '';
    }
  }

  if (firstSel) firstSel.onchange = syncCreateButton;
  if (secondSel) secondSel.onchange = syncCreateButton;

  createBtn.onclick = async () => {
    if (!firstSel?.value || !secondSel?.value) return;
    const firstId = parseInt(firstSel.value, 10);
    const secondId = parseInt(secondSel.value, 10);

    try {
      const activeApi = await waitForApi();
      let res = null;
      if (isSubjectLink) {
        if (!activeApi || typeof activeApi.add_teacher_subject !== 'function') {
          throw new Error('Метод add_teacher_subject недоступен');
        }
        res = await activeApi.add_teacher_subject(firstId, secondId);
      } else {
        if (!activeApi || typeof activeApi.add_teacher_room !== 'function') {
          throw new Error('Метод add_teacher_room недоступен');
        }
        res = await activeApi.add_teacher_room(firstId, secondId);
      }

      if (res && res.duplicate) {
        msgEl.textContent = res.message || 'Такая связь уже есть';
        msgEl.style.display = 'block';
        return;
      }
      if (res && res.ok === false) {
        msgEl.textContent = res.error || 'Не удалось создать связь';
        msgEl.style.display = 'block';
        return;
      }

      closeClassPopup();
      if (isSubjectLink) await refreshTeacherSubjectsCard();
      else await refreshTeacherRoomsCard();
    } catch (e) {
      msgEl.textContent = 'Ошибка создания связи: ' + String(e);
      msgEl.style.display = 'block';
    }
  };

  syncCreateButton();
}

function renderRelations(data) {
  __relationsData = data || {};
  const container = document.getElementById('content');
  if (!container) return;

  const homerooms = __relationsData?.class_homerooms || [];
  const tOff = __relationsData?.teacher_off || [];
  const sPlan = __relationsData?.subject_plan || [];

  const homeroomsHtml = homerooms.length
    ? `<ul class="rel-list">${homerooms.map(item => `
        <li class="rel-item">
          <span class="rel-key">${esc(item.class_label)} (${esc(item.shift)} см.)</span>
          <span class="rel-val">Каб. ${esc(item.room_label)}</span>
        </li>
      `).join('')}</ul>`
    : `<p class="msg-muted">Пока нет привязанных домашних кабинетов.</p>`;

  const sPlanHtml = sPlan.length
    ? `<ul class="rel-list">${sPlan.map(item => `
        <li class="rel-item">
          <span class="rel-key">${esc(item.subject_name)}</span>
          <span class="rel-val">${item.grades.map(g => esc(g)).join(', ')}</span>
        </li>
      `).join('')}</ul>`
    : `<p class="msg-muted">Учебный план по параллелям пока не заполнен.</p>`;

  const tOffHtml = tOff.length
    ? `<ul class="rel-list">${tOff.map(item => `
        <li class="rel-item">
          <span class="rel-key">${esc(item.teacher_name)}</span>
          <span class="rel-val">${esc(summarizeTeacherOff(item.slots, __gridMeta))}</span>
        </li>
      `).join('')}</ul>`
    : `<p class="msg-muted">Ограничения по времени у педагогов не заданы.</p>`;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h2>Справочники — Связи</h2>
        <p class="page-subtitle">Сводный обзор текущих привязок между справочниками</p>
      </div>
    </div>
    ${renderDictsSubtabs('links')}
    <div class="relations-grid">
      <div class="rel-card" id="relCardTeacherSubjects">
        ${buildTeacherSubjectsCardHtml(__relationsData)}
      </div>
      <div class="rel-card">
        <h3>Предметы ↔ Параллели (учебный план) <span class="rel-count">${sPlan.length}</span></h3>
        ${sPlanHtml}
      </div>
      <div class="rel-card" id="relCardTeacherRooms">
        ${buildTeacherRoomsCardHtml(__relationsData)}
      </div>
      <div class="rel-card">
        <h3>Классы ↔ Домашние кабинеты <span class="rel-count">${homerooms.length}</span></h3>
        ${homeroomsHtml}
      </div>
      <div class="rel-card">
        <h3>Педагоги ↔ Окна / недоступность <span class="rel-count">${tOff.length}</span></h3>
        ${(typeof window.strHintBoxHtml === 'function') ? window.strHintBoxHtml('dicts_toff', '<span class="str-hint-t">Окна/недоступность педагога — постоянное из справочника (действует каждую неделю). Разовое (болезнь, курсы, ремонт) — в Оперативке.</span>') : ''}
        ${tOffHtml}
      </div>
    </div>
  `;
  bindDictsSubtabs();
  bindTeacherSubjectsCardEvents();
  bindTeacherRoomsCardEvents();
  if (typeof bindStrHintClosers === 'function') bindStrHintClosers();
}

async function loadRelations() {
  const api = await waitForApi();
  if (!api || typeof api.get_relations_overview !== 'function') {
    renderRelations({});
    return;
  }
  if (typeof api.get_schedule_grid_meta === 'function') {
    try {
      const meta = await api.get_schedule_grid_meta();
      if (meta && Array.isArray(meta.school_days) && meta.school_days.length) __gridMeta = meta;
    } catch (e) {}
  }
  const data = await api.get_relations_overview();
  renderRelations(data);
}
console.log('[LOAD] dicts_links.js done');