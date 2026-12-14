
const SCHOOL_DAYS_ALL = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const SCHOOL_DAYS_DEFAULT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'];

function getSchoolApi() {
  return window.pywebview?.api || window.api || window.Backend || null;
}

function setSchoolHeaderTitle(title) {
  const el = document.getElementById('schoolHeaderTitle');
  if (el) el.textContent = title || 'Школа не выбрана';
  document.title = title ? `${title} — Порядок` : 'Порядок';
}

function setNavigationLocked(locked) {
  const sidebar = document.getElementById('appSidebar') || document.querySelector('.sidebar');
  if (sidebar) {
    sidebar.classList.toggle('is-locked', locked);
    sidebar.style.pointerEvents = locked ? 'none' : 'auto';
    sidebar.style.opacity = locked ? '0.45' : '1';
    sidebar.setAttribute('aria-disabled', locked ? 'true' : 'false');
  }
  document.querySelectorAll('.sidebar li, .subtab-btn').forEach(el => {
    if (locked) {
      el.setAttribute('tabindex', '-1');
      el.setAttribute('aria-disabled', 'true');
    } else {
      el.removeAttribute('tabindex');
      el.removeAttribute('aria-disabled');
    }
  });
}

function renderWelcomeScreen(state = {}) {
  window.__isWelcomeActive = true;
  window.__currentSchoolInfo = null;
  setSchoolHeaderTitle('Школа не выбрана');
  setNavigationLocked(true);

  const content = document.getElementById('content');
  if (!content) return;

  const recent = Array.isArray(state.recent) ? state.recent.slice(0, 5) : [];
  const recentHtml = recent.length
    ? `
      <div class="welcome-recent-box">
        <div class="welcome-recent-title">Недавние файлы</div>
        <div class="welcome-recent-list">
          ${recent.map((item, idx) => `
            <button type="button" class="welcome-recent-item ${item.exists ? '' : 'is-missing'}" data-recent-idx="${idx}">
              <span>${esc(item.name || 'Школа')}</span>
              <small>${esc(item.last_opened || '')}${item.exists ? '' : ' · файл не найден'}</small>
            </button>
          `).join('')}
        </div>
      </div>
    `
    : '';

  const errHtml = state.error
    ? `<div class="msg-err" style="margin-bottom:14px;">${esc(state.error)}</div>`
    : '';

  content.innerHTML = `
    <div class="welcome-screen">
      <h2 class="welcome-title">Создайте или откройте школу</h2>
      <p class="welcome-subtitle">
        Чтобы работать с разделами и справочниками, создайте новый файл школы или откройте существующий <code>.school</code>.
      </p>
      ${errHtml}
      <div class="welcome-actions">
        <button type="button" class="btn btn-primary" id="welcomeCreateBtn">Создать школу</button>
        <button type="button" class="btn" id="welcomeOpenBtn">Открыть файл</button>
      </div>
      ${recentHtml}
    </div>
  `;

  document.getElementById('welcomeCreateBtn').onclick = () => openCreateSchoolWizard();
  document.getElementById('welcomeOpenBtn').onclick = () => triggerOpenSchoolDialog();

  content.querySelectorAll('.welcome-recent-item').forEach(btn => {
    btn.onclick = async () => {
      const idx = parseInt(btn.dataset.recentIdx, 10);
      const item = recent[idx];
      if (!item) return;
      if (!item.exists) {
        alert('Файл не найден');
        return;
      }
      await openSchoolByPath(item.path);
    };
  });
}

async function triggerOpenSchoolDialog() {
  const api = await waitForApi();
  if (!api) return;

  let chosenPath = '';
  if (typeof api.pick_open_school_file === 'function') {
    chosenPath = await api.pick_open_school_file();
  } else {
    chosenPath = prompt('Путь к файлу школы (*.school):') || '';
  }

  if (chosenPath && String(chosenPath).trim()) {
    await openSchoolByPath(String(chosenPath).trim());
  }
}

async function openSchoolByPath(filePath) {
  const api = await waitForApi();
  if (!api || typeof api.open_school !== 'function') return;

  const res = await api.open_school(filePath);
  if (res && res.ok) {
    exitWelcomeMode();
    await applySchoolSettings(res.school_info);
    if (typeof loadLastSection === 'function') {
      await loadLastSection();
    } else if (typeof openDictsTab === 'function') {
      await openDictsTab(typeof __currentDictTab === 'string' ? __currentDictTab : 'classes');
    }
    return;
  }

  if (res && res.integrity_error) {
    const okRestore = confirm(res.error || 'Файл повреждён. Открыть резервную копию?');
    if (okRestore && typeof api.restore_school_backup === 'function') {
      const restored = await api.restore_school_backup(res.path);
      if (restored && restored.ok) {
        exitWelcomeMode();
        await applySchoolSettings(restored.school_info);
        if (typeof loadLastSection === 'function') {
          await loadLastSection();
        } else if (typeof openDictsTab === 'function') {
          await openDictsTab(typeof __currentDictTab === 'string' ? __currentDictTab : 'classes');
        }
        return;
      }
    }
  }

  const recent = typeof api.get_recent_schools === 'function' ? await api.get_recent_schools() : [];
  renderWelcomeScreen({ error: res?.error || 'Не удалось открыть файл', recent });
}

async function triggerSaveCopyAs() {
  const api = await waitForApi();
  if (!api || typeof api.save_school_copy_as !== 'function') return;

  const defaultName = `${(__currentSchoolInfo?.school_name || 'Школа')} (копия).school`;
  let destPath = '';
  if (typeof api.pick_save_school_copy_file === 'function') {
    destPath = await api.pick_save_school_copy_file(defaultName);
  } else {
    destPath = prompt('Куда сохранить копию (*.school):', defaultName) || '';
  }
  if (!destPath || !String(destPath).trim()) return;

  const res = await api.save_school_copy_as(String(destPath).trim());
  if (!res?.ok) {
    alert(res?.error || 'Не удалось сохранить копию');
  }
}

async function toggleFileMenu() {
  const dropdown = document.getElementById('fileMenuDropdown');
  if (!dropdown) return;

  if (dropdown.style.display === 'block') {
    dropdown.style.display = 'none';
    return;
  }

  const api = await waitForApi();
  const recent = (api && typeof api.get_recent_schools === 'function')
    ? (await api.get_recent_schools()) || []
    : [];

  const hasOpenSchool = Boolean(!window.__isWelcomeActive && window.__currentSchoolInfo?.file_path);

  const recentRows = recent.slice(0, 5).map((item, idx) => `
    <button type="button" class="file-menu-item ${item.exists ? '' : 'is-missing'}" data-menu-recent="${idx}">
      <span>${esc(item.name || 'Школа')}</span>
      <small>${esc(item.last_opened || '')}</small>
    </button>
  `).join('');

  dropdown.innerHTML = `
    <button type="button" class="file-menu-item" id="menuCreateSchool">Создать школу...</button>
    <button type="button" class="file-menu-item" id="menuOpenSchool">Открыть школу...</button>
    ${hasOpenSchool ? `
      <div class="file-menu-sep"></div>
      <button type="button" class="file-menu-item" id="menuSchoolSettings">Настройки школы...</button>
      <button type="button" class="file-menu-item" id="menuSaveCopy">Сохранить копию как...</button>
    ` : ''}
    ${recentRows ? `<div class="file-menu-sep">Недавние</div>${recentRows}` : ''}
  `;
  dropdown.style.display = 'block';

  document.getElementById('menuCreateSchool').onclick = () => {
    dropdown.style.display = 'none';
    openCreateSchoolWizard();
  };

  document.getElementById('menuOpenSchool').onclick = async () => {
    dropdown.style.display = 'none';
    await triggerOpenSchoolDialog();
  };

  const settingsBtn = document.getElementById('menuSchoolSettings');
  if (settingsBtn) {
    settingsBtn.onclick = async () => {
      dropdown.style.display = 'none';
      await openSchoolSettingsModal();
    };
  }

  const saveCopyBtn = document.getElementById('menuSaveCopy');
  if (saveCopyBtn) {
    saveCopyBtn.onclick = async () => {
      dropdown.style.display = 'none';
      await triggerSaveCopyAs();
    };
  }

  dropdown.querySelectorAll('[data-menu-recent]').forEach(btn => {
    btn.onclick = async () => {
      dropdown.style.display = 'none';
      const idx = parseInt(btn.dataset.menuRecent, 10);
      const item = recent[idx];
      if (!item) return;
      if (!item.exists) {
        alert('Файл не найден');
        return;
      }
      await openSchoolByPath(item.path);
    };
  });
}

function buildSchoolSettingsFormHtml(prefix, cur) {
  const hasShift2 = (parseInt(cur.max_lessons_2, 10) || 0) > 0 || cur.shift2_start != null;
  const daysSet = new Set(Array.isArray(cur.study_days) && cur.study_days.length ? cur.study_days : SCHOOL_DAYS_DEFAULT);

  return `
    <div class="form-row">
      <label>Название школы *
        <input id="${prefix}SchoolName" type="text" placeholder="Например: МБОУ СОШ №5" value="${esc(cur.school_name || '')}">
      </label>
    </div>

    <div class="form-row">
      <label>Учебные дни</label>
      <div class="check-box-grid">
        ${SCHOOL_DAYS_ALL.map(d => `
          <label class="pill-check">
            <input type="checkbox" class="${prefix}-day-cb" value="${esc(d)}" ${daysSet.has(d) ? 'checked' : ''}>
            <span>${esc(d)}</span>
          </label>
        `).join('')}
      </div>
    </div>

    <div class="form-grid">
      <label>Смен
        <select id="${prefix}ShiftsCount">
          <option value="1" ${hasShift2 ? '' : 'selected'}>1 смена</option>
          <option value="2" ${hasShift2 ? 'selected' : ''}>2 смены</option>
        </select>
      </label>
      <label>Уроков в день у 1 смены (1–12)
        <input id="${prefix}Max1" type="number" min="1" max="12" value="${esc(cur.max_lessons_1 ?? 8)}">
      </label>
    </div>

    <div id="${prefix}Shift2Block" style="display:${hasShift2 ? 'block' : 'none'};">
      <div class="form-grid">
        <label>Уроков в день у 2 смены (1–10)
          <input id="${prefix}Max2" type="number" min="1" max="10" value="${esc(hasShift2 && cur.max_lessons_2 ? cur.max_lessons_2 : 4)}">
        </label>
        <label>1-й урок 2 смены совпадает с уроком 1 смены № *
          <input id="${prefix}Shift2Start" type="number" min="2" max="12" value="${esc(cur.shift2_start ?? '')}" placeholder="Например: 7">
        </label>
      </div>
    </div>
  `;
}

function readSchoolSettingsForm(prefix, errEl) {
  errEl.style.display = 'none';
  errEl.textContent = '';

  const schoolName = (document.getElementById(`${prefix}SchoolName`).value || '').trim();
  const studyDays = Array.from(document.querySelectorAll(`.${prefix}-day-cb:checked`)).map(cb => cb.value);
  const shiftsCount = parseInt(document.getElementById(`${prefix}ShiftsCount`).value, 10) || 1;
  const maxL1 = parseInt(document.getElementById(`${prefix}Max1`).value, 10);
  const maxL2 = shiftsCount === 2 ? parseInt(document.getElementById(`${prefix}Max2`).value, 10) : 0;
  const rawS2 = (document.getElementById(`${prefix}Shift2Start`).value || '').trim();

  if (!schoolName) {
    errEl.textContent = 'Укажите название школы';
    errEl.style.display = 'block';
    return null;
  }
  if (!studyDays.length) {
    errEl.textContent = 'Выберите хотя бы один учебный день';
    errEl.style.display = 'block';
    return null;
  }
  if (isNaN(maxL1) || maxL1 < 1 || maxL1 > 12) {
    errEl.textContent = 'Уроков 1 смены: от 1 до 12';
    errEl.style.display = 'block';
    return null;
  }

  let shift2Start = null;
  if (shiftsCount === 2) {
    if (isNaN(maxL2) || maxL2 < 1 || maxL2 > 10) {
      errEl.textContent = 'Уроков 2 смены: от 1 до 10';
      errEl.style.display = 'block';
      return null;
    }
    if (!rawS2) {
      errEl.textContent = 'Укажите номер урока стыка со 2 сменой';
      errEl.style.display = 'block';
      return null;
    }
    shift2Start = parseInt(rawS2, 10);
    if (isNaN(shift2Start) || shift2Start < 2) {
      errEl.textContent = 'Номер урока стыка не меньше 2';
      errEl.style.display = 'block';
      return null;
    }
  }

  return {
    school_name: schoolName,
    study_days: studyDays,
    shifts_count: shiftsCount,
    max_lessons_1: maxL1,
    max_lessons_2: maxL2,
    shift2_start: shift2Start,
  };
}

function openCreateSchoolWizard() {
  closeClassPopup();

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong>Новая школа</strong>
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        ${buildSchoolSettingsFormHtml('wiz', {
          school_name: '',
          study_days: SCHOOL_DAYS_DEFAULT,
          max_lessons_1: 8,
          max_lessons_2: 0,
          shift2_start: null,
        })}

        <div id="wizError" class="msg-err c-none"></div>

        <div class="modal-actions">
          <button type="button" class="btn" id="cancelWizBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="submitWizBtn">Создать</button>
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
  document.getElementById('cancelWizBtn').onclick = closeClassPopup;

  const shiftsSel = document.getElementById('wizShiftsCount');
  const shift2Block = document.getElementById('wizShift2Block');
  shiftsSel.onchange = () => {
    shift2Block.style.display = shiftsSel.value === '2' ? 'block' : 'none';
  };

  document.getElementById('submitWizBtn').onclick = async () => {
    const errEl = document.getElementById('wizError');
    const payload = readSchoolSettingsForm('wiz', errEl);
    if (!payload) return;

    const api = await waitForApi();
    if (!api) return;

    const defaultFileName = `${payload.school_name}.school`;
    let savePath = '';
    if (typeof api.pick_save_new_school_file === 'function') {
      savePath = await api.pick_save_new_school_file(defaultFileName);
    } else {
      savePath = prompt('Куда сохранить файл школы (*.school):', defaultFileName) || '';
    }
    if (!savePath || !String(savePath).trim()) return;

    const res = await api.create_school(String(savePath).trim(), payload);
    if (!res?.ok) {
      errEl.textContent = res?.error || 'Не удалось создать школу';
      errEl.style.display = 'block';
      return;
    }

    closeClassPopup();
    exitWelcomeMode();
    await applySchoolSettings(res.school_info);
    if (typeof showNewSchoolGuide === 'function') showNewSchoolGuide();
    if (typeof loadLastSection === 'function') {
      await loadLastSection();
    } else if (typeof openDictsTab === 'function') {
      await openDictsTab(typeof __currentDictTab === 'string' ? __currentDictTab : 'classes');
    }
  };

  document.getElementById('wizSchoolName')?.focus();
}

async function openSchoolSettingsModal() {
  closeClassPopup();

  const api = await waitForApi();
  let cur = __currentSchoolInfo || {};
  if (api && typeof api.get_school_info === 'function') {
    try {
      cur = (await api.get_school_info()) || cur;
    } catch (_) {}
  }

  const html = `
    <div id="classPopupBackdrop" class="modal-backdrop">
      <div id="classPopup" class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-top">
          <strong>Настройки школы</strong>
          <button type="button" class="modal-close" id="closePopupBtn" title="Закрыть (Esc)">✕</button>
        </div>

        ${buildSchoolSettingsFormHtml('cfg', cur)}

        <div id="cfgSolveTimeWrap" class="form-row" style="margin-top:10px;padding-top:10px;border-top:1px solid #e3e8f0;">
          <label>Лимит времени авторасстановки
            <select id="cfgSolveTimeLimit">
              <option value="15">15 секунд</option>
              <option value="30">30 секунд</option>
              <option value="60">60 секунд</option>
              <option value="120">120 секунд</option>
              <option value="300">5 минут</option>
              <option value="600">10 минут</option>
              <option value="900">15 минут</option>
            </select>
          </label>
          <div class="form-hint">Больше время — лучше качество расстановки (решатель дольше ищет лучший вариант). Статус: экспериментальная функция.</div>
        </div>

        <div id="cfgError" class="msg-err c-none"></div>

        <div class="modal-actions">
          <button type="button" class="btn" id="cancelCfgBtn">Отмена</button>
          <button type="button" class="btn btn-primary" id="saveCfgBtn">Сохранить</button>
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
  document.getElementById('cancelCfgBtn').onclick = closeClassPopup;

  // А10: лимит времени авторасстановки — показать текущее значение и сохранять по изменению.
  const timeWrap = document.getElementById('cfgSolveTimeWrap');
  const timeSel = document.getElementById('cfgSolveTimeLimit');
  if (timeSel && typeof schedSolveFetchLimit === 'function') {
    (async () => {
      const cur = await schedSolveFetchLimit();
      const opt = [...timeSel.options].find(o => parseInt(o.value, 10) === cur);
      if (opt) timeSel.value = opt.value;
      if (timeWrap) timeWrap.dataset.live = '1';
    })();
  }
  if (timeSel) {
    timeSel.onchange = async () => {
      const v = parseInt(timeSel.value, 10);
      if (typeof schedSolvePutLimit === 'function') await schedSolvePutLimit(v);
      window.__schedSolveMaxTime = v;
    };
  }

  const shiftsSel = document.getElementById('cfgShiftsCount');
  const shift2Block = document.getElementById('cfgShift2Block');
  shiftsSel.onchange = () => {
    shift2Block.style.display = shiftsSel.value === '2' ? 'block' : 'none';
  };

  document.getElementById('saveCfgBtn').onclick = async () => {
    const errEl = document.getElementById('cfgError');
    const payload = readSchoolSettingsForm('cfg', errEl);
    if (!payload) return;

    const activeApi = await waitForApi();
    if (!activeApi || typeof activeApi.update_school_settings !== 'function') {
      errEl.textContent = 'Метод сохранения настроек недоступен';
      errEl.style.display = 'block';
      return;
    }

    const res = await activeApi.update_school_settings(payload);
    if (!res?.ok) {
      errEl.textContent = res?.error || 'Не удалось сохранить настройки';
      errEl.style.display = 'block';
      return;
    }

    closeClassPopup();
    await applySchoolSettings(res.school_info);
    if (typeof loadLastSection === 'function') {
      await loadLastSection();
    }
  };

  document.getElementById('cfgSchoolName')?.focus();
}

async function initSchoolShell() {
  // Д3.7: идемпотентность + маркер «вызывалась». Если DOM ещё не готов (готовы
  // только `readyState !== 'loading'` и есть #fileMenuBtn) — молча выходим,
  // чтобы повторные вызовы из страхующего poll/debug.js не «съели» флаг раньше
  // времени: реальный запуск произойдёт из таймера/слушателя, когда DOM готов.
  if (window.__diagInitSchoolShellCalled) return;
  if (document.readyState === 'loading' || !document.getElementById('fileMenuBtn')) return;
  window.__diagInitSchoolShellCalled = true;

  const fileBtn = document.getElementById('fileMenuBtn');
  const dropdown = document.getElementById('fileMenuDropdown');

  if (fileBtn) {
    fileBtn.onclick = (e) => {
      e.stopPropagation();
      toggleFileMenu();
    };
  }

  document.addEventListener('click', (e) => {
    if (dropdown && dropdown.style.display === 'block' && !e.target.closest('#fileMenuWrap')) {
      dropdown.style.display = 'none';
    }
  });

  const api = await waitForApi();
  if (!api || typeof api.get_startup_state !== 'function') {
    renderWelcomeScreen({});
    return;
  }
  if (typeof loadStrHintPrefs === 'function') { try { await loadStrHintPrefs(); } catch (e) {} }

  const startup = await api.get_startup_state();
  if (startup && startup.has_school) {
    exitWelcomeMode();
    await applySchoolSettings(startup.school_info);
    if (typeof loadLastSection === 'function') {
      await loadLastSection();
    } else if (typeof openDictsTab === 'function') {
      await openDictsTab(typeof __currentDictTab === 'string' ? __currentDictTab : 'classes');
    }
  } else {
    renderWelcomeScreen(startup || {});
  }
}

(function bootSchoolShellOnce() {
  // Д3.7 (фикс гонки): не полагаемся на один DOMContentLoaded-слушатель —
  // динамический async=false скрипт в <head> может выполниться, когда readyState
  // ещё 'loading', но событие потом уходит мимо слушателя (WebView2 quirk).
  // Страхующий poll каждые 30 мс запускает initSchoolShell, как только DOM готов
  // (#fileMenuBtn есть); сам initSchoolShell идемпотентен (флаг __diagInitSchoolShellCalled).
  function tryBoot() {
    if (document.readyState === 'loading' || !document.getElementById('fileMenuBtn')) return false;
    if (typeof initSchoolShell === 'function') initSchoolShell();
    return true;
  }
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', function () { tryBoot(); });
    var schoolShellIv = setInterval(function () { if (tryBoot()) clearInterval(schoolShellIv); }, 30);
    setTimeout(function () { clearInterval(schoolShellIv); }, 10000);
  } else {
    tryBoot();
  }
})();
function bindSidebarNavigation() {
  const items = document.querySelectorAll('.sidebar li');
  items.forEach(item => {
    item.onclick = async (e) => {
      // клик по строке сетки в древе — обрабатываем отдельно, не трогаем раздел
      if (e.target.closest('.grid-tree-row')) return;
      if (e.target.closest('.grid-tree-add')) return;
      if (window.__isWelcomeActive) return;

      const mainRow = e.target.closest('.sidebar-main-row');
      // «Расписание» клик — древо сеток переключается (развернуть/свернуть), состояние на сессию.
      if (mainRow && mainRow.dataset.section === 'schedule') {
        const li = item;
        const willOpen = !li.classList.contains('is-open');
        if (willOpen && typeof expandGridTree === 'function') { expandGridTree(); if (typeof loadAndRenderGridTree === 'function') { try { await loadAndRenderGridTree(true); } catch (er) {} } }
        else if (typeof collapseGridTree === 'function') collapseGridTree();
        if (typeof openScheduleSection === 'function' && !document.getElementById('schedToolbar')) { await openScheduleSection(); }
        return;
      }
      /* уход в другой раздел — древо сеток сворачивается (состояние «развернуто» не забываем) */
      if (typeof collapseGridTree === 'function') { try { collapseGridTree(); } catch (er) {} }

      const section = item.dataset.section;
      if (!section) return;

      if (typeof setActiveSidebarItem === 'function') {
        setActiveSidebarItem(section);
      } else {
        items.forEach(li => li.classList.toggle('active', li === item));
      }

      const a = typeof waitForApi === 'function' ? await waitForApi() : getSchoolApi();
      if (a && typeof a.set_last_section === 'function') {
        try { await a.set_last_section(section); } catch (_) {}
      }

      if (section === 'loads' && typeof openLoadsSection === 'function') {
        await openLoadsSection();
      } else if (section === 'schedule' && typeof openScheduleSection === 'function') {
        await openScheduleSection();
      } else if (section === 'dicts') {
        if (typeof openDictsTab === 'function') {
          await openDictsTab(typeof __currentDictTab === 'string' ? __currentDictTab : 'classes');
        }
      } else if (section === 'print' && typeof openPrintSection === 'function') {
        await openPrintSection();
      } else if (section === 'operational' && typeof openOperationalSection === 'function') {
        await openOperationalSection();
      } else if (typeof renderSectionPlaceholder === 'function') {
        renderSectionPlaceholder(section);
      }
      
    };
  });
}

function exitWelcomeMode() {
  window.__isWelcomeActive = false;
  setNavigationLocked(false);
  bindSidebarNavigation();
}
