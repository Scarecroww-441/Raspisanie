window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('teacher_week.js'); console.log('[LOAD] teacher_week.js executed');
/* П4: личная неделя педагога — простой список уроков по дням (read-only). */
let __teacherWeekData = null;

function renderTeacherWeekView(data) {
  const container = document.getElementById('content');
  if (!container) return;
  __teacherWeekData = data || null;
  const tname = (data && data.teacher_name) ? data.teacher_name : 'Педагог';
  const totalLessons = data && Array.isArray(data.days) ? data.days.reduce((s, d) => s + (d.lessons ? d.lessons.length : 0), 0) : 0;
  let html = `
    <div class="page-header">
      <div>
        <h2>Неделя педагога — ${esc(tname)}</h2>
        <p class="page-subtitle">Только просмотр · дни по порядку (Пн–Пт) · сортировка по физическому слоту · стыки обеих смен с физическими номерами · недоступности помечены в дне · клик по уроку — переход к классу</p>
      </div>
      <div class="toolbar">
        <span class="badge-subj" style="font-size:13px;padding:5px 11px;">Уроков за неделю: <strong>${esc(String(totalLessons))}</strong></span>
        <button type="button" class="btn" id="teacherWeekBackBtn">← К расписанию школы</button>
      </div>
    </div>
  `;
  if (!data || !Array.isArray(data.days) || !data.days.length) {
    html += `<div class="empty-box">У педагога нет поставленных уроков на эту неделю (или метод вернул пусто).</div>`;
    container.innerHTML = html;
    const b = document.getElementById('teacherWeekBackBtn');
    if (b) b.onclick = () => { if (typeof openScheduleSection === 'function') openScheduleSection(); };
    return;
  }
  const days = data.days;
  html += `<div class="teacher-week-grid">`;
  for (const d of days) {
    const offBadge = d.whole_day_off
      ? `<span class="badge-off">Недоступен весь день</span>`
      : (d.off_slots && d.off_slots.length
        ? `<span class="badge-off">Недоступен: ${d.off_slots.map(String).join(', ')}</span>`
        : '');
    html += `<div class="teacher-week-day">
      <div class="teacher-week-day-head">
        <strong style="font-size:15px;">${esc(d.label || ('День ' + d.day))}</strong>
        <span class="teacher-week-count">${d.lessons ? d.lessons.length : 0} ур.</span>
      </div>
      ${offBadge ? `<div style="margin-bottom:8px;">${offBadge}</div>` : ''}
      <div class="teacher-week-day-body">`;
    if (!d.lessons || !d.lessons.length) {
      html += `<div class="teacher-week-empty">уроков нет</div>`;
    } else {
      html += `<table class="data-table c-w100"><tbody>`;
      for (const l of d.lessons) {
        const room = l.room_name ? `Каб. ${esc(l.room_name)}` : '—';
        const offplanTag = l.is_offplan ? ` <span class="badge-subj" title="Урок вне плана">вне плана</span>` : '';
        const overlapTag = l.overlap ? ` <span class="badge-subj" title="Один физический слот у двух смен">стык</span>` : '';
        const clsAttr = l.class_id ? ` data-jump-class-id="${Number(l.class_id)}"` : '';

        html += `<tr class="teacher-week-lesson"${clsAttr} title="Клик — перейти к классу ${esc(l.class_label || '')}">
            <td class="teacher-week-slot">${esc(String(l.slot))}.</td>
            <td class="teacher-week-subj">${esc(l.subject_name || 'Урок')}${offplanTag}${overlapTag}</td>
            <td class="teacher-week-cls">${esc(l.class_label || 'Класс')}</td>
            <td class="teacher-week-room">${room}</td>
          </tr>`;
      }
      html += `</tbody></table>`;
    }
    html += `</div></div>`;
  }
  html += `</div>`;
  container.innerHTML = html;

  const backBtn = document.getElementById('teacherWeekBackBtn');
  if (backBtn) backBtn.onclick = () => { if (typeof openScheduleSection === 'function') openScheduleSection(); };

  container.querySelectorAll('.teacher-week-lesson[data-jump-class-id]').forEach(tr => {
    tr.onclick = async () => {
      const cid = parseInt(tr.dataset.jumpClassId, 10);
      if (isNaN(cid) || !cid) return;
      if (typeof openClassInSchedule === 'function') await openClassInSchedule(cid);
    };
  });
}

window.openClassInSchedule = async function openClassInSchedule(cid) {
  cid = Number(cid);
  if (isNaN(cid) || !cid) return;
  if (typeof __schedClassId !== 'undefined') __schedClassId = null;
  if (typeof openScheduleSection === 'function') await openScheduleSection();
  if (typeof __schedClassId !== 'undefined') __schedClassId = cid;
  if (typeof __schedViewMode !== 'undefined') __schedViewMode = 'class';
  if (typeof clearSchedTransient === 'function') clearSchedTransient();
  if (typeof renderScheduleView === 'function') renderScheduleView();
  if (typeof setActiveSidebarItem === 'function') setActiveSidebarItem('schedule');
};

window.openTeacherWeekView = async function openTeacherWeekView(teacherId, teacherName) {
  if (window.__isWelcomeActive) return;
  const api = await waitForApi();
  if (!api || typeof api.get_teacher_week !== 'function') {
    const c = document.getElementById('content');
    if (c) c.innerHTML = '<div class="page-header"><h2>Неделя педагога</h2></div><div class="msg-err">Метод get_teacher_week недоступен в API. Обновите приложение.</div>';
    return;
  }
  let res;
  try { res = await api.get_teacher_week(teacherId); } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
  if (!res || res.ok === false) {
    const c = document.getElementById('content');
    if (c) c.innerHTML = '<div class="page-header"><h2>Неделя педагога</h2></div><div class="msg-err">' + esc(res && res.error ? res.error : 'Не удалось открыть неделю педагога') + '</div>';
    return;
  }
  renderTeacherWeekView(res);
};

console.log('[LOAD] teacher_week.js done');