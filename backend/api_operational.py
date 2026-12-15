"""Оперативные правила (О1/О2) — отдельный от справочников и уроков слой БД.

Существующие таблицы не меняются: слой живёт в пяти собственных таблицах
(CREATE IF NOT EXISTS в init_db db.py и оборонительно здесь).

Виды:
  teacher_substitution  — замена педагога в нагрузке на заместителя по дням (дни JSON-список).
  room_unavailability   — недоступность кабинета в день (слоты JSON-список; пусто = весь день).
  teacher_unavailability — недоступность педагога в день (слоты опциональны).
  class_unavailability  — недоступность класса в день (слоты опциональны).
  school_unavailability — день/слот закрыт для всей школы (слоты опциональны).

API (методы Backend → pywebview js_api):
  add_operational_rule, delete_operational_rule, list_operational_rules,
  reset_operational_rules, get_operational_options.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import sqlite3

from backend.db import (
    DEFAULT_MAX_LESSONS_1,
    DEFAULT_MAX_LESSONS_2,
    DEFAULT_STUDY_DAYS,
    read_school_settings,
    reuse_school_conn,
)

KIND_TABLE = {
    "teacher_substitution": "operational_teacher_substitutions",
    "room_unavailability": "operational_room_unavailability",
    "teacher_unavailability": "operational_teacher_unavailability",
    "class_unavailability": "operational_class_unavailability",
    "school_unavailability": "operational_school_unavailability",
}

ENTITY_KINDS = {"room_unavailability", "teacher_unavailability", "class_unavailability"}

_ENTITY_META = {
    "room_unavailability": ("rooms", "id", "name", None),
    "teacher_unavailability": ("teachers", "id", "name", None),
    "class_unavailability": ("classes", "id", "grade", "letter"),
}

_ENTITY_COL = {
    "room_unavailability": "room_id",
    "teacher_unavailability": "teacher_id",
    "class_unavailability": "class_id",
}

_GRIDS_TABLES = [
    "operational_teacher_substitutions",
    "operational_room_unavailability",
    "operational_teacher_unavailability",
    "operational_class_unavailability",
    "operational_school_unavailability",
]

def _norm_grid(gid):
    """grid_id правила: 0/None/'0'/'' → None (все сетки); иначе int>0."""
    try:
        if gid is None or gid == "" or gid == 0 or gid == "0":
            return None
        i = int(gid)
        return i if i > 0 else None
    except Exception:
        return None

def _migrate_operational_grid_columns(conn: sqlite3.Connection) -> None:
    """Н4-4: grid_id на правилах оперативки (NULL = «все сетки»). Идемпотентно, старые БД без потери."""
    try:
        conn.execute("ALTER TABLE operational_teacher_substitutions ADD COLUMN grid_id INTEGER")
    except sqlite3.OperationalError:
        pass
    for table in _GRIDS_TABLES[1:]:
        try:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN grid_id INTEGER")
        except sqlite3.OperationalError:
            pass
OPERATIONAL_DDL = """
CREATE TABLE IF NOT EXISTS operational_teacher_substitutions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    load_id INTEGER NOT NULL,
    substitute_teacher_id INTEGER NOT NULL,
    days TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(load_id) REFERENCES loads(id) ON DELETE CASCADE,
    FOREIGN KEY(substitute_teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_room_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_teacher_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teacher_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_class_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS operational_school_unavailability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day INTEGER NOT NULL,
    slots TEXT NOT NULL DEFAULT '[]'
);
"""


def _parse_int_list(value: Any) -> List[int]:
    if value is None:
        return []
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            value = []
    if isinstance(value, bool):
        return []
    if isinstance(value, (int, float)):
        return [int(value)]
    if not isinstance(value, (list, tuple)):
        return []
    out: List[int] = []
    for v in value:
        if isinstance(v, bool):
            continue
        try:
            out.append(int(v))
        except (TypeError, ValueError):
            continue
    return out


def _day_num(day, study_days) -> int | None:
    """Число 1..5 или метка дня ('Пн'..'Сб') → номер дня 1..5; иначе None."""
    try:
        return int(day)
    except Exception:
        pass
    if isinstance(day, str):
        s = day.strip()
        for i, lab in enumerate(study_days or DEFAULT_STUDY_DAYS):
            if s == str(lab).strip():
                return i + 1
    return None


def _entity_label(cur: sqlite3.Cursor, kind: str, eid: int) -> str:
    meta = _ENTITY_META.get(kind)
    if not meta:
        return str(eid) if eid is not None else ""
    table, id_col, name_col, extra_col = meta
    try:
        if extra_col is None:
            row = cur.execute(f"SELECT {name_col} FROM {table} WHERE {id_col} = ?", (eid,)).fetchone()
            return str(row[0]) if row else ""
        row = cur.execute(f"SELECT {name_col}, {extra_col} FROM {table} WHERE {id_col} = ?", (eid,)).fetchone()
        if not row:
            return ""
        grade = str(row[0]) if row[0] is not None else ""
        letter = str(row[1]) if row[1] is not None else ""
        return f"{grade}{letter}"
    except sqlite3.OperationalError:
        return str(eid) if eid is not None else ""


def _load_label(cur: sqlite3.Cursor, load_id: int) -> str:
    try:
        row = cur.execute(
            "SELECT subj.name, c.grade, c.letter FROM loads l "
            "LEFT JOIN subjects subj ON subj.id = l.subject_id "
            "LEFT JOIN classes c ON c.id = l.class_id WHERE l.id = ?",
            (load_id,),
        ).fetchone()
        if not row:
            return ""
        subj = str(row[0]) if row[0] is not None else ""
        grade = str(row[1]) if row[1] is not None else ""
        letter = str(row[2]) if row[2] is not None else ""
        base = f"{subj}".strip()
        cls = f"{grade}{letter}".strip()
        return f"{base} ({cls})".strip() if cls else base
    except sqlite3.OperationalError:
        return ""
class OperationalMixin:
    def _operational_conn(self):
        return reuse_school_conn(self)

    def _ensure_operational_schema(self, conn: sqlite3.Connection) -> None:
        try:
            conn.executescript(OPERATIONAL_DDL)
        except sqlite3.OperationalError:
            pass
        _migrate_operational_grid_columns(conn)

    def add_operational_rule(self, kind, payload=None, grid_id=None) -> Dict[str, Any]:
        """Добавить оперативное правило. payload — dict с полями вида.
        grid_id (payload.grid_id или аргумент): привязка правила: None/0 — «все сетки», иначе id сетки."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        kind = str(kind or "").strip()
        if kind not in KIND_TABLE:
            return {"ok": False, "error": f"Неизвестный вид оперативного правила: {kind!r}"}
        payload = payload if isinstance(payload, dict) else {}
        gid = _norm_grid(payload.get("grid_id"))
        if gid is None:
            gid = _norm_grid(grid_id)
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            if kind == "teacher_substitution":
                return self._add_substitution(cur, conn, payload, gid)
            if kind == "school_unavailability":
                return self._add_school_unavailability(cur, conn, payload, gid)
            return self._add_unavailability(cur, conn, kind, payload, gid)
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"Ошибка БД: {exc}"}
        finally:
            if should_close:
                conn.close()

    def _add_substitution(self, cur: sqlite3.Cursor, conn: sqlite3.Connection, payload: Dict[str, Any], grid_id=None) -> Dict[str, Any]:
        try:
            load_id = int(payload.get("load_id"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "load_id должен быть целым числом"}
        try:
            sub_id = int(payload.get("substitute_teacher_id"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "substitute_teacher_id должен быть целым числом"}
        if load_id <= 0:
            return {"ok": False, "error": "Укажите нагрузку (load_id)"}
        if sub_id <= 0:
            return {"ok": False, "error": "Укажите заместителя (substitute_teacher_id)"}
        if not cur.execute("SELECT 1 FROM loads WHERE id = ?", (load_id,)).fetchone():
            return {"ok": False, "error": "Нагрузка не найдена в справочнике"}
        if not cur.execute("SELECT 1 FROM teachers WHERE id = ?", (sub_id,)).fetchone():
            return {"ok": False, "error": "Заместитель (педагог) не найден в справочнике"}
        days = _parse_int_list(payload.get("days"))
        for d in days:
            if d < 1 or d > 5:
                return {"ok": False, "error": "Дни должны быть числами от 1 до 5"}
        cur.execute(
            "INSERT INTO operational_teacher_substitutions (load_id, substitute_teacher_id, days, grid_id) VALUES (?, ?, ?, ?)",
            (load_id, sub_id, json.dumps(days, ensure_ascii=False), grid_id),
        )
        conn.commit()
        return {"ok": True, "id": cur.lastrowid, "kind": "teacher_substitution"}
    def get_substitution_candidates(self, load_id, days=None) -> Dict[str, Any]:
        """О7: кандидаты в заместители для нагрузки на заданные дни.
        Педагоги, свободные в слотах нагрузки в эти дни; первыми — ведущие тот же предмет.
        Без кандидатов — честная причина (стиль У11). Безмолвная автопостановка НЕ выполняется."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        try:
            lid = int(load_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "load_id должен быть целым числом"}
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            info = read_school_settings(conn)
            study_days = list(info.get("study_days") or DEFAULT_STUDY_DAYS)
            days_list = sorted({dd for dd in (_day_num(d, study_days) for d in (days or [])) if dd is not None})
            if not days_list:
                days_list = [1, 2, 3, 4, 5]
            row = cur.execute(
                "SELECT l.id, l.class_id, l.subject_id, l.teacher_id, s.name AS subj, c.grade, c.letter "
                "FROM loads l LEFT JOIN subjects s ON s.id = l.subject_id "
                "LEFT JOIN classes c ON c.id = l.class_id WHERE l.id = ?", (lid,)
            ).fetchone()
            if not row:
                return {"ok": False, "error": "Нагрузка не найдена в справочнике"}
            subj_id = row["subject_id"]; orig_tid = row["teacher_id"]
            subj_name = row["subj"] or ""
            cls_label = f"{row['grade'] or ''}{row['letter'] or ''}".strip()
            load_label = f"{subj_name} ({cls_label})".strip() if cls_label else subj_name
            ld_days_slots = {}
            ph = ",".join("?" * len(days_list))
            for dr in cur.execute(f"SELECT day, slot FROM lessons WHERE load_id = ? AND day IN ({ph}) AND grid_id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')", [lid] + days_list).fetchall():
                d = _day_num(dr[0], study_days)
                if d is None:
                    continue
                s = int(dr[1])
                ld_days_slots.setdefault(d, set()).add(s)
            teachers = {int(r[0]): (r[1] or "") for r in cur.execute(
                "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()}
            same_subject = set()
            try:
                for sr in cur.execute("SELECT teacher_id FROM teacher_subjects WHERE subject_id = ?", (subj_id,)).fetchall():
                    same_subject.add(int(sr[0]))
            except Exception:
                pass
            if not same_subject:
                for lr in cur.execute("SELECT DISTINCT teacher_id FROM loads WHERE subject_id = ? AND teacher_id IS NOT NULL", (subj_id,)).fetchall():
                    same_subject.add(int(lr[0]))
            occ = {}
            for r in cur.execute("SELECT ls.day, ls.slot, ld.teacher_id FROM lessons ls JOIN loads ld ON ld.id = ls.load_id WHERE ld.teacher_id IS NOT NULL AND ls.grid_id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')").fetchall():
                d = _day_num(r[0], study_days)
                if d is None:
                    continue
                t = int(r[2]); occ.setdefault(t, set()).add(f"{d}:{int(r[1])}")
            off = {}
            for r in cur.execute("SELECT teacher_id, day, lesson_no FROM teacher_off").fetchall():
                d = _day_num(r[1], study_days)
                if d is None:
                    continue
                t = int(r[0]); off.setdefault(t, set()).add(f"{d}:{int(r[2])}")
            op_whole = {}; op_slots = {}
            for r in cur.execute("SELECT teacher_id, day, slots FROM operational_teacher_unavailability").fetchall():
                t = int(r[0]); d = int(r[1]); sl = _parse_int_list(r[2])
                if sl:
                    op_slots.setdefault(t, set()).update(f"{d}:{s}" for s in sl)
                else:
                    op_whole.setdefault(t, set()).add(d)
            candidates_same = []; candidates_other = []
            for tid, tname in teachers.items():
                if tid == orig_tid:
                    continue
                busy = False
                tset = occ.get(tid, set()); oset = off.get(tid, set()); opset = op_slots.get(tid, set()); opw = op_whole.get(tid, set())
                for d in days_list:
                    slots = ld_days_slots.get(d)
                    if not slots:
                        continue
                    for s in slots:
                        k = f"{d}:{s}"
                        if k in tset or k in oset or k in opset or d in opw:
                            busy = True; break
                    if busy:
                        break
                if not busy:
                    item = {"teacher_id": tid, "teacher_name": tname, "same_subject": tid in same_subject}
                    if tid in same_subject:
                        candidates_same.append(item)
                    else:
                        candidates_other.append(item)
            candidates_same.sort(key=lambda x: x["teacher_name"].lower())
            candidates_other.sort(key=lambda x: x["teacher_name"].lower())
            reason = ""
            if not candidates_same and not candidates_other:
                reason = "педагог недоступен, кандидатов нет: назначьте замену позже или снимите час"
            return {
                "ok": True, "load_id": lid, "load_label": load_label, "subject_name": subj_name,
                "teacher_id": orig_tid, "teacher_name": teachers.get(orig_tid, ""), "days": days_list,
                "candidates_same_subject": candidates_same, "candidates_other": candidates_other,
                "no_candidates_reason": reason,
            }
        except Exception as e:
            return {"ok": False, "error": str(e)}
        finally:
            if should_close:
                conn.close()
    def _add_unavailability(
        self, cur: sqlite3.Cursor, conn: sqlite3.Connection, kind: str, payload: Dict[str, Any], grid_id=None
    ) -> Dict[str, Any]:
        if kind not in ENTITY_KINDS:
            return {"ok": False, "error": f"Неизвестный вид оперативного правила: {kind!r}"}
        entity_col = _ENTITY_COL[kind]
        try:
            eid = int(payload.get(entity_col))
        except (TypeError, ValueError):
            return {"ok": False, "error": f"{entity_col} должен быть целым числом"}
        if eid <= 0:
            return {"ok": False, "error": f"Укажите {entity_col}"}
        ent_table, ent_id_col, _name_col, _extra = _ENTITY_META[kind]
        if not cur.execute(f"SELECT 1 FROM {ent_table} WHERE {ent_id_col} = ?", (eid,)).fetchone():
            return {"ok": False, "error": "Запись не найдена в справочнике"}
        try:
            day = int(payload.get("day"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "day должен быть целым числом от 1 до 5"}
        if day < 1 or day > 5:
            return {"ok": False, "error": "day должен быть от 1 до 5"}
        slots = _parse_int_list(payload.get("slots"))
        for s in slots:
            if s < 1:
                return {"ok": False, "error": "Слоты должны быть числами больше 0"}
        # grid_id: 0/None = «все сетки»; конкретная сетка иначе. NULL хранится как «все».
        gid_val = grid_id if grid_id else None
        # Н4-14: инвариант «ОДНО правило на физический слот+день»: для того же объекта+дня+сетки
        # не плодим новую строку, а заменяем слоты существующей (перед отправкой фронт уже дедуплицирует по физ.слоту).
        existing = cur.execute(
            f"SELECT id FROM {KIND_TABLE[kind]} WHERE {entity_col} = ? AND day = ? AND COALESCE(grid_id, 0) = COALESCE(?, 0)",
            (eid, day, gid_val),
        ).fetchone()
        if existing:
            cur.execute(
                f"UPDATE {KIND_TABLE[kind]} SET slots = ? WHERE id = ?",
                (json.dumps(slots, ensure_ascii=False), int(existing[0])),
            )
            conn.commit()
            return {"ok": True, "id": int(existing[0]), "kind": kind, "replaced": True}
        cur.execute(
            f"INSERT INTO {KIND_TABLE[kind]} ({entity_col}, day, slots, grid_id) VALUES (?, ?, ?, ?)",
            (eid, day, json.dumps(slots, ensure_ascii=False), gid_val),
        )
        conn.commit()
        return {"ok": True, "id": cur.lastrowid, "kind": kind}

    def _add_school_unavailability(
        self, cur: sqlite3.Cursor, conn: sqlite3.Connection, payload: Dict[str, Any], grid_id=None
    ) -> Dict[str, Any]:
        try:
            day = int(payload.get("day"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "day должен быть целым числом от 1 до 5"}
        if day < 1 or day > 5:
            return {"ok": False, "error": "day должен быть от 1 до 5"}
        slots = _parse_int_list(payload.get("slots"))
        for s in slots:
            if s < 1:
                return {"ok": False, "error": "Слоты должны быть числами больше 0"}
        gid_val = grid_id if grid_id else None
        # Н4-14: инвариант «ОДНО правило на физический слот+день» для «для всех»: та же пара день+сетка — заменяем, не дублируем.
        existing = cur.execute(
            "SELECT id FROM operational_school_unavailability WHERE day = ? AND COALESCE(grid_id, 0) = COALESCE(?, 0)",
            (day, gid_val),
        ).fetchone()
        if existing:
            cur.execute(
                "UPDATE operational_school_unavailability SET slots = ? WHERE id = ?",
                (json.dumps(slots, ensure_ascii=False), int(existing[0])),
            )
            conn.commit()
            return {"ok": True, "id": int(existing[0]), "kind": "school_unavailability", "replaced": True}
        cur.execute(
            "INSERT INTO operational_school_unavailability (day, slots, grid_id) VALUES (?, ?, ?)",
            (day, json.dumps(slots, ensure_ascii=False), gid_val),
        )
        conn.commit()
        return {"ok": True, "id": cur.lastrowid, "kind": "school_unavailability"}
    def delete_operational_rule(self, kind, rule_id) -> Dict[str, Any]:
        """Удалить правило по виду и id."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        kind = str(kind or "").strip()
        if kind not in KIND_TABLE:
            return {"ok": False, "error": f"Неизвестный вид оперативного правила: {kind!r}"}
        try:
            rid = int(rule_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "rule_id должен быть целым числом"}
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            cur.execute(f"DELETE FROM {KIND_TABLE[kind]} WHERE id = ?", (rid,))
            conn.commit()
            deleted = cur.rowcount if cur.rowcount is not None else 0
            return {"ok": True, "deleted": deleted}
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"Ошибка БД: {exc}"}
        finally:
            if should_close:
                conn.close()

    def delete_operational_rules_batch(self, kind, ids) -> Dict[str, Any]:
        """О-Ф2: удалить несколько правил ОДНОГО вида по списку id (агрегированная строка «Активные правила»).
        Один явный метод на бэкенде — без цикла из JS."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        kind = str(kind or "").strip()
        if kind not in KIND_TABLE:
            return {"ok": False, "error": f"Неизвестный вид оперативного правила: {kind!r}"}
        try:
            id_list = [int(i) for i in (ids or [])]
        except (TypeError, ValueError):
            return {"ok": False, "error": "ids должен быть списком целых чисел"}
        id_list = [i for i in id_list if i > 0]
        if not id_list:
            return {"ok": True, "deleted": 0}
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            placeholders = ",".join("?" for _ in id_list)
            cur.execute(f"DELETE FROM {KIND_TABLE[kind]} WHERE id IN ({placeholders})", id_list)
            conn.commit()
            deleted = cur.rowcount if cur.rowcount is not None else 0
            return {"ok": True, "deleted": deleted}
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"Ошибка БД: {exc}"}
        finally:
            if should_close:
                conn.close()

    def list_operational_rules(self, kind=None, grid_id=None) -> Dict[str, Any]:
        """Список правил: kind=None — все виды, иначе один вид.
        grid_id: None — все правила; int — правила «все сетки» + правила этой сетки. {ok, rules:[...]}."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        kind = str(kind or "").strip()
        if kind and kind not in KIND_TABLE:
            return {"ok": False, "error": f"Неизвестный вид оперативного правила: {kind!r}"}
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            kinds = [kind] if kind else list(KIND_TABLE.keys())
            rules: List[Dict[str, Any]] = []
            for k in kinds:
                rules.extend(self._list_kind(cur, k, grid_id))
            return {"ok": True, "rules": rules}
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"Ошибка БД: {exc}"}
        finally:
            if should_close:
                conn.close()

    def _list_kind(self, cur: sqlite3.Cursor, kind: str, grid_filter=None) -> List[Dict[str, Any]]:
        def _keep(rule: Dict[str, Any]) -> bool:
            if grid_filter is None:
                return True
            gid = rule.get("grid_id")
            return gid is None or gid == grid_filter

        table = KIND_TABLE[kind]
        if kind == "teacher_substitution":
            rows = cur.execute(
                "SELECT s.id, s.load_id, s.substitute_teacher_id, s.days, t.name, s.grid_id "
                "FROM operational_teacher_substitutions s "
                "JOIN teachers t ON t.id = s.substitute_teacher_id ORDER BY s.id ASC"
            ).fetchall()
            out: List[Dict[str, Any]] = []
            for r in rows:
                out.append({
                    "id": int(r[0]),
                    "kind": "teacher_substitution",
                    "load_id": int(r[1]),
                    "substitute_teacher_id": int(r[2]),
                    "substitute_teacher_name": r[4] or "",
                    "load_label": _load_label(cur, int(r[1])),
                    "days": _parse_int_list(r[3]),
                    "grid_id": None if (r[5] is None or r[5] == 0) else int(r[5]),
                })
            return [r for r in out if _keep(r)]
        if kind == "school_unavailability":
            rows = cur.execute(
                "SELECT s.id, s.day, s.slots, s.grid_id FROM operational_school_unavailability s ORDER BY s.id ASC"
            ).fetchall()
            out: List[Dict[str, Any]] = []
            for r in rows:
                slots = _parse_int_list(r[2])
                out.append({
                    "id": int(r[0]), "kind": "school_unavailability", "day": int(r[1]),
                    "slots": slots, "whole_day": len(slots) == 0, "label": "Вся школа",
                    "grid_id": None if (r[3] is None or r[3] == 0) else int(r[3]),
                })
            return [r for r in out if _keep(r)]
        entity_col = _ENTITY_COL[kind]
        rows = cur.execute(
            f"SELECT s.id, s.{entity_col}, s.day, s.slots, s.grid_id FROM {table} s ORDER BY s.id ASC"
        ).fetchall()
        out: List[Dict[str, Any]] = []
        for r in rows:
            eid = int(r[1])
            day = int(r[2])
            slots = _parse_int_list(r[3])
            out.append({
                "id": int(r[0]), "kind": kind, entity_col: eid,
                "label": _entity_label(cur, kind, eid), "day": day, "slots": slots,
                "whole_day": len(slots) == 0,
                "grid_id": None if (r[4] is None or r[4] == 0) else int(r[4]),
            })
        return [r for r in out if _keep(r)]
    def reset_operational_rules(self) -> Dict[str, Any]:
        """СБРОСИТЬ ВСЕ оперативные правила одним вызовом (5 таблиц)."""
        if not self.current_school_path:
            return {"ok": False, "error": "Файл школы не открыт"}
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            total = 0
            for table in KIND_TABLE.values():
                cur.execute(f"DELETE FROM {table}")
                total += cur.rowcount if cur.rowcount is not None else 0
            conn.commit()
            return {"ok": True, "deleted": total}
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"Ошибка БД: {exc}"}
        finally:
            if should_close:
                conn.close()

    def get_operational_options(self) -> Dict[str, Any]:
        """Справочники для быстрых форм оперативки (read-only)."""
        base = {
            "ok": True,
            "loads": [],
            "teachers": [],
            "rooms": [],
            "classes": [],
            "study_days": list(DEFAULT_STUDY_DAYS),
            "max_slots": DEFAULT_MAX_LESSONS_1,
            "max_lessons_2": DEFAULT_MAX_LESSONS_2,
            "shift2_start": None,
        }
        if not self.current_school_path:
            return base
        conn, should_close = self._operational_conn()
        try:
            self._ensure_operational_schema(conn)
            cur = conn.cursor()
            info = read_school_settings(conn)
            study_days = list(info.get("study_days") or DEFAULT_STUDY_DAYS)
            max_slots = int(info.get("max_lessons_1") or DEFAULT_MAX_LESSONS_1)
            max_lessons_2 = int(info.get("max_lessons_2") or DEFAULT_MAX_LESSONS_2)
            shift2_start = info.get("shift2_start")
            if shift2_start is None or str(shift2_start).strip() == "" or str(shift2_start).strip().lower() in ("none", "null"):
                shift2_start = None
            else:
                try:
                    shift2_start = int(shift2_start)
                except Exception:
                    shift2_start = None
            teachers = [
                {"id": int(r[0]), "name": r[1] or ""}
                for r in cur.execute("SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
            ]
            rooms = [
                {"id": int(r[0]), "name": r[1] or ""}
                for r in cur.execute("SELECT id, name FROM rooms ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
            ]
            classes = []
            for r in cur.execute(
                "SELECT id, grade, letter, shift FROM classes ORDER BY CAST(grade AS INTEGER) ASC, letter ASC, id ASC"
            ).fetchall():
                grade = r[1]
                letter = r[2] or ""
                shift = r[3]
                classes.append({"id": int(r[0]), "label": f"{grade}{letter}", "grade": grade, "letter": letter, "shift": int(shift) if shift is not None else 1})
            loads: List[Dict[str, Any]] = []
            try:
                lrows = cur.execute(
                    "SELECT l.id, subj.name, c.grade, c.letter FROM loads l "
                    "LEFT JOIN subjects subj ON subj.id = l.subject_id "
                    "LEFT JOIN classes c ON c.id = l.class_id "
                    "ORDER BY COALESCE(subj.name,'') COLLATE NOCASE ASC, l.id ASC"
                ).fetchall()
                for r in lrows:
                    subj = r[1] or ""
                    grade = r[2]
                    letter = r[3] or ""
                    cls = f"{grade}{letter}".strip()
                    label = f"{subj} ({cls})".strip() if cls else subj
                    loads.append({"id": int(r[0]), "label": label})
            except sqlite3.OperationalError:
                loads = []
            return {
                "ok": True,
                "loads": loads,
                "teachers": teachers,
                "rooms": rooms,
                "classes": classes,
                "study_days": study_days,
                "max_slots": max_slots,
                "max_lessons_2": max_lessons_2,
                "shift2_start": shift2_start,
            }
        except sqlite3.Error:
            return base
        finally:
            if should_close:
                conn.close()
