/* Ш1v2 / Н4-2: сетки расписания внутри файла школы.
   Древо сеток в сайдбаре (id=gridTree) — компактные строки «имя + крестик удаления по наведению».
   Управление сеткой — три маленькие кнопки в зелёной шапке рядом с названием сетки (id=gridHeaderActions):
     ⧉ копировать сетку (пустая копия) | ✎ переименовать | ⛁ очистить активную сетку (уроки).
   Плюсик «Расписание» (id=gridMainAddBtn) — создать сетку. Название сетки на экране ОДНО (чип рядом с
   «Расписание» в шапке). Древо: клик «Расписание» переключает, уход в другой раздел сворачивает,
   состояние запомнуто на сессию (__schedTreeOpen). Загружается ПОСЛЕ core_ui.js и schedule_grid.js. */

window.__schedGrids = [];
window.__schedActiveGridId = null;
window.__schedActiveGridName = 'По умолчанию';
window.__gridTreeLoading = 0;
window.__gridTreeSeq = 0;
window.__schedTreeOpen = true;

function gridSeqInc(n) { window.__gridTreeSeq += (n || 1); return window.__gridTreeSeq; }
function gridLog(msg) { try { console.log('[grid] #' + gridSeqInc(0) + ' ' + msg); } catch (e) {} }

async function gridApi() { try { const a = typeof waitForApi === 'function' ? await waitForApi() : (window.pywebview && window.pywebview.api) || null; return a; } catch (e) { return null; } }
function gridEl() { return document.getElementById('gridTree'); }
function gridLi() { return document.querySelector('.sidebar-item.has-subtree'); }
function schedActiveGridName() { return window.__schedActiveGridName || 'По умолчанию'; }
window.schedActiveGridName = schedActiveGridName;

function refreshGridChip() {
  try {
    const label = schedActiveGridName();
    const ids = ['schedGridName', 'gridNameChip'];
    for (const id of ids) { const el = document.getElementById(id); if (el) el.textContent = label; }
    document.querySelectorAll('.page-header .grid-name').forEach(function (h) { if (h.textContent !== label) h.textContent = label; });
  } catch (e) { gridLog('refreshGridChip err ' + (e && e.message ? e.message : e)); }
}
window.refreshGridChip = refreshGridChip;

function schedGridHeaderActionsHtml() {
  return '<div class="grid-header-actions" id="gridHeaderActions" title="Управление активной сеткой">' +
    '<button type="button" class="grid-h-btn" id="gridHCopy" title="Копировать активную сетку (пустая копия)">⧉</button>' +
    '<button type="button" class="grid-h-btn" id="gridHRename" title="Переименовать активную сетку">✎</button>' +
    '<button type="button" class="grid-h-btn grid-h-clear" id="gridHClear" title="Очистить активную сетку — удалить все её уроки (кроме «По умолчанию»)">⛁</button>' +
    '<button type="button" class="grid-h-btn grid-h-excel" id="gridHExcel" title="Экспорт активной сетки в Excel">Эксель</button>' +
    '</div>';
}
window.schedGridHeaderActionsHtml = schedGridHeaderActionsHtml;

/* Э-Ф2: зелёная кнопка «Эксель» в шапке сетки — экспорт АКТИВНОЙ сетки (grid_id=None,
   как раньше «Печать/Экспорт» по умолчанию). Доставка клика — ТОЛЬКО делегат на document
   (gridHeaderDelegateBoot, capture); прямой привязки НЕТ (Э-Ф2.1: иначе один клик =
   два вызова export_xlsx_file — делегат capture + onclick). Меню «Файл» — не место для экспорта сетки. */
async function schedGridExportXlsx() {
  console.log('[grid] Э-Ф2.1: schedGridExportXlsx call'); // ВРЕМЕННО: проверка «один клик = один вызов»
  var api = await gridApi();
  if (!api || typeof api.export_xlsx_file !== 'function') { alert('Экспорт в Excel недоступен в API.'); return; }
  var res;
  try { res = await api.export_xlsx_file(undefined); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (res && res.cancelled) return;
  if (res && res.ok) { alert('Файл сохранён: ' + String(res.path || '')); } else { alert(String(res && res.error ? res.error : 'Не удалось экспортировать в Excel')); }
}
window.schedGridExportXlsx = schedGridExportXlsx;

async function loadGridsList() {
  const api = await gridApi();
  if (!api || typeof api.get_grids !== 'function') { gridLog('get_grids недоступен'); return []; }
  try { return (await api.get_grids()) || []; } catch (e) { gridLog('get_grids err ' + (e && e.message ? e.message : e)); return []; }
}

async function loadGridTree(expand, reason) {
  gridLog('loadGridTree enter expand=' + expand + ' reason=' + (reason || '') + ' loading=' + window.__gridTreeLoading);
  if (window.__gridTreeLoading > 0) { gridLog('loadGridTree re-entry guard skip'); return window.__schedGrids; }
  window.__gridTreeLoading = 1;
  try {
    const grids = await loadGridsList();
    window.__schedGrids = Array.isArray(grids) ? grids : [];
    const active = window.__schedGrids.find(function (g) { return g.is_active; }) || (window.__schedGrids.length ? window.__schedGrids[0] : null);
    if (active) { window.__schedActiveGridId = active.id; window.__schedActiveGridName = active.name || 'По умолчанию'; }
    gridLog('grids: ' + window.__schedGrids.map(function (g) { return g.id + ':' + g.name + (g.is_active ? '(a)' : ''); }).join(', ') + ' activeId=' + window.__schedActiveGridId);
    renderGridTree();
    refreshGridChip();
    const li = gridLi();
    if (li) li.classList.toggle('is-open', !!expand);
    window.__schedTreeOpen = !!expand;
    gridLog('loadGridTree render done');
    return window.__schedGrids;
  } catch (e) {
    gridLog('loadGridTree THROW ' + (e && e.message ? e.message : e));
    return [];
  } finally { window.__gridTreeLoading = 0; }
}
window.loadAndRenderGridTree = loadGridTree;
window.loadGridTree = loadGridTree;

/* Древо: в строке ТОЛЬКО имя + крестик удаления (появляется по наведению). Переименование/копия — в шапке. */
function gridTreeHtml() {
  const grids = window.__schedGrids || [];
  if (!grids.length) return '<div class="grid-tree-muted">Сеток нет</div>';
  var html = '';
  for (var i = 0; i < grids.length; i++) {
    var g = grids[i];
    var active = Number(g.id) === Number(window.__schedActiveGridId);
    html += '<div class="grid-tree-row' + (active ? ' is-active' : '') + '" data-gid="' + Number(g.id) + '">' +
      '<span class="grid-row-name">' + esc(g.name || 'Сетка') + '</span>' +
      '<span class="grid-row-acts only-del">' +
        '<button type="button" class="grid-row-act del" data-action="delete" title="Удалить сетку (кроме «По умолчанию»)">✕</button>' +
      '</span>' +
    '</div>';
  }
  return html;
}

function bindGridTree(root) {
  var scope = root || document;
  var rows = scope.querySelectorAll('.grid-tree-row');
  for (var i = 0; i < rows.length; i++) {
    (function (row) {
      var gid = Number(row.getAttribute('data-gid'));
      row.onclick = function (e) {
        if (e.target.closest('.grid-row-act')) return;
        (async function () { await schedActivateGrid(gid); })();
      };
      var del = row.querySelector('.grid-row-act[data-action="delete"]');
      if (del) del.onclick = function (e) { e.stopPropagation(); (async function () { await schedGridDelete(gid); })(); };
    })(rows[i]);
  }
}

function renderGridTree() {
  var wrap = gridEl();
  if (!wrap) { gridLog('renderGridTree: #gridTree нет в DOM'); return; }
  wrap.innerHTML = gridTreeHtml();
  bindGridTree(wrap);
  gridLog('renderGridTree ok rows=' + window.__schedGrids.length);
}
window.renderGridTree = renderGridTree;

function collapseGridTree() {
  var li = gridLi();
  if (li) li.classList.remove('is-open');
  window.__schedTreeOpen = false;
}
window.collapseGridTree = collapseGridTree;
function expandGridTree() {
  var li = gridLi();
  if (li) li.classList.add('is-open');
  window.__schedTreeOpen = true;
}
async function schedActivateGrid(gid) {
  gridLog('schedActivateGrid ' + gid);
  var api = await gridApi();
  if (!api || typeof api.set_active_grid !== 'function') return;
  try {
    var res = await api.set_active_grid(gid);
    if (res && res.grid) { window.__schedActiveGridId = res.grid.id; window.__schedActiveGridName = res.grid.name || window.__schedActiveGridName; }
  } catch (e) { gridLog('set_active_grid err ' + (e && e.message ? e.message : e)); }
  renderGridTree();
  refreshGridChip();
  if (typeof reloadSchedState === 'function') try { await reloadSchedState(); } catch (e) {}
  if (typeof renderScheduleView === 'function') try { renderScheduleView(); } catch (e) {}
  gridLog('schedActivateGrid done');
}
window.schedActivateGrid = schedActivateGrid;

async function schedGridCreate() {
  var api = await gridApi();
  if (!api || typeof api.grid_create !== 'function') { alert('Метод создания сетки недоступен'); return; }
  var name = prompt('Название новой сетки:', 'Новая сетка');
  if (!name || !String(name).trim()) return;
  var res;
  try { res = await api.grid_create(String(name).trim()); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (!res || !res.ok) { alert(res && res.error ? res.error : 'Не удалось создать сетку'); return; }
  await loadGridTree(true, 'create');
  if (res && res.grid && res.grid.id) await schedActivateGrid(res.grid.id);
}
window.schedGridCreate = schedGridCreate;

async function schedGridRename(gid) {
  var api = await gridApi();
  if (!api || typeof api.grid_rename !== 'function') { alert('Метод переименования недоступен'); return; }
  var cur = (window.__schedGrids || []).find(function (g) { return Number(g.id) === Number(gid); });
  var curName = cur ? (cur.name || '') : '';
  var name = prompt('Новое название сетки:', curName);
  if (!name || !String(name).trim()) return;
  var res;
  try { res = await api.grid_rename(gid, String(name).trim()); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (!res || !res.ok) { alert(res && res.error ? res.error : 'Не удалось переименовать'); return; }
  if (Number(gid) === Number(window.__schedActiveGridId)) window.__schedActiveGridName = (res && res.name) ? res.name : String(name).trim();
  await loadGridTree(true, 'rename');
}
window.schedGridRename = schedGridRename;

async function schedGridCopy(gid) {
  var api = await gridApi();
  if (!api || typeof api.grid_copy !== 'function') { alert('Метод копирования сетки недоступен'); return; }
  var cur = (window.__schedGrids || []).find(function (g) { return Number(g.id) === Number(gid); });
  var base = cur ? (cur.name || 'Сетка') : 'Сетка';
  var res;
  try { res = await api.grid_copy(gid, 'Копия ' + base); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (!res || !res.ok) { alert(res && res.error ? res.error : 'Не удалось скопировать'); return; }
  await loadGridTree(true, 'copy');
  if (res && res.grid && res.grid.id) await schedActivateGrid(res.grid.id);
}
window.schedGridCopy = schedGridCopy;
/* ⛁ очистка активной сетки: копия «до» в буфер (существующее поведение О5) + grid_clear. */
async function schedGridClearActive(gid) {
  var api = await gridApi();
  if (!api || typeof api.grid_clear !== 'function') { alert('Метод очистки сетки недоступен'); return; }
  if (!window.confirm('Очистить активную сетку? Будут удалены все уроки этой сетки. Справочники, нагрузки и закрепления не затрагиваются.')) return;
  try { if (typeof api.copy_grid_to_buffer === 'function') { const c = await api.copy_grid_to_buffer(); if (c && c.ok) window.__schedHasGridCopy = c.count > 0; } } catch (e) {}
  var res;
  try { res = await api.grid_clear(gid); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (!res || !res.ok) { alert(res && res.error ? res.error : 'Не удалось очистить'); return; }
  // С-Ф1: очистка тоже обязана обновить древо сеток и активную сетку (имя/флаг из БД).
  await loadGridTree(true, 'clear');
  if (typeof reloadSchedState === 'function') try { await reloadSchedState(); } catch (e) {}
  if (typeof renderScheduleView === 'function') try { renderScheduleView(); } catch (e) {}
}
window.schedGridClearActive = schedGridClearActive;

async function schedGridDelete(gid) {
  var api = await gridApi();
  if (!api || typeof api.grid_delete !== 'function') { alert('Метод удаления сетки недоступен'); return; }
  var cur = (window.__schedGrids || []).find(function (g) { return Number(g.id) === Number(gid); });
  var name = cur ? (cur.name || '') : '';
  if (String(name).trim().toLowerCase() === 'по умолчанию' || Number(gid) === 1) { alert('Сетку «По умолчанию» нельзя удалить — её можно только очистить (удалить все её уроки).'); return; }
  if (!window.confirm('Удалить сетку «' + name + '»? Будут удалены ВСЕ уроки этой сетки и её оперативные правила. Справочники, нагрузки и закрепления не затрагиваются.')) return;
  var res;
  try { res = await api.grid_delete(gid); } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
  if (!res || !res.ok) { alert(res && res.error ? res.error : 'Не удалось удалить'); return; }
  if (Number(gid) === Number(window.__schedActiveGridId)) { window.__schedActiveGridId = 1; window.__schedActiveGridName = 'По умолчанию'; }
  await loadGridTree(true, 'delete');
  if (typeof reloadSchedState === 'function') try { await reloadSchedState(); } catch (e) {}
  if (typeof renderScheduleView === 'function') try { renderScheduleView(); } catch (e) {}
}
window.schedGridDelete = schedGridDelete;

/* Привязка трёх кнопок шапки + плюсика «Расписание».
   С-Ф1а: привязка БЕЗ одноразового guard'а по dataset (onclick просто перезаписывается —
   элемент пересоздаётся в renderScheduleView, старый dataset на свежем узле отсутствует,
   а «один раз» нам и не нужен: детерминированная привязка на каждый рендер + делегат). */
function bindGridHeaderActions() {
  var box = document.getElementById('gridHeaderActions');
  if (!box) return;
  box.dataset.gridActionsBound = '1';
  var cp = box.querySelector('#gridHCopy');
  var rn = box.querySelector('#gridHRename');
  var cl = box.querySelector('#gridHClear');
  var ab = document.getElementById('gridMainAddBtn');
  if (cp) cp.onclick = function () { schedGridCopy(window.__schedActiveGridId || 1); };
  if (rn) rn.onclick = function () { schedGridRename(window.__schedActiveGridId || 1); };
  if (cl) cl.onclick = function () { schedGridClearActive(window.__schedActiveGridId || 1); };
  // Э-Ф2.1: «Эксель» намеренно БЕЗ прямой привязки (onclick) — клик доставляет делегат
  // gridHeaderDelegateBoot (capture). Прямая привязка дублировала бы вызов export_xlsx_file.
  if (ab) { ab.dataset.gridAddBound = '1'; ab.onclick = function (e) { e.stopPropagation(); schedGridCreate(); }; }
}
window.bindGridHeaderActions = bindGridHeaderActions;

/* С-Ф1а: делегат кликов на document (capture) — кнопки шапки сетки и плюсик работают
   независимо от того, кто/когда пересобрал DOM (#gridHeaderActions живёт внутри
   container.innerHTML и пересоздаётся на каждом renderScheduleView; старый одноразовый
   MutationObserver мог «отвалиться», inline-onclick — потеряться при перерисовке).
   Делегат не зависит ни от id-кэша, ни от порядка скриптов, ни от повторного рендера. */
(function gridHeaderDelegateBoot() {
  if (window.__gridHeaderDelegateInstalled) return; // Э-Ф2.1: делегат ставится ОДИН раз (защита от двойной загрузки grid_ui.js / повторной инициализации)
  window.__gridHeaderDelegateInstalled = true;
  function handler(e) {
    var t = (e.target && e.target.closest) ? e.target.closest('#gridHCopy,#gridHRename,#gridHClear,#gridHExcel,#gridMainAddBtn') : null;
    if (!t) return;
    var gid = Number(window.__schedActiveGridId) || 1;
    try {
      if (t.id === 'gridMainAddBtn') { e.stopPropagation(); schedGridCreate(); }
      else if (t.id === 'gridHCopy') { schedGridCopy(gid); }
      else if (t.id === 'gridHRename') { schedGridRename(gid); }
      else if (t.id === 'gridHClear') { schedGridClearActive(gid); }
      else if (t.id === 'gridHExcel') { console.log('[grid] Э-Ф2.1 excel: один клик = один вызов'); schedGridExportXlsx(); } // ВРЕМЕННО: проверка «один клик = одна запись»
    } catch (err) { console.error('[grid] header delegate error', err); }
  }
  var attach = function () { document.addEventListener('click', handler, true); };
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', attach); } else { attach(); }
})();

(function () {
  var mo = null;
  var obsCb = function () {
    var box = document.getElementById('gridHeaderActions');
    if (box && !box.dataset.gridActionsBound) { bindGridHeaderActions(); refreshGridChip(); }
  };
  // С-Ф1: observer НЕ отключается после первой привязки — страховочная сетка поверх делегата.
  try { mo = new MutationObserver(obsCb); mo.observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();

function schedGridHeaderRefresh() { refreshGridChip(); bindGridHeaderActions(); }
window.schedGridHeaderRefresh = schedGridHeaderRefresh;

(function gridTreeBoot() {
  gridLog('gridTreeBoot');
  var ab = document.getElementById('gridMainAddBtn');
  if (ab && !ab.dataset.gridAddBound) { ab.dataset.gridAddBound = '1'; ab.onclick = function (e) { e.stopPropagation(); schedGridCreate(); }; }
  setTimeout(function () { loadGridTree(false, 'boot'); }, 600);
})();
window.expandGridTree = expandGridTree;