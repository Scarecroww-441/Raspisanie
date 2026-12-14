"""Read-only payload for the «Печать» section (П6.1).

Returns a compact snapshot of the whole school schedule (classes, teachers,
rooms, subjects, loads with names, all lessons with room names, teacher off-days
and school settings) so the frontend can build the three print views
(by class / by teacher personal week / by school) without touching any data.
Only reads — no writes, no migrations of existing tables.
"""

from __future__ import annotations

import re
import webbrowser
from typing import Any, Dict, List, Optional

from backend._paths import service_tmp_dir


class PrintMixin:
    def _print_conn(self):
        from backend.db import reuse_school_conn
        return reuse_school_conn(self)

    def get_print_data(self, kind: str = "school", ref_id: Optional[int] = None, grid_id: Optional[int] = None) -> Dict[str, Any]:
        """Data-domain kind: 'class' (ref_id=class_id), 'teacher' (ref_id=teacher_id), 'school'.
        The UI print VIEW ('schedule'/'loads'/'rooms') is NOT a data kind: it only picks the
        layout on the frontend (printDocHtml). All three views render from the whole-school
        'school' payload, so the frontend always passes 'school' here (П-1 root-cause fix).
        grid_id: печать/экспорт ВЫБРАННОЙ сетки (из пульта вкладки «Печать»); None — активная."""
        allowed = {"class", "teacher", "school"}
        if kind not in allowed:
            return {"ok": False, "error": f"Неизвестный домен данных печати: {kind!r} (нужен class/teacher/school; вид 'schedule'/'loads'/'rooms' выбирает вёрстку на фронте)"}
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}

        conn, should_close = self._print_conn()
        try:
            info = (self.get_school_info() if hasattr(self, "get_school_info") else {}) or {}
            try:
                if grid_id is not None:
                    _r = conn.execute("SELECT name FROM grids WHERE id = ?", (int(grid_id),)).fetchone()
                    if _r and _r[0]:
                        info = dict(info); info["active_grid_name"] = str(_r[0]).strip()
                else:
                    _r = conn.execute(
                        "SELECT g.name FROM grids g WHERE g.id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')"
                    ).fetchone()
                    if _r and _r[0]:
                        info = dict(info); info["active_grid_name"] = str(_r[0]).strip()
            except Exception:
                pass
            classes_raw = (self.get_classes() if hasattr(self, "get_classes") else []) or []
            classes = []
            for c in classes_raw:
                grade = c.get("grade", c.get("parallel"))
                letter = c.get("letter", "")
                label = c.get("label", f"{grade}{letter or ''}")
                classes.append({
                    "id": c["id"],
                    "grade": grade,
                    "parallel": c.get("parallel", grade),
                    "letter": letter,
                    "label": label,
                    "shift": c.get("shift"),
                    # КЧ2: ФИО классрука класса — для строки под печатной сеткой «Расписание».
                    "homeroom_teacher_id": c.get("homeroom_teacher_id"),
                    "homeroom_teacher_name": c.get("homeroom_teacher_name") or "",
                })
            teachers = [
                {"id": int(r[0]), "name": r[1] or ""}
                for r in conn.execute("SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
            ] if conn else []
            rooms = [
                {"id": int(r[0]), "name": r[1] or ""}
                for r in conn.execute("SELECT id, name FROM rooms ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
            ] if conn else []
            teacher_rooms_rows = (
                conn.execute(
                    "SELECT teacher_id, room_id FROM teacher_rooms ORDER BY teacher_id ASC, room_id ASC"
                ).fetchall()
                if conn
                else []
            )
            teacher_rooms: Dict[str, list] = {}
            for tr in teacher_rooms_rows:
                teacher_rooms.setdefault(str(int(tr[0])), []).append(int(tr[1]))
            subjects = [
                {"id": int(r[0]), "name": r[1] or "", "short_name": (r[2] or "")}
                for r in conn.execute("SELECT id, name, COALESCE(short_name, '') FROM subjects ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
            ] if conn else []

            loads: List[Dict[str, Any]] = []
            if hasattr(self, "get_loads"):
                for c in classes:
                    try:
                        loads.extend(self.get_loads(int(c["id"])) or [])
                    except Exception:
                        pass

            lessons: List[Dict[str, Any]] = []
            try:
                if hasattr(self, "_ensure_lessons_schema"):
                    self._ensure_lessons_schema(conn)
                for r in conn.execute(
                    """
                    SELECT
                        ls.load_id,
                        ls.day,
                        ls.slot,
                        ls.room_id,
                        COALESCE(r.name, '') AS room_name,
                        COALESCE(ls.lesson_title, '') AS lesson_title,
                        COALESCE(ls.lesson_teacher, '') AS lesson_teacher,
                        COALESCE(ls.lesson_class_id, 0) AS lesson_class_id
                    FROM lessons ls
                    LEFT JOIN rooms r ON r.id = ls.room_id
                    WHERE ls.grid_id = COALESCE(?, (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id'))
                    ORDER BY ls.day ASC, ls.slot ASC, ls.id ASC
                    """, (grid_id,)
                ).fetchall():
                    lessons.append({
                        "load_id": (int(r[0]) if r[0] is not None else None),
                        "day": int(r[1]),
                        "slot": int(r[2]),
                        "room_id": (int(r[3]) if r[3] is not None else None),
                        "room_name": r[4] or "",
                        "lesson_title": r[5] or "",
                        "lesson_teacher": r[6] or "",
                        "lesson_class_id": int(r[7]) or 0,
                    })
            except Exception:
                lessons = []

            teacher_off: List[Dict[str, Any]] = []
            try:
                for r in conn.execute(
                    "SELECT teacher_id, day, lesson_no FROM teacher_off ORDER BY teacher_id ASC, day ASC, lesson_no ASC"
                ).fetchall():
                    teacher_off.append({"teacher_id": int(r[0]), "day": int(r[1]), "lesson_no": int(r[2])})
            except Exception:
                teacher_off = []

            return {
                "ok": True,
                "kind": kind,
                "school_info": info,
                "classes": classes,
                "teachers": teachers,
                "rooms": rooms,
                "teacher_rooms": teacher_rooms,
                "subjects": subjects,
                "loads": loads,
                "lessons": lessons,
                "teacher_off": teacher_off,
            }
        finally:
            if should_close and conn:
                conn.close()

    def open_printable_html(self, html: str) -> Dict[str, Any]:
        """П-1: гарантированно открыть печатную форму расписания в системном
        браузере (Ctrl+P -> печать или «Сохранить как PDF»), когда window.print()
        в webview недоступен/молча ничего не делает. Ноль новых зависимостей
        (stdlib webbrowser + temp-файл в writable-папке рядом с приложением)."""
        try:
            if not html or not str(html).strip():
                return {"ok": False, "error": "Печатная форма пуста — нечего открывать."}
            f = service_tmp_dir() / "print_form.html"
            f.write_text(str(html), encoding="utf-8")
            webbrowser.open(f.as_uri())
            return {"ok": True, "path": str(f)}
        except Exception as e:
            return {"ok": False, "error": f"Не удалось открыть форму в браузере: {type(e).__name__}: {e}"}


# Э2: единая функция сокращения предметов для печати/экспорта — единственная точка
# правды словаря сокращений на Python (зеркало ui/print_section.js printSubjectShort).
# export_xlsx импортирует `print_subject_short`, НЕ копируя словарь.
PRINT_SUBJECT_SHORT: Dict[str, str] = {
    "математика": "Матема.", "русский язык": "Рус.яз.", "русский": "Рус.яз.",
    "английский язык": "Анг.яз.", "английский": "Анг.яз.", "англ. яз.": "Анг.яз.",
    "физкультура": "Физ-ра", "физическая культура": "Физ-ра",
    "литература": "Литер.", "биология": "Биол.", "география": "Геогр.",
    "информатика": "Информ.", "обществознание": "Обществ.", "история": "История",
}

_ABBREV_RE = re.compile(r"^[А-ЯЁA-Z0-9]+$")


def print_subject_short(name: object) -> str:
    """Сократить предмет: словарь → аббревиатура/короткое как есть → первые 7 + точка."""
    raw = str(name or "").strip()
    if not raw:
        return "Урок"
    low = raw.lower()
    if low in PRINT_SUBJECT_SHORT:
        return PRINT_SUBJECT_SHORT[low]
    if len(raw) <= 8 and _ABBREV_RE.match(raw):
        return raw
    if len(raw) > 7:
        return raw[:7] + "."
    return raw