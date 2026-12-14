"""Python side of the webview API.

This module exposes methods called from JavaScript to query and modify data
in the currently opened school SQLite database.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Dict, List, Optional

from backend.app_state import load_state, save_state, load_grid_undo, save_grid_undo, clear_grid_undo, load_grid_copy, save_grid_copy, clear_grid_copy, load_ui_prefs, save_ui_pref
from backend.class_flow import ALPHABET, _err, build_classes, parse_grades, parse_letters, parse_room_names
from backend.db import DBConnection, init_db, read_school_settings
from backend.links_api import LinksApiMixin
from backend.school_files_api import SchoolFilesMixin
from backend.api_plan import PlanMixin
from backend.api_loads import LoadsMixin
from backend.api_schedule import ScheduleMixin
from backend.api_print import PrintMixin
from backend.api_grids import GridsMixin
from backend.export_xlsx import ExportMixin
from backend.autofill import AutofillMixin
from backend.solver import SolverMixin
from backend.api_operational import OperationalMixin

class Backend(SchoolFilesMixin, LinksApiMixin, PlanMixin, LoadsMixin, ScheduleMixin, PrintMixin, GridsMixin, ExportMixin, AutofillMixin, SolverMixin, OperationalMixin):
    def __init__(self):
        self.current_school_path: Optional[str] = None

    def _require_school_conn(self) -> DBConnection:
        if not self.current_school_path:
            raise RuntimeError("Файл школы не открыт")
        conn = DBConnection(self.current_school_path)
        if conn.conn is not None:
            init_db(conn.conn)
        return conn

    def get_school_name(self) -> str:
        """Read school name from settings table."""
        if not self.current_school_path:
            return "Порядок"
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            try:
                row = cur.execute(
                    "SELECT value FROM settings WHERE key = ?",
                    ("school_name",),
                ).fetchone()
                if row and row[0]:
                    return str(row[0])
            except sqlite3.OperationalError:
                pass
        return "Порядок"

    # У13: состояние «скрыть индикатор конфликтов у классов» переживает перезапуск.
    # Храним в app_state.json ключом ui_prefs (не в БД школы — это настройка интерфейса).
    def get_ui_prefs(self) -> Dict:
        try:
            return {"ok": True, "prefs": load_ui_prefs()}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def set_ui_pref(self, key, value) -> Dict:
        try:
            save_ui_pref(str(key) if key is not None else "", str(value) if value is not None else "")
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    # Ф3: последний пакет отмены решателя переживает перезапуск. Хранится в app_state.json
    # по пути школы. snapshot = строки уроков «до» применения (источник правды — БД).
    def save_grid_undo(self, snapshot) -> Dict:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            save_grid_undo(self.current_school_path, snapshot)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def get_grid_undo(self) -> Dict:
        if not self.current_school_path:
            return {"ok": True, "snapshot": None}
        try:
            snap = load_grid_undo(self.current_school_path)
            return {"ok": True, "snapshot": snap if isinstance(snap, list) else None}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def clear_grid_undo(self) -> Dict:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            clear_grid_undo(self.current_school_path)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def get_classes(self) -> List[Dict]:
        """Return all classes sorted by grade (parallel), then letter."""
        if not self.current_school_path:
            return []
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            rows = cur.execute(
                """
                SELECT c.id, c.grade AS parallel, c.letter, c.shift, c.size, c.homeroom_room_id, c.max_lessons_per_day,
                       c.max_lessons_1, c.max_lessons_2,
                       c.homeroom_teacher_id, COALESCE(t.name, '') AS homeroom_teacher_name
                FROM classes c
                LEFT JOIN teachers t ON t.id = c.homeroom_teacher_id
                ORDER BY c.grade ASC, c.letter ASC
                """
            ).fetchall()
            return [
                {
                    "id": row[0],
                    "parallel": row[1],
                    "letter": row[2],
                    "shift": row[3],
                    "size": row[4],
                    "homeroom_room_id": row[5],
                    "max_lessons_per_day": row[6] if row[6] is not None else None,
                    # КЛ1: максимум уроков в день по сменам (массово по параллели, индивидуально в карточке).
                    "max_lessons_1": row[7] if row[7] is not None else None,
                    "max_lessons_2": row[8] if row[8] is not None else None,
                    # КЧ1: классный руководитель класса (единственное место истины).
                    "homeroom_teacher_id": row[9] if row[9] is not None else None,
                    "homeroom_teacher_name": row[10] or "",
                }
                for row in rows
            ]

    def add_class(self, grade, letter, shift=None, size="standard", homeroom_room_id=None, max_lessons_per_day=None, homeroom_teacher_id=None,
                 max_lessons_1=None, max_lessons_2=None):
        """Add a new class and return its id. КЛ1: per-shift daily caps (max_lessons_1/2) optional."""
        try:
            grade = int(grade)
        except (TypeError, ValueError):
            raise ValueError("Параллель должна быть целым числом")
        if grade < 1:
            raise ValueError("Параллель должна быть 1 или больше")

        letter = (letter or "").strip().upper()
        if len(letter) != 1 or letter not in ALPHABET:
            raise ValueError(
                f"Буква класса должна быть одной русской буквой (а не {letter})"
            )

        if shift in ("", None):
            shift = None
        else:
            try:
                shift = int(shift)
            except (TypeError, ValueError):
                raise ValueError("Смена должна быть 1, 2 или пустой")
        if shift not in (None, 1, 2):
            raise ValueError("Смена должна быть 1, 2 или пустой")

        def _norm_cap(v):
            if v in ("", None):
                return None
            try:
                n = int(v)
            except (TypeError, ValueError):
                raise ValueError("Максимум уроков в день должен быть числом или пустым")
            if n < 1:
                raise ValueError("Максимум уроков в день должен быть больше 0")
            if n > 12:
                raise ValueError("Максимум уроков в день не может быть больше 12")
            return n

        max_lessons = _norm_cap(max_lessons_per_day)
        ml1 = _norm_cap(max_lessons_1)
        ml2 = _norm_cap(max_lessons_2)

        hr_tid = self._norm_teacher_id(homeroom_teacher_id)

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO classes (grade, letter, shift, size, homeroom_room_id, max_lessons_per_day, max_lessons_1, max_lessons_2, homeroom_teacher_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (grade, letter, shift, size, homeroom_room_id, max_lessons, ml1, ml2, hr_tid),
            )
            conn.commit()
            return cur.lastrowid

    def create_classes(
        self,
        items: list,
        shift: Optional[int] = None,
        size: str = "standard",
        homeroom_room_id: Optional[int] = None,
        max_lessons_per_day: Optional[int] = None,
    ) -> Dict:
        """Create multiple classes from pairs of (grade, letter), skipping existing/duplicates."""
        if not isinstance(items, (list, tuple)):
            raise ValueError("Список классов должен быть списком или кортежем")

        if shift in ("", None):
            shift = None
        else:
            try:
                shift = int(shift)
            except (TypeError, ValueError):
                raise ValueError("Смена должна быть 1, 2 или пустой")
        if shift not in (None, 1, 2):
            raise ValueError("Смена должна быть 1, 2 или пустой")

        normalized_pairs: list[tuple[int, str]] = []
        seen_in_batch: set[tuple[int, str]] = set()

        for pair in items:
            if not isinstance(pair, (list, tuple)) or len(pair) != 2:
                raise ValueError(f"Некорректная пара класс/буква: {pair!r}")

            raw_grade, raw_letter = pair
            try:
                grade = int(raw_grade)
            except (TypeError, ValueError):
                raise ValueError("Параллель должна быть целым числом")
            if grade < 1:
                raise ValueError("Параллель должна быть 1 или больше")

            letter = (raw_letter or "").strip().upper()
            if len(letter) != 1 or letter not in ALPHABET:
                raise ValueError(
                    f"Буква класса должна быть одной русской буквой (а не {letter})"
                )

            key = (grade, letter)
            if key not in seen_in_batch:
                seen_in_batch.add(key)
                normalized_pairs.append(key)

        created_ids: list[int] = []
        skipped_count = 0

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            existing_rows = cur.execute("SELECT grade, letter FROM classes").fetchall()
            existing_set = {(int(r[0]), str(r[1]).strip().upper()) for r in existing_rows}

            for grade, letter in normalized_pairs:
                if (grade, letter) in existing_set:
                    skipped_count += 1
                    continue

                cur.execute(
                    """
                    INSERT INTO classes (grade, letter, shift, size, homeroom_room_id, max_lessons_per_day, homeroom_teacher_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (grade, letter, shift, size, homeroom_room_id, max_lessons_per_day, None),
                )
                if cur.lastrowid is not None:
                    created_ids.append(int(cur.lastrowid))
                existing_set.add((grade, letter))

        return {
            "created_count": len(created_ids),
            "skipped_count": skipped_count,
            "ids": created_ids,
        }

    def delete_class(self, class_id: int) -> None:
        """Delete a class by id."""
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM classes WHERE id = ?", (int(class_id),))

    def parse_class_input(self, grades_text, letters_text, ignore_text=""):
        """Parse batch class input against existing classes in DB.

        Всегда возвращает dict с ключами valid/skipped_existing/duplicates_in_input/errors:
        пустой ввод, кривые параллели/буквы и дубли отдаются списком ошибок (по-человечески),
        а не null, чтобы UI не падал с TypeError.
        """
        grades_text = grades_text if isinstance(grades_text, str) else ""
        letters_text = letters_text if isinstance(letters_text, str) else ""
        ignore_text = ignore_text if isinstance(ignore_text, str) else ""

        existing: list[tuple] = []
        if self.current_school_path:
            with self._require_school_conn() as conn:
                cur = conn.cursor()
                cur.execute("SELECT grade, letter FROM classes")
                existing = [(r[0], r[1]) for r in cur.fetchall()]

        g = parse_grades(grades_text)
        l = parse_letters(letters_text, ignore_text)
        if not g["grades"] and not g["errors"]:
            g["errors"].append(_err("параллели", "Укажите параллели (например: 5-9 или 10,11)"))
        if not l["letters"] and not l["errors"]:
            l["errors"].append(_err("буквы", "Укажите буквы классов (например: А-Ж или Б,В)"))
        if g["errors"] or l["errors"]:
            return {
                "valid": [],
                "skipped_existing": [],
                "duplicates_in_input": [],
                "errors": g["errors"] + l["errors"],
                "summary": "Есть ошибки, создавать нечего",
            }
        result = build_classes(g["grades"], l["letters"], existing)
        if not isinstance(result, dict):
            return {
                "valid": [],
                "skipped_existing": [],
                "duplicates_in_input": [],
                "errors": [],
                "summary": "Нет данных для создания",
            }
        return result

    def get_last_section(self) -> str:
        """Return the last section viewed, or 'dicts' as default."""
        state_dict = load_state()
        if isinstance(state_dict, dict):
            window_state = state_dict.get("window")
            if isinstance(window_state, dict):
                last = window_state.get("last_section")
                if isinstance(last, str) and last:
                    return last
        return "dicts"

    def set_last_section(self, section: str) -> None:
        """Remember which section was last opened."""
        allowed = {
            "dicts": "dicts",
            "loads": "loads",
            "schedule": "schedule",
            "tests": "tests",
            "print": "print",
            "operational": "operational",
        }
        if section not in allowed:
            raise ValueError(
                f"Unknown section: {section!r} (must be one of {list(allowed.keys())})"
            )
        state_dict = load_state()
        if not isinstance(state_dict, dict):
            state_dict = {}
        current_window = state_dict.get("window")
        if not isinstance(current_window, dict):
            current_window = {}
        current_window["last_section"] = section
        state_dict["window"] = current_window
        save_state(state_dict)

    def _normalize_shift(self, shift, default: int = 1) -> int:
        if shift in ("", None):
            val = default
        else:
            try:
                val = int(shift)
            except (TypeError, ValueError):
                raise ValueError("Смена должна быть 1 или 2")
        if val not in (1, 2):
            raise ValueError("Смена должна быть 1 или 2")
        return val

    def _norm_teacher_id(self, teacher_id) -> Optional[int]:
        """КЧ1: нормализует id педагога (пусто/''/null → None)."""
        if teacher_id in (None, "", "null", "undefined"):
            return None
        try:
            return int(teacher_id)
        except (TypeError, ValueError):
            return None

    def _refresh_homeroom_lessons(self, conn: sqlite3.Connection, class_id: int) -> None:
        """КЧ1: при смене классрука переписывает денормализованный lesson_teacher у
        уже поставленных уроков нагрузок «класс.рук.» этого класса (уроки остаются на месте)."""
        try:
            conn.execute(
                """
                UPDATE lessons
                SET lesson_teacher = COALESCE(
                    (SELECT t.name FROM teachers t
                     JOIN classes c ON c.homeroom_teacher_id = t.id
                     WHERE c.id = ?),
                    ''
                )
                WHERE load_id IN (
                    SELECT l.id FROM loads l
                    WHERE l.class_id = ? AND COALESCE(l.teacher_is_homeroom, 0) = 1
                )
                """,
                (class_id, class_id),
            )
        except sqlite3.OperationalError:
            # колонки teacher_is_homeroom / homeroom_teacher_id могут отсутствовать в старом файле — молча нет.
            pass

    def _apply_homeroom_to_classes(self, conn: sqlite3.Connection, teacher_id, class_ids) -> None:
        """КЧ1/КЧ3: единовременно проставить классрука teacher_id перечисленным классам
        (сняв его с остальных классов, где он был классруком), и обновить денормализованный lesson_teacher."""
        tid = int(teacher_id)
        ids = [int(x) for x in class_ids if x is not None]
        cur = conn.cursor()
        prev = [int(r[0]) for r in cur.execute("SELECT id FROM classes WHERE homeroom_teacher_id = ?", (tid,)).fetchall()]
        if ids:
            conn.execute(
                f"UPDATE classes SET homeroom_teacher_id = ? WHERE id IN ({','.join('?' for _ in ids)})",
                [tid] + ids,
            )
        conn.execute(
            f"UPDATE classes SET homeroom_teacher_id = NULL WHERE homeroom_teacher_id = ?{(' AND id NOT IN (' + ','.join('?' for _ in ids) + ')') if ids else ''}",
            [tid] + (ids if ids else []),
        )
        for cid in set(prev + ids):
            self._refresh_homeroom_lessons(conn, cid)

    def set_homeroom_classes(self, teacher_id, class_ids) -> Dict:
        """КЧ3: «классный руководитель классов» — закрепление классов за педагогом (карточка Педагога),
        по дизайну как закрепление кабинетов/предметов: какая отмечена — та его классрук."""
        try:
            tid = int(teacher_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "ID педагога должен быть целым числом"}
        if class_ids is None:
            class_ids = []
        try:
            ids = [int(x) for x in class_ids if x is not None]
        except (TypeError, ValueError):
            return {"ok": False, "error": "ID классов должны быть целыми числами"}

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            if ids:
                existing = {int(r[0]) for r in cur.execute(
                    f"SELECT id FROM classes WHERE id IN ({','.join('?' for _ in ids)})", ids
                ).fetchall()}
                unknown = [i for i in ids if i not in existing]
                if unknown:
                    return {"ok": False, "error": "Классы не найдены в справочнике"}
            self._apply_homeroom_to_classes(conn, tid, ids)
            conn.commit()
            labels = [f"{r[0]}{r[1] or ''}" for r in cur.execute(
                "SELECT grade, letter FROM classes WHERE homeroom_teacher_id = ? ORDER BY grade ASC, letter ASC", (tid,)
            ).fetchall()]
            return {
                "ok": True,
                "teacher_id": tid,
                "homeroom_class_ids": ids,
                "homeroom_classes": labels,
                "homeroom_teacher_name": (cur.execute("SELECT name FROM teachers WHERE id = ?", (tid,)).fetchone() or [""])[0],
            }

    def set_class_homeroom_teacher(self, class_id, teacher_id) -> Dict:
        """КЧ1: сменить классного руководителя класса. Единственное место записи.
        Классрук меняется → все нагрузки «класс.рук.» класса автоматически переезжают
        на нового педагога (резолв динамический), уроки в сетке остаются, проверки пересчитываются."""
        try:
            cid = int(class_id)
        except (TypeError, ValueError):
            raise ValueError("ID класса должен быть целым числом")
        tid = self._norm_teacher_id(teacher_id)

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            if tid is not None:
                row = cur.execute("SELECT id FROM teachers WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return {"ok": False, "error": "Такого педагога нет в справочнике"}
            cur.execute(
                "UPDATE classes SET homeroom_teacher_id = ? WHERE id = ?",
                (tid, cid),
            )
            self._refresh_homeroom_lessons(conn, cid)
            conn.commit()
            tname = ""
            if tid is not None:
                trow = cur.execute("SELECT name FROM teachers WHERE id = ?", (tid,)).fetchone()
                tname = trow[0] if trow else ""
            return {
                "ok": True,
                "class_id": cid,
                "homeroom_teacher_id": tid,
                "homeroom_teacher_name": tname,
            }

    def update_class(
        self,
        class_id: int,
        grade: int,
        letter: str,
        shift=None,
        size: str = "standard",
        homeroom_room_id=None,
        max_lessons_per_day=None,
        homeroom_teacher_id=None,
        max_lessons_1=None,
        max_lessons_2=None,
    ) -> None:
        """Update an existing class by id. КЛ1: per-shift daily caps max_lessons_1/2 optional."""
        try:
            cid = int(class_id)
            grade_int = int(grade)
        except (TypeError, ValueError):
            raise ValueError("ID класса и параллель должны быть целыми числами")
        if grade_int < 1:
            raise ValueError("Параллель должна быть 1 или больше")

        letter_norm = (letter or "").strip().upper()
        if len(letter_norm) != 1 or letter_norm not in ALPHABET:
            raise ValueError(
                f"Буква класса должна быть одной русской буквой (а не {letter_norm})"
            )

        shift_norm = self._normalize_shift(shift)
        size_norm = (size or "standard").strip() or "standard"
        room_norm = None if homeroom_room_id in ("", None) else homeroom_room_id
        hr_tid = self._norm_teacher_id(homeroom_teacher_id)

        def _norm_cap(v):
            if v in ("", None):
                return None
            try:
                n = int(v)
            except (TypeError, ValueError):
                raise ValueError("Максимум уроков в день должен быть числом или пустым")
            if n < 1:
                raise ValueError("Максимум уроков в день должен быть больше 0")
            if n > 12:
                raise ValueError("Максимум уроков в день не может быть больше 12")
            return n

        max_lessons_norm = _norm_cap(max_lessons_per_day)
        ml1 = _norm_cap(max_lessons_1)
        ml2 = _norm_cap(max_lessons_2)

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE classes
                SET grade = ?, letter = ?, shift = ?, size = ?, homeroom_room_id = ?, max_lessons_per_day = ?, max_lessons_1 = ?, max_lessons_2 = ?, homeroom_teacher_id = ?
                WHERE id = ?
                """,
                (grade_int, letter_norm, shift_norm, size_norm, room_norm, max_lessons_norm, ml1, ml2, hr_tid, cid),
            )
            self._refresh_homeroom_lessons(conn, cid)

    def update_grade_classes(
        self,
        grade: int,
        shift=None,
        update_shift: bool = True,
        size: str = "standard",
        update_size: bool = False,
        homeroom_room_id=None,
        update_homeroom: bool = False,
        homeroom_teacher_id=None,
        update_homeroom_teacher: bool = False,
        max_lessons_1=None,
        update_max_lessons_1: bool = False,
        max_lessons_2=None,
        update_max_lessons_2: bool = False,
    ) -> int:
        """Bulk-update selected fields for all classes in a given grade (parallel). КЛ1: массовые лимиты дня по сменам."""
        try:
            grade_int = int(grade)
        except (TypeError, ValueError):
            raise ValueError("Параллель должна быть целым числом")

        def _norm_cap(v):
            if v in ("", None):
                return None
            try:
                n = int(v)
            except (TypeError, ValueError):
                raise ValueError("Максимум уроков в день должен быть числом или пустым")
            if n < 1:
                raise ValueError("Максимум уроков в день должен быть больше 0")
            if n > 12:
                raise ValueError("Максимум уроков в день не может быть больше 12")
            return n

        assignments: list[str] = []
        params: list = []

        if update_shift:
            assignments.append("shift = ?")
            params.append(self._normalize_shift(shift))

        if update_size:
            size_norm = (size or "standard").strip() or "standard"
            assignments.append("size = ?")
            params.append(size_norm)

        if update_homeroom:
            room_norm = None if homeroom_room_id in ("", None) else homeroom_room_id
            assignments.append("homeroom_room_id = ?")
            params.append(room_norm)

        # КЧ1: массовая смена классрука всей параллели.
        if update_homeroom_teacher:
            hr_tid = self._norm_teacher_id(homeroom_teacher_id)
            assignments.append("homeroom_teacher_id = ?")
            params.append(hr_tid)

        # КЛ1: массовый лимит уроков в день по сменам (каждый применяется ко всей параллели).
        if update_max_lessons_1:
            assignments.append("max_lessons_1 = ?")
            params.append(_norm_cap(max_lessons_1))
        if update_max_lessons_2:
            assignments.append("max_lessons_2 = ?")
            params.append(_norm_cap(max_lessons_2))

        if not assignments:
            return 0

        params.append(grade_int)
        sql = f"UPDATE classes SET {', '.join(assignments)} WHERE grade = ?"

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute(sql, params)
            if update_homeroom_teacher:
                for cid in (r[0] for r in cur.execute("SELECT id FROM classes WHERE grade = ?", (grade_int,)).fetchall()):
                    self._refresh_homeroom_lessons(conn, int(cid))
            return int(cur.rowcount or 0)

    _VALID_ROOM_CAPACITIES = {"small", "standard", "big"}

    def _normalize_room_capacity(self, capacity: Optional[str]) -> str:
        val = (capacity or "standard").strip().lower()
        mapping = {
            "малый": "small",
            "small": "small",
            "стандарт": "standard",
            "стандартный": "standard",
            "standard": "standard",
            "большой": "big",
            "big": "big",
        }
        norm = mapping.get(val, val)
        if norm not in self._VALID_ROOM_CAPACITIES:
            raise ValueError("Вместимость должна быть: малый, стандарт или большой")
        return norm

    def get_relations_overview(self) -> Dict:
        """Read-only overview of all existing links across dictionaries."""
        if not self.current_school_path:
            return {
                "class_homerooms": [],
                "teacher_rooms": [],
                "teacher_subjects": [],
                "teacher_off": [],
                "subject_plan": [],
            }
        with self._require_school_conn() as conn:
            cur = conn.cursor()

            rooms_map = {
                str(r[0]): r[1]
                for r in cur.execute("SELECT id, name FROM rooms").fetchall()
            }
            class_rows = cur.execute(
                """
                SELECT id, grade, letter, shift, homeroom_room_id
                FROM classes
                WHERE homeroom_room_id IS NOT NULL AND TRIM(homeroom_room_id) != ''
                ORDER BY grade ASC, letter ASC
                """
            ).fetchall()
            class_homerooms = []
            for cid, grade, letter, shift, raw_room in class_rows:
                raw_str = str(raw_room).strip()
                room_label = rooms_map.get(raw_str, raw_str)
                class_homerooms.append(
                    {
                        "class_id": cid,
                        "class_label": f"{grade}{letter}",
                        "shift": shift or 1,
                        "room_label": room_label,
                    }
                )

            tr_rows = cur.execute(
                """
                SELECT t.id, t.name, r.id, r.name
                FROM teacher_rooms tr
                JOIN teachers t ON t.id = tr.teacher_id
                JOIN rooms r ON r.id = tr.room_id
                ORDER BY t.name COLLATE NOCASE ASC, r.name COLLATE NOCASE ASC
                """
            ).fetchall()
            tr_grouped: Dict[int, Dict] = {}
            for tid, tname, rid, rname in tr_rows:
                entry = tr_grouped.setdefault(
                    tid,
                    {
                        "teacher_id": tid,
                        "teacher_name": tname,
                        "rooms": [],
                        "room_items": [],
                    },
                )
                entry["rooms"].append(rname)
                entry["room_items"].append({"id": rid, "name": rname})

            ts_rows = cur.execute(
                """
                SELECT t.id, t.name, s.id, s.name, s.short_name
                FROM teacher_subjects ts
                JOIN teachers t ON t.id = ts.teacher_id
                JOIN subjects s ON s.id = ts.subject_id
                ORDER BY t.name COLLATE NOCASE ASC, s.name COLLATE NOCASE ASC
                """
            ).fetchall()
            ts_grouped: Dict[int, Dict] = {}
            for tid, tname, sid, sname, sshort in ts_rows:
                display_name = sshort or sname
                entry = ts_grouped.setdefault(
                    tid,
                    {
                        "teacher_id": tid,
                        "teacher_name": tname,
                        "subjects": [],
                        "subject_items": [],
                    },
                )
                entry["subjects"].append(display_name)
                entry["subject_items"].append({"id": sid, "name": display_name})

            off_rows = cur.execute(
                """
                SELECT t.id, t.name, o.day, o.lesson_no
                FROM teacher_off o
                JOIN teachers t ON t.id = o.teacher_id
                ORDER BY t.name COLLATE NOCASE ASC, o.day ASC, o.lesson_no ASC
                """
            ).fetchall()
            off_grouped: Dict[int, Dict] = {}
            for tid, tname, day, lesson_no in off_rows:
                entry = off_grouped.setdefault(
                    tid, {"teacher_id": tid, "teacher_name": tname, "slots": []}
                )
                entry["slots"].append({"day": str(day), "lesson_no": int(lesson_no)})

            plan_rows = cur.execute(
                """
                SELECT s.id, s.name, s.short_name, p.grade, p.hours_per_week, p.has_groups
                FROM plan p
                JOIN subjects s ON s.id = p.subject_id
                ORDER BY s.name COLLATE NOCASE ASC, p.grade ASC
                """
            ).fetchall()
            plan_grouped: Dict[int, Dict] = {}
            for sid, sname, sshort, grade, hours, has_groups in plan_rows:
                entry = plan_grouped.setdefault(
                    sid, {"subject_id": sid, "subject_name": sshort or sname, "grades": []}
                )
                grp_mark = ", подгр." if str(has_groups or "no") == "yes" else ""
                entry["grades"].append(f"{grade} кл. ({hours} ч.{grp_mark})")

        return {
            "class_homerooms": class_homerooms,
            "teacher_rooms": list(tr_grouped.values()),
            "teacher_subjects": list(ts_grouped.values()),
            "teacher_off": list(off_grouped.values()),
            "subject_plan": list(plan_grouped.values()),
        }

    def _ensure_room_extra_columns(self, cur: sqlite3.Cursor) -> None:
        cols = {row[1] for row in cur.execute("PRAGMA table_info(rooms)").fetchall()}
        if not cols:
            return
        if "specialization" not in cols:
            cur.execute("ALTER TABLE rooms ADD COLUMN specialization TEXT")
        if "physical_group" not in cols:
            cur.execute("ALTER TABLE rooms ADD COLUMN physical_group TEXT")
        if "note" not in cols:
            cur.execute("ALTER TABLE rooms ADD COLUMN note TEXT")

    def get_rooms(self) -> List[Dict]:
        """Return all rooms ordered by name, including teachers assigned via teacher_rooms."""
        if not self.current_school_path:
            return []
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            try:
                self._ensure_room_extra_columns(cur)
                rows = cur.execute(
                    """
                    SELECT id, name, capacity,
                           COALESCE(specialization, subject_profile) AS specialization,
                           physical_group,
                           COALESCE(note, notes) AS note,
                           subject_profile
                    FROM rooms
                    ORDER BY name COLLATE NOCASE ASC, id ASC
                    """
                ).fetchall()
            except sqlite3.OperationalError:
                return []

            tr_rows = cur.execute(
                """
                SELECT tr.room_id, t.id, t.name
                FROM teacher_rooms tr
                JOIN teachers t ON t.id = tr.teacher_id
                ORDER BY t.name COLLATE NOCASE ASC
                """
            ).fetchall()

        teachers_by_room: Dict[int, list] = {}
        for rid, tid, tname in tr_rows:
            teachers_by_room.setdefault(rid, []).append({"id": tid, "name": tname})

        return [
            {
                "id": row[0],
                "name": row[1],
                "capacity": row[2] or "standard",
                "specialization": row[3] or "",
                "subject_profile": row[3] or "",
                "physical_group": row[4] or "",
                "note": row[5] or "",
                "notes": row[5] or "",
                "assigned_teachers": teachers_by_room.get(row[0], []),
            }
            for row in rows
        ]

    def add_room(
        self,
        name: str,
        capacity: str = "standard",
        specialization: Optional[str] = None,
        physical_group: Optional[str] = None,
        note: Optional[str] = None,
    ) -> int:
        """Create a new room and return its id."""
        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите номер или название кабинета")

        cap_norm = self._normalize_room_capacity(capacity)
        spec_norm = (specialization or "").strip() or None
        phys_norm = (physical_group or "").strip() or None
        note_norm = (note or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            self._ensure_room_extra_columns(cur)
            existing = {
                str(r[0]).strip().lower()
                for r in cur.execute("SELECT name FROM rooms").fetchall()
            }
            if clean_name.lower() in existing:
                raise ValueError(f"Кабинет {clean_name} уже есть")
            cur.execute(
                """
                INSERT INTO rooms (name, capacity, specialization, subject_profile, physical_group, note, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (clean_name, cap_norm, spec_norm, spec_norm, phys_norm, note_norm, note_norm),
            )
            conn.commit()
            return int(cur.lastrowid)

    def update_room(
        self,
        room_id: int,
        name: str,
        capacity: str = "standard",
        specialization: Optional[str] = None,
        physical_group: Optional[str] = None,
        note: Optional[str] = None,
    ) -> None:
        """Update an existing room by id."""
        try:
            rid = int(room_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID кабинета")

        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите номер или название кабинета")

        cap_norm = self._normalize_room_capacity(capacity)
        spec_norm = (specialization or "").strip() or None
        phys_norm = (physical_group or "").strip() or None
        note_norm = (note or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            self._ensure_room_extra_columns(cur)
            cur.execute(
                """
                UPDATE rooms
                SET name = ?, capacity = ?, specialization = ?, subject_profile = ?,
                    physical_group = ?, note = ?, notes = ?
                WHERE id = ?
                """,
                (clean_name, cap_norm, spec_norm, spec_norm, phys_norm, note_norm, note_norm, rid),
            )

    def delete_room(self, room_id: int) -> None:
        """Delete a room by id."""
        try:
            rid = int(room_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID кабинета")

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM rooms WHERE id = ?", (rid,))

    def parse_room_range(self, text: str) -> Dict:
        """Parse batch room-name input against existing room names in DB."""
        existing: set[str] = set()
        if self.current_school_path:
            with self._require_school_conn() as conn:
                for row in conn.execute("SELECT name FROM rooms").fetchall():
                    existing.add(str(row[0]).strip().lower())

        p = parse_room_names(text)
        if p["errors"]:
            return {
                "valid": [],
                "skipped_existing": [],
                "duplicates_in_input": [],
                "errors": p["errors"],
                "summary": "Есть ошибки, создавать нечего",
            }

        valid: list[str] = []
        skipped: list[str] = []
        dups: list[str] = []
        all_names: list[str] = []
        seen: set[str] = set()
        for raw in p["names"]:
            norm = raw.strip().lower()
            if not norm:
                continue
            if norm in seen:
                dups.append(raw)
                continue
            seen.add(norm)
            all_names.append(raw.strip())
            if norm in existing:
                skipped.append(raw)
                continue
            valid.append(raw.strip())

        if skipped:
            summary = (
                f"Создадутся {len(valid)}. "
                f"Уже есть, пропущены: {len(skipped)} ({', '.join(skipped)})."
            )
        else:
            summary = f"Создадутся {len(valid)}. Уже есть, пропущены: 0."

        return {
            "valid": valid,
            "skipped_existing": skipped,
            "duplicates_in_input": dups,
            "all_names": all_names,
            "errors": [],
            "summary": summary,
        }

    def create_rooms(self, names) -> Dict:
        """Create multiple rooms from a list of names, skipping existing/duplicates."""
        if not isinstance(names, (list, tuple)):
            raise ValueError("Список кабинетов должен быть списком или кортежем")

        created_ids: list[int] = []
        skipped_count = 0

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            self._ensure_room_extra_columns(cur)
            existing = {
                str(r[0]).strip().lower() for r in cur.execute("SELECT name FROM rooms").fetchall()
            }
            seen: set[str] = set()
            for raw in names:
                name = (str(raw) if raw is not None else "").strip()
                if not name:
                    continue
                norm = name.lower()
                if norm in seen or norm in existing:
                    skipped_count += 1
                    continue
                seen.add(norm)
                cur.execute(
                    """
                    INSERT INTO rooms (name, capacity, specialization, subject_profile, physical_group, note, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (name, "standard", None, None, None, None, None),
                )
                if cur.lastrowid is not None:
                    created_ids.append(int(cur.lastrowid))
                existing.add(norm)
            conn.commit()

        return {"created_count": len(created_ids), "skipped_count": skipped_count, "ids": created_ids}

    _DEFAULT_SCHOOL_DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб"]
    _DEFAULT_LESSONS_PER_DAY = 8

    def get_schedule_grid_meta(self) -> Dict:
        """Return school schedule grid settings from the active school file."""
        if not self.current_school_path:
            return {
                "school_days": ["Пн", "Вт", "Ср", "Чт", "Пт"],
                "lessons_per_day": 8,
                "max_lessons_1": 8,
                "max_lessons_2": 0,
                "shift2_start": None,
                "has_shift2": False,
            }

        with self._require_school_conn() as conn:
            init_db(conn)
            cur = conn.cursor()
            info = read_school_settings(conn)

            # Поддержка старого ключа lessons_per_day, если max_lessons_1 не задан явно
            raw_map = dict(
                cur.execute(
                    "SELECT key, value FROM settings WHERE key IN ('max_lessons_1', 'max_lessons', 'lessons_per_day')"
                ).fetchall()
            )
            max_l1 = int(info.get("max_lessons_1") or 8)
            if not raw_map.get("max_lessons_1") and not raw_map.get("max_lessons") and raw_map.get("lessons_per_day"):
                try:
                    legacy_lpd = int(raw_map["lessons_per_day"])
                    if 1 <= legacy_lpd <= 12:
                        max_l1 = legacy_lpd
                except (TypeError, ValueError):
                    pass

        max_l2 = int(info.get("max_lessons_2") or 0)
        shift2_start = info.get("shift2_start")
        has_shift2 = max_l2 > 0 and shift2_start is not None
        days = list(info.get("study_days") or ["Пн", "Вт", "Ср", "Чт", "Пт"])

        return {
            "school_days": days,
            "lessons_per_day": max_l1,
            "max_lessons_1": max_l1,
            "max_lessons_2": max_l2,
            "shift2_start": shift2_start,
            "has_shift2": has_shift2,
        }

    def get_subjects_brief(self) -> List[Dict]:
        """Return subjects list (id, name, short_name, color) for teacher linking."""
        if not self.current_school_path:
            return []
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            rows = cur.execute(
                "SELECT id, name, short_name, color FROM subjects ORDER BY name COLLATE NOCASE ASC, id ASC"
            ).fetchall()
            return [
                {
                    "id": r[0],
                    "name": r[1],
                    "short_name": r[2] or "",
                    "color": r[3] or "",
                }
                for r in rows
            ]

    def get_subjects(self) -> List[Dict]:
        """Return all subjects with their grade-level curriculum entries from plan."""
        if not self.current_school_path:
            return []
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            subj_rows = cur.execute(
                """
                SELECT id, name, short_name, color
                FROM subjects
                ORDER BY name COLLATE NOCASE ASC, id ASC
                """
            ).fetchall()

            plan_rows = cur.execute(
                """
                SELECT subject_id, grade, hours_per_week, has_groups
                FROM plan
                ORDER BY grade ASC
                """
            ).fetchall()

        plan_by_subj: Dict[int, list] = {}
        for sid, grade, hours, has_groups in plan_rows:
            plan_by_subj.setdefault(sid, []).append(
                {
                    "grade": int(grade),
                    "hours_per_week": int(hours or 1),
                    "has_groups": str(has_groups or "no"),
                }
            )

        return [
            {
                "id": sid,
                "name": name,
                "short_name": short_name or "",
                "color": color or "",
                "plan": plan_by_subj.get(sid, []),
            }
            for sid, name, short_name, color in subj_rows
        ]

    def _save_subject_plan(
        self,
        cur: sqlite3.Cursor,
        subject_id: int,
        plan_items: Optional[List[Dict]] = None,
    ) -> None:
        """Overwrite grade-level plan rows for a subject."""
        if plan_items is None:
            return
        cur.execute("DELETE FROM plan WHERE subject_id = ?", (subject_id,))
        seen_grades = set()
        for item in plan_items:
            if not isinstance(item, dict):
                continue
            try:
                grade = int(item.get("grade"))
            except (TypeError, ValueError):
                continue
            if grade < 1 or grade in seen_grades:
                continue
            seen_grades.add(grade)

            try:
                hours = int(item.get("hours_per_week", 1))
            except (TypeError, ValueError):
                hours = 1
            if hours < 1:
                hours = 1

            has_groups_raw = str(item.get("has_groups", "no")).strip().lower()
            has_groups = "yes" if has_groups_raw in ("yes", "true", "1", "да") else "no"

            cur.execute(
                """
                INSERT INTO plan (grade, subject_id, hours_per_week, has_groups)
                VALUES (?, ?, ?, ?)
                """,
                (grade, subject_id, hours, has_groups),
            )

    def add_subject(
        self,
        name: str,
        short_name: Optional[str] = None,
        color: Optional[str] = None,
        plan_items: Optional[List[Dict]] = None,
    ) -> int:
        """Create a subject and optionally its grade-level plan rows."""
        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите название предмета")
        clean_short = (short_name or "").strip() or None
        clean_color = (color or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            dup = cur.execute("SELECT id, name FROM subjects").fetchall()
            if any(
                (str(r[1] or "").strip().casefold() == clean_name.casefold()) for r in dup
            ):
                raise ValueError("предмет с таким названием уже есть")
            cur.execute(
                "INSERT INTO subjects (name, short_name, color) VALUES (?, ?, ?)",
                (clean_name, clean_short, clean_color),
            )
            subject_id = int(cur.lastrowid)
            self._save_subject_plan(cur, subject_id, plan_items=plan_items or [])
            return subject_id

    def update_subject(
        self,
        subject_id: int,
        name: str,
        short_name: Optional[str] = None,
        color: Optional[str] = None,
        plan_items: Optional[List[Dict]] = None,
    ) -> None:
        """Update subject fields and overwrite its plan rows."""
        try:
            sid = int(subject_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID предмета")

        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите название предмета")
        clean_short = (short_name or "").strip() or None
        clean_color = (color or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            rows = cur.execute("SELECT id, name FROM subjects").fetchall()
            if any(
                (str(r[1] or "").strip().casefold() == clean_name.casefold()) and int(r[0]) != sid
                for r in rows
            ):
                raise ValueError("предмет с таким названием уже есть")
            cur.execute(
                "UPDATE subjects SET name = ?, short_name = ?, color = ? WHERE id = ?",
                (clean_name, clean_short, clean_color, sid),
            )
            if plan_items is not None:
                self._save_subject_plan(cur, sid, plan_items=plan_items)

    def create_subjects_bulk(self, raw_lines: str) -> Dict:
        """Create multiple subjects from newline-separated names (supports 'Название | Сокр.')."""
        lines = [line.strip() for line in (raw_lines or "").splitlines() if line.strip()]
        if not lines:
            raise ValueError("Введите хотя бы один предмет")

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            existing = {
                row[0].strip().lower()
                for row in cur.execute("SELECT name FROM subjects").fetchall()
                if row[0]
            }

            created = 0
            skipped = 0
            skipped_names: list[str] = []
            dup_names: list[str] = []
            seen: set[str] = set()
            for line in lines:
                if "|" in line:
                    part_name, part_short = [p.strip() for p in line.split("|", 1)]
                else:
                    part_name, part_short = line, ""
                if not part_name:
                    continue
                norm = part_name.lower()
                if norm in seen:
                    dup_names.append(part_name)
                    skipped += 1
                    continue
                seen.add(norm)
                if norm in existing:
                    skipped += 1
                    skipped_names.append(part_name)
                    continue
                cur.execute(
                    "INSERT INTO subjects (name, short_name, color) VALUES (?, ?, NULL)",
                    (part_name, part_short or None),
                )
                existing.add(norm)
                created += 1

        return {
            "created_count": created,
            "skipped_count": skipped,
            "skipped_names": skipped_names,
            "duplicates_in_input": dup_names,
        }

    def delete_subject(self, subject_id: int) -> None:
        """Delete a subject and its dependent plan/teacher/load records."""
        try:
            sid = int(subject_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID предмета")

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM plan WHERE subject_id = ?", (sid,))
            cur.execute("DELETE FROM teacher_subjects WHERE subject_id = ?", (sid,))
            cur.execute("DELETE FROM subject_rules WHERE subject_a_id = ? OR subject_b_id = ?", (sid, sid))
            cur.execute("DELETE FROM subjects WHERE id = ?", (sid,))

    def get_teachers(self) -> List[Dict]:
        """Return all teachers with linked subjects, rooms, and unavailability slots."""
        if not self.current_school_path:
            return []
        with self._require_school_conn() as conn:
            cur = conn.cursor()
            teachers_rows = cur.execute(
                "SELECT id, name, note FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC"
            ).fetchall()

            subj_rows = cur.execute(
                """
                SELECT ts.teacher_id, s.id, s.name, s.short_name
                FROM teacher_subjects ts
                JOIN subjects s ON s.id = ts.subject_id
                ORDER BY s.name COLLATE NOCASE ASC
                """
            ).fetchall()

            room_rows = cur.execute(
                """
                SELECT tr.teacher_id, r.id, r.name
                FROM teacher_rooms tr
                JOIN rooms r ON r.id = tr.room_id
                ORDER BY r.name COLLATE NOCASE ASC
                """
            ).fetchall()

            off_rows = cur.execute(
                "SELECT teacher_id, day, lesson_no FROM teacher_off ORDER BY day, lesson_no"
            ).fetchall()

            hr_rows = cur.execute(
                """
                SELECT c.homeroom_teacher_id, c.id, c.grade, c.letter
                FROM classes c
                WHERE c.homeroom_teacher_id IS NOT NULL
                ORDER BY c.grade ASC, c.letter ASC
                """
            ).fetchall()
            hr_by_teacher: Dict[int, list] = {}
            hr_ids_by_teacher: Dict[int, list] = {}
            for tid, cid, grade, letter in hr_rows:
                label = f"{grade}{letter or ''}"
                hr_by_teacher.setdefault(int(tid), []).append(label)
                hr_ids_by_teacher.setdefault(int(tid), []).append(int(cid))

        subj_by_teacher: Dict[int, list] = {}
        for tid, sid, sname, sshort in subj_rows:
            subj_by_teacher.setdefault(tid, []).append(
                {"id": sid, "name": sname, "short_name": sshort or ""}
            )

        rooms_by_teacher: Dict[int, list] = {}
        for tid, rid, rname in room_rows:
            rooms_by_teacher.setdefault(tid, []).append({"id": rid, "name": rname})

        off_by_teacher: Dict[int, list] = {}
        for tid, day, lesson_no in off_rows:
            off_by_teacher.setdefault(tid, []).append(
                {"day": str(day), "lesson_no": int(lesson_no)}
            )

        result = []
        for tid, name, note in teachers_rows:
            subjs = subj_by_teacher.get(tid, [])
            rms = rooms_by_teacher.get(tid, [])
            offs = off_by_teacher.get(tid, [])
            result.append(
                {
                    "id": tid,
                    "name": name,
                    "note": note or "",
                    "subjects": subjs,
                    "subject_ids": [s["id"] for s in subjs],
                    "rooms": rms,
                    "room_ids": [r["id"] for r in rms],
                    "off_slots": offs,
                    # КЧ1: классы, где этот педагог — классный руководитель (для просмотра в карточке).
                    "homeroom_classes": hr_by_teacher.get(tid, []),
                    "homeroom_class_ids": hr_ids_by_teacher.get(tid, []),
                }
            )
        return result

    def _save_teacher_relations(
        self,
        cur: sqlite3.Cursor,
        teacher_id: int,
        subject_ids: Optional[List[int]] = None,
        room_ids: Optional[List[int]] = None,
        off_slots: Optional[List[Dict]] = None,
    ) -> None:
        if subject_ids is not None:
            cur.execute("DELETE FROM teacher_subjects WHERE teacher_id = ?", (teacher_id,))
            clean_sids = sorted({int(x) for x in subject_ids if x is not None and str(x).strip() != ""})
            for sid in clean_sids:
                cur.execute(
                    "INSERT OR IGNORE INTO teacher_subjects (teacher_id, subject_id) VALUES (?, ?)",
                    (teacher_id, sid),
                )

        if room_ids is not None:
            cur.execute("DELETE FROM teacher_rooms WHERE teacher_id = ?", (teacher_id,))
            clean_rids = sorted({int(x) for x in room_ids if x is not None and str(x).strip() != ""})
            for rid in clean_rids:
                cur.execute(
                    "INSERT OR IGNORE INTO teacher_rooms (teacher_id, room_id) VALUES (?, ?)",
                    (teacher_id, rid),
                )

        if off_slots is not None:
            cur.execute("DELETE FROM teacher_off WHERE teacher_id = ?", (teacher_id,))
            seen_off = set()
            for slot in off_slots:
                if not isinstance(slot, dict):
                    continue
                day = str(slot.get("day", "")).strip()
                try:
                    lesson_no = int(slot.get("lesson_no"))
                except (TypeError, ValueError):
                    continue
                if not day or lesson_no < 1:
                    continue
                key = (day, lesson_no)
                if key in seen_off:
                    continue
                seen_off.add(key)
                cur.execute(
                    "INSERT OR IGNORE INTO teacher_off (teacher_id, day, lesson_no) VALUES (?, ?, ?)",
                    (teacher_id, day, lesson_no),
                )

    def add_teacher(
        self,
        name: str,
        note: Optional[str] = None,
        subject_ids: Optional[List[int]] = None,
        room_ids: Optional[List[int]] = None,
        off_slots: Optional[List[Dict]] = None,
        force: bool = False,
    ) -> int:
        """Create a teacher and save linked subjects, rooms, and unavailability."""
        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите ФИО педагога")
        clean_note = (note or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            if not force:
                rows = cur.execute("SELECT id, name FROM teachers").fetchall()
                if any(
                    (str(r[1] or "").strip().casefold() == clean_name.casefold()) for r in rows
                ):
                    raise ValueError("педагог с таким ФИО уже есть")
            cur.execute(
                "INSERT INTO teachers (name, note) VALUES (?, ?)",
                (clean_name, clean_note),
            )
            teacher_id = int(cur.lastrowid)
            self._save_teacher_relations(
                cur,
                teacher_id,
                subject_ids=subject_ids or [],
                room_ids=room_ids or [],
                off_slots=off_slots or [],
            )
            return teacher_id

    def update_teacher(
        self,
        teacher_id: int,
        name: str,
        note: Optional[str] = None,
        subject_ids: Optional[List[int]] = None,
        room_ids: Optional[List[int]] = None,
        off_slots: Optional[List[Dict]] = None,
    ) -> None:
        """Update teacher info and overwrite linked relations."""
        try:
            tid = int(teacher_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID педагога")

        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Укажите ФИО педагога")
        clean_note = (note or "").strip() or None

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            rows = cur.execute("SELECT id, name FROM teachers").fetchall()
            if any(
                (str(r[1] or "").strip().casefold() == clean_name.casefold()) and int(r[0]) != tid
                for r in rows
            ):
                raise ValueError("педагог с таким ФИО уже есть")
            cur.execute(
                "UPDATE teachers SET name = ?, note = ? WHERE id = ?",
                (clean_name, clean_note, tid),
            )
            self._save_teacher_relations(
                cur,
                tid,
                subject_ids=subject_ids if subject_ids is not None else [],
                room_ids=room_ids if room_ids is not None else [],
                off_slots=off_slots if off_slots is not None else [],
            )

    def create_teachers_bulk(self, raw_lines: str) -> Dict:
        """Create multiple teachers from newline-separated names, skipping existing names."""
        lines = [line.strip() for line in (raw_lines or "").splitlines() if line.strip()]
        if not lines:
            raise ValueError("Введите хотя бы одного педагога")

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            existing_names = {
                row[0].strip().lower()
                for row in cur.execute("SELECT name FROM teachers").fetchall()
                if row[0]
            }

            created = 0
            skipped = 0
            skipped_names: list[str] = []
            dup_names: list[str] = []
            seen: set[str] = set()
            for full_name in lines:
                norm = full_name.lower()
                if norm in seen:
                    dup_names.append(full_name)
                    skipped += 1
                    continue
                seen.add(norm)
                if norm in existing_names:
                    skipped += 1
                    skipped_names.append(full_name)
                    continue
                cur.execute("INSERT INTO teachers (name, note) VALUES (?, NULL)", (full_name,))
                existing_names.add(norm)
                created += 1

        return {
            "created_count": created,
            "skipped_count": skipped,
            "skipped_names": skipped_names,
            "duplicates_in_input": dup_names,
        }

    def delete_teacher(self, teacher_id: int) -> None:
        """Delete a teacher along with child links in teacher_subjects, teacher_rooms, teacher_off."""
        try:
            tid = int(teacher_id)
        except (TypeError, ValueError):
            raise ValueError("Некорректный ID педагога")

        with self._require_school_conn() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM teacher_subjects WHERE teacher_id = ?", (tid,))
            cur.execute("DELETE FROM teacher_rooms WHERE teacher_id = ?", (tid,))
            cur.execute("DELETE FROM teacher_off WHERE teacher_id = ?", (tid,))
            cur.execute("UPDATE loads SET teacher_id = NULL WHERE teacher_id = ?", (tid,))
            cur.execute("DELETE FROM teachers WHERE id = ?", (tid,))