(function () {
  var mark = (window.__loadMarks && window.__loadMarks.length) ? window.__loadMarks.join(', ') : '(none)';
  console.log('[DIAG] debug.js executing; readyState=' + document.readyState + '; loadMarks=[' + mark + ']');
  console.log('[DIAG] DOM ready, initSchoolShell defined:', typeof initSchoolShell, '| bindSidebarNavigation:', typeof bindSidebarNavigation, '| renderScheduleView:', typeof renderScheduleView);
  console.log('[DIAG] initSchoolShell ever called (window.__diagInitSchoolShellCalled):', window.__diagInitSchoolShellCalled);
  // Д3.7 (фикс гонки): если к моменту выполнения последнего скрипта (debug.js) DOM уже
  // готов, а initSchoolShell так и не вызвалась (DOMContentLoaded-слушатель school_ui.js
  // мог пропустить событие) — вызываем напрямую. Идемпотентность внутри initSchoolShell
  // защищает от двойного вызова, а флаг __diagInitSchoolShellCalled гасит ложный RACE-лог.
  function recoverInitSchoolShell() {
    if (window.__diagInitSchoolShellCalled === true || document.readyState === 'loading' || typeof initSchoolShell !== 'function') return;
    if (!document.getElementById('fileMenuBtn')) return;
    try { initSchoolShell(); } catch (_) {}
  }
  recoverInitSchoolShell();
  if (document.readyState !== 'loading' && typeof initSchoolShell === 'function' && window.__diagInitSchoolShellCalled !== true) {
    console.error('[DIAG] RACE: DOMContentLoaded already fired (readyState=' + document.readyState + ') but initSchoolShell was NEVER called => its DOMContentLoaded listener (ui/school_ui.js:583) registered too late and MISSED. This is why menu buttons have no onclick.');
  }
  console.log('[DIAG] Buttons found:', document.querySelectorAll('button').length);
  var fmb = document.getElementById('fileMenuBtn');
  console.log('[DIAG] #fileMenuBtn:', fmb ? 'found' : 'null', '| onclick:', fmb ? (typeof fmb.onclick) : 'n/a');
  var li0 = document.querySelector('.sidebar li');
  console.log('[DIAG] first .sidebar li onclick:', li0 ? (typeof li0.onclick) : 'n/a');
  var marks = window.__loadMarks || [];
  var expected = ['core_ui.js', 'dicts_classes_rooms.js', 'dicts_subjects_teachers.js', 'dicts_links.js', 'loads_section.js', 'school_ui.js', 'pair_mode_checks.js', 'schedule_grid.js', 'teacher_week.js', 'print_section.js', 'operational_section.js', 'debug.js'];
  console.log('[DIAG] files registered load marker:', marks.length, '/', expected.length, '| missing:', expected.filter(function (x) { return marks.indexOf(x) < 0; }).join(', '));
  console.log('[DIAG] window.__uiBoot.errors:', JSON.stringify(window.__uiBoot && window.__uiBoot.errors));
  console.log('[DIAG] appContainer:', !!document.getElementById('appContainer'), '| header:', !!document.querySelector('.header'), '| window.cfg:', window.cfg ? JSON.stringify(window.cfg).slice(0, 200) : String(window.cfg));
  console.log('[DIAG] deps: renderScheduleView=' + typeof renderScheduleView + ' openScheduleSection=' + typeof openScheduleSection + ' openDictsTab=' + typeof openDictsTab + ' waitForApi=' + typeof waitForApi + ' setSchoolHeaderTitle=' + typeof setSchoolHeaderTitle);
  console.log('[DIAG] scanning window init/bind/setup functions:');
  Object.getOwnPropertyNames(window).forEach(function (name) {
    if (/init|bind|setup/i.test(name)) {
      var fn = window[name];
      if (typeof fn === 'function') console.log('   [FN]', name);
    }
  });
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', function () {
      recoverInitSchoolShell();
      console.log('[DIAG] DOMContentLoaded fired (observed by debug.js); re-check: initSchoolShellCalled=' + window.__diagInitSchoolShellCalled);
    });
  }
})();