"""А1: снапшот школы для решателя — «паспорт» данных.

Один read-only слепок школы (БД не трогается): настройки шкалы, классы с
недоступностями, кабинеты, педагоги, teacher_off, закрепления teacher_rooms,
нагрузки (с резолвом «класс.рук.» через единую точку backend), уже поставленные
уроки и пары предметов. Решатель дальше работает ТОЛЬКО с этим паспортом и к БД
не обращается.

Нагрузки «класс.рук.» без назначенного классрука НЕ включаются (в UI они висят в
корзине с красной причиной «назначь классрука класса»).

Запуск из консоли для проверки (Влад):
    raspisanie/Scripts/python.exe backend/autofill.py "C:/путь/школа.school"
Если путь не указан — берётся последняя открытая школа из config.json.
"""

from __future__ import annotations

import json
import os
import sys
import time
from typing import Any, Dict, List, Optional

import sqlite3

# Bootstrap: при запуске `python backend/autofill.py` в sys.path попадает каталог
# backend/, а не корень проекта — добавляем корень, чтобы `from backend.db import ...`
# работал и из консоли, и как пакет.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend.db import read_school_settings, reuse_school_conn
from backend.api_loads import _homeroom_map, _resolve_load_teacher
from backend.api_schedule import _load_teacher_off, _load_class_unavailability


def _table_cols(conn: sqlite3.Connection, table: str) -> Dict[str, str]:
    try:
        rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    except sqlite3.OperationalError:
        return {}
    out: Dict[str, str] = {}
    for r in rows:
        out[(r[1]).upper()] = ((r[2]) or "").upper()
    return out


def _pick(cols: Dict[str, str], candidates: tuple) -> Optional[str]:
    for c in candidates:
        if c.upper() in cols:
            return c
    return None


def _norm_int(v: Any, default: Optional[int] = None) -> Optional[int]:
    if v is None:
        return default
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _ensure_readiness(conn: sqlite3.Connection) -> None:
    """Догнать схему до той, что приложение применяет при открытии школы (additive only,
    данные не трогаются). Нужно только для console-рана на ещё не открытой в app файле."""
    ccols = _table_cols(conn, "classes")
    for col, ddl in (("homeroom_teacher_id", "INTEGER"), ("max_lessons_per_day", "INTEGER")):
        if col.upper() not in ccols:
            try:
                conn.execute(f"ALTER TABLE classes ADD COLUMN {col} {ddl}")
            except sqlite3.OperationalError:
                pass
    lcols = _table_cols(conn, "loads")
    for col, ddl in (("class_id", "INTEGER"), ("subject_id", "INTEGER"), ("teacher_id", "INTEGER"),
                     ("hours", "INTEGER"), ("pair_mode", "INTEGER"), ("parent_load_id", "INTEGER"),
                     ("subgroup_label", "TEXT"), ("is_extra", "INTEGER"), ("teacher_is_homeroom", "INTEGER"),
                     ("double_mode", "INTEGER")):
        if col.upper() not in lcols:
            try:
                conn.execute(f"ALTER TABLE loads ADD COLUMN {col} {ddl}")
            except sqlite3.OperationalError:
                pass
    conn.commit()


def _coalesce_slot(conn: sqlite3.Connection) -> str:
    cols = _table_cols(conn, "lessons")
    parts = [c for c in ("slot", "lesson_no") if c.upper() in cols]
    if parts:
        return "COALESCE(" + ", ".join(parts) + ", 1)"
    return "1"


def _op_int_list(value: Any) -> List[int]:
    """Парсинг JSON-списка целых (days/slots оперативных правил) — оборонительно."""
    if value is None:
        return []
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            return []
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


def _school_physical_slots(settings: Dict[str, Any]) -> List[int]:
    """Все физические слоты шкалы (обе смены) — для «весь день» оперативных правил."""
    m1 = int(settings.get("max_lessons_1") or 0)
    m2 = int(settings.get("max_lessons_2") or 0)
    raw_s2 = settings.get("shift2_start")
    s2 = int(raw_s2) if raw_s2 not in (None, "", "None", "null") else None
    slots: set = set(range(1, m1 + 1)) if m1 > 0 else set()
    if s2 is not None and m2 >= s2:
        slots.update(range(s2, m2 + 1))
    return sorted(slots) or list(range(1, 9))


def _class_physical_slots(settings: Dict[str, Any], shift: int) -> List[int]:
    """Физические слоты смены класса (зеркало solver._shift_slots; стык shift2_start)."""
    m1 = int(settings.get("max_lessons_1") or 0)
    m2 = int(settings.get("max_lessons_2") or 0)
    raw_s2 = settings.get("shift2_start")
    s2 = int(raw_s2) if raw_s2 not in (None, "", "None", "null") else None
    if shift == 2 and s2 is not None and m2 >= s2:
        return list(range(s2, m2 + 1))
    if s2 is not None and s2 > 1:
        slots = list(range(1, s2))
    else:
        slots = list(range(1, m1 + 1)) if m1 > 0 else []
    if not slots:
        slots = list(range(1, 9))
    return slots


def _expand_whole_day(slots: List[int], physical: List[int]) -> List[int]:
    """Пустой список слотов = «весь день» → все физические слоты."""
    return list(physical) if not slots else slots


def _load_operational_rules(conn: sqlite3.Connection, grid_id=None) -> Dict[str, List[Dict[str, Any]]]:
    """Оперативные правила (О1) для паспорта решателя: замены, недоступности, закрытые дни.
    grid_id: конкретная сетка (None = активная settings.active_grid_id). Правила «все сетки» (grid_id NULL) + этой сетки."""
    out: Dict[str, List[Dict[str, Any]]] = {
        "substitutions": [], "room": [], "teacher": [], "class": [], "school": [],
    }
    try:
        from backend.db import active_grid_id as _active_grid_id
        gid = grid_id if grid_id not in (None, 0, "0", "") else _active_grid_id(conn)
        gid = int(gid or 1)
    except Exception:
        gid = 1
    _W = "grid_id IS NULL OR grid_id = COALESCE(?, 0)"
    try:
        for r in conn.execute(
            f"SELECT id, load_id, substitute_teacher_id, days FROM operational_teacher_substitutions WHERE {_W} ORDER BY id ASC",
            (gid,)
        ).fetchall():
            out["substitutions"].append({
                "load_id": int(r[1]), "substitute_teacher_id": int(r[2]), "days": _op_int_list(r[3]),
            })
    except Exception:
        pass
    for key, table, col in [
        ("room", "operational_room_unavailability", "room_id"),
        ("teacher", "operational_teacher_unavailability", "teacher_id"),
        ("class", "operational_class_unavailability", "class_id"),
    ]:
        try:
            for r in conn.execute(
                f"SELECT id, {col}, day, slots FROM {table} WHERE {_W} ORDER BY id ASC", (gid,)
            ).fetchall():
                out[key].append({"entity_id": int(r[1]), "day": int(r[2]), "slots": _op_int_list(r[3])})
        except Exception:
            pass
    try:
        for r in conn.execute(
            f"SELECT id, day, slots FROM operational_school_unavailability WHERE {_W} ORDER BY id ASC", (gid,)
        ).fetchall():
            out["school"].append({"day": int(r[1]), "slots": _op_int_list(r[2])})
    except Exception:
        pass
    return out


def _build_passport(conn: sqlite3.Connection, school_path: str) -> Dict[str, Any]:
    """Собрать паспорт из открытого соединения. Read-only."""
    conn.row_factory = sqlite3.Row
    _ensure_readiness(conn)
    settings = read_school_settings(conn)
    lcols = _table_cols(conn, "loads")

    classes: List[Dict[str, Any]] = []
    crows = conn.execute(
        "SELECT c.id, c.grade, c.letter, c.shift, c.size, c.max_lessons_per_day,"
        " c.max_lessons_1, c.max_lessons_2,"
        " c.homeroom_teacher_id, COALESCE(t.name, '') AS hname"
        " FROM classes c LEFT JOIN teachers t ON t.id = c.homeroom_teacher_id"
        " ORDER BY c.grade ASC, c.letter ASC"
    ).fetchall()
    for r in crows:
        classes.append({
            "id": int(r["id"]),
            "name": f"{r['grade']}{r['letter'] or ''}",
            "parallel": int(r["grade"]),
            "letter": r["letter"] or "",
            "shift": int(r["shift"] or 1),
            "max_lessons_per_day": _norm_int(r["max_lessons_per_day"]),
            # КЛ1: лимит уроков в день по сменам (массово по параллели / индивидуально в карточке).
            "max_lessons_1": _norm_int(r["max_lessons_1"]),
            "max_lessons_2": _norm_int(r["max_lessons_2"]),
            "homeroom_teacher_id": _norm_int(r["homeroom_teacher_id"]),
            "homeroom_teacher_name": r["hname"] or "",
            "unavailable": [],
        })
    by_class: Dict[int, List[Dict[str, int]]] = {}
    for u in _load_class_unavailability(conn):
        by_class.setdefault(int(u["class_id"]), []).append(
            {"day": int(u["day"]), "slot": int(u["lesson_no"]) if u["lesson_no"] is not None else 1}
        )
    for c in classes:
        c["unavailable"] = by_class.get(c["id"], [])

    # О4: оперативные правила (жёсткие для решателя). Читаем один раз и раскладываем
    # в те же структуры, что legacy-таблицы, плюс отдельные поля (замены/кабинеты/школа).
    op = _load_operational_rules(conn)
    school_slots = _school_physical_slots(settings)
    by_class_op: Dict[int, List[Dict[str, int]]] = {}
    for u in op.get("class") or []:
        cid = int(u["entity_id"]); day = int(u["day"])
        cls_shift = next((int(c.get("shift") or 1) for c in classes if int(c.get("id") or 0) == cid), 1)
        physical = _class_physical_slots(settings, cls_shift)
        for s in _expand_whole_day(u.get("slots") or [], physical):
            by_class_op.setdefault(cid, []).append({"day": day, "slot": int(s)})
    for c in classes:
        c["unavailable"].extend(by_class_op.get(c["id"], []))

    op_teacher_off: List[Dict[str, int]] = []
    for u in op.get("teacher") or []:
        tid = int(u["entity_id"]); day = int(u["day"])
        for s in _expand_whole_day(u.get("slots") or [], school_slots):
            op_teacher_off.append({"teacher_id": tid, "day": day, "slot": int(s)})
    # О4: оперативная недоступность педагога попадает в общий teacher_off паспорта (жёсткое правило).
    # (extend выполняется ниже, после сборки legacy teacher_off)

    op_room_unavail: List[Dict[str, int]] = []
    for u in op.get("room") or []:
        rid = int(u["entity_id"]); day = int(u["day"])
        for s in _expand_whole_day(u.get("slots") or [], school_slots):
            op_room_unavail.append({"room_id": rid, "day": day, "slot": int(s)})

    op_school_unavail: List[Dict[str, int]] = []
    op_closed_days: List[int] = []
    for u in op.get("school") or []:
        day = int(u["day"])
        slots = u.get("slots") or []
        if not slots:
            # «весь день» закрыт (праздник) — отдельный список для отчёта политики О4.
            if day not in op_closed_days:
                op_closed_days.append(day)
        for s in _expand_whole_day(slots, school_slots):
            op_school_unavail.append({"day": day, "slot": int(s)})

    op_substitutions: List[Dict[str, Any]] = []
    for s in op.get("substitutions") or []:
        op_substitutions.append({
            "load_id": int(s.get("load_id") or 0),
            "substitute_teacher_id": int(s.get("substitute_teacher_id") or 0),
            "days": [int(d) for d in (s.get("days") or []) if int(d) >= 1],
        })

    rooms = [
        {"id": int(r[0]), "name": r[1] or ""}
        for r in conn.execute("SELECT id, name FROM rooms ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
    ]

    teachers = [
        {"id": int(r[0]), "name": r[1] or ""}
        for r in conn.execute("SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC").fetchall()
    ]

    teacher_off = [
        {"teacher_id": int(t["teacher_id"]), "day": int(t["day"]), "slot": int(t["lesson_no"]) if t["lesson_no"] is not None else 1}
        for t in _load_teacher_off(conn, settings)
    ]
    # О4: оперативная недоступность педагога — жёсткое правило для решателя (в общий teacher_off).
    teacher_off.extend(op_teacher_off)

    teacher_rooms = [
        {"teacher_id": int(r[0]), "room_id": int(r[1])}
        for r in conn.execute("SELECT teacher_id, room_id FROM teacher_rooms ORDER BY teacher_id ASC, room_id ASC").fetchall()
    ]

    lessons: List[Dict[str, Any]] = []
    lessons_by_load: Dict[int, int] = {}
    slot_sel = _coalesce_slot(conn)
    pair_sel = "ls.pair_id" if "PAIR_ID" in _table_cols(conn, "lessons") else "NULL"
    # А8: класс урока берём из lesson_class_id, а для нагрузочных уроков (lesson_class_id IS NULL)
    # — из loads.class_id (единый резолв «класс урока», как в get_schedule_class_state). Раньше это
    # был «COALESCE(lesson_class_id, 0)» → класс урока всегда 0, и решатель не видел занятые ячейки класса.
    lesson_class_sel = ("COALESCE(ls.lesson_class_id, l.class_id)" if "LESSON_CLASS_ID" in _table_cols(conn, "lessons")
                        else "l.class_id")
    try:
        for r in conn.execute(
            f"SELECT ls.id, ls.load_id, ls.day, {slot_sel} AS _slot, ls.room_id, {lesson_class_sel} AS _lclass, {pair_sel} AS _pair "
            f"FROM lessons ls LEFT JOIN loads l ON l.id = ls.load_id WHERE ls.grid_id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id') ORDER BY ls.day ASC, _slot ASC, ls.id ASC"
        ).fetchall():
            lid = _norm_int(r["load_id"])
            lessons.append({"load_id": lid, "day": int(r["day"]), "slot": int(r["_slot"]),
                            "room_id": _norm_int(r["room_id"]), "class_id": _norm_int(r["_lclass"]),
                            "pair_id": _norm_int(r["_pair"])})
            if lid is not None:
                lessons_by_load[lid] = lessons_by_load.get(lid, 0) + 1
    except sqlite3.OperationalError as e:
        from backend._cp_debug import cp_debug_log  # noqa: PLC0415
        cp_debug_log(f"autofill: уроки не прочитаны из БД (OperationalError): {e}")

    pair_by_load: Dict[int, int] = {}
    subject_pairs: List[Dict[str, int]] = []
    try:
        for p in conn.execute("SELECT id, class_id, load_a_id, load_b_id FROM subject_pairs ORDER BY id ASC").fetchall():
            pid = int(p["id"]); a = int(p["load_a_id"]); b = int(p["load_b_id"])
            subject_pairs.append({"id": pid, "class_id": int(p["class_id"]), "load_a_id": a, "load_b_id": b})
            pair_by_load[a] = pid
            pair_by_load[b] = pid
    except sqlite3.OperationalError:
        pass

    id_col = "id" if "ID" in lcols else "rowid"
    class_col = _pick(lcols, ("class_id", "cls_id", "id_class", "class")) or "class_id"
    subject_col = _pick(lcols, ("subject_id", "subj_id", "id_subject", "subject")) or "subject_id"
    teacher_col = _pick(lcols, ("teacher_id", "teach_id", "id_teacher", "teacher"))
    hours_col = _pick(lcols, ("hours", "hours_per_week", "weekly_hours", "lessons_per_week")) or "hours"
    pair_mode_col = _pick(lcols, ("pair_mode",))
    double_mode_col = _pick(lcols, ("double_mode",))
    parent_col = _pick(lcols, ("parent_load_id",))
    subgroup_col = _pick(lcols, ("subgroup_label",))
    extra_col = _pick(lcols, ("is_extra",))
    homeroom_col = _pick(lcols, ("teacher_is_homeroom",))

    pm_sel = f"COALESCE(l.{pair_mode_col}, 0) AS pair_mode" if pair_mode_col else "0 AS pair_mode"
    dm_sel = f"COALESCE(l.{double_mode_col}, 0) AS double_mode" if double_mode_col else "0 AS double_mode"
    par_sel = f"l.{parent_col} AS parent_load_id" if parent_col else "NULL AS parent_load_id"
    sub_sel = f"COALESCE(l.{subgroup_col}, '') AS subgroup_label" if subgroup_col else "'' AS subgroup_label"
    ext_sel = f"COALESCE(l.{extra_col}, 0) AS is_extra" if extra_col else "0 AS is_extra"
    hr_sel = f"COALESCE(l.{homeroom_col}, 0) AS teacher_is_homeroom" if homeroom_col else "0 AS teacher_is_homeroom"
    t_sel = f"l.{teacher_col} AS teacher_id" if teacher_col else "NULL AS teacher_id"
    t_join = f"LEFT JOIN teachers t ON t.id = l.{teacher_col}" if teacher_col else "LEFT JOIN teachers t ON 0"
    t_name_sel = "COALESCE(t.name, '') AS teacher_name" if teacher_col else "'' AS teacher_name"

    rows = conn.execute(
        f"SELECT l.{id_col} AS id, l.{class_col} AS class_id, l.{subject_col} AS subject_id,"
        f" {t_sel}, l.{hours_col} AS hours, {pm_sel}, {dm_sel}, {par_sel}, {sub_sel}, {ext_sel}, {hr_sel},"
        f" s.name AS subject_name, COALESCE(s.short_name, '') AS short_name, COALESCE(s.color, '') AS color,"
        f" {t_name_sel}"
        f" FROM loads l JOIN subjects s ON s.id = l.{subject_col}"
        f" {t_join}"
        f" ORDER BY s.name COLLATE NOCASE ASC, l.{id_col} ASC"
    ).fetchall()

    hmap = _homeroom_map(conn)
    loads: List[Dict[str, Any]] = []
    excluded_homeroom = 0
    for r in rows:
        item = dict(r)
        item["id"] = int(item["id"])
        item["class_id"] = int(item["class_id"])
        item["subject_id"] = int(item["subject_id"])
        item["teacher_is_homeroom"] = int(item.get("teacher_is_homeroom") or 0)
        # КЧ1: ЕДИНАЯ точка резолва «класс.рук.» → фамилия классрука класса.
        if item["teacher_is_homeroom"]:
            rtid, rname, unresolved = _resolve_load_teacher(item, hmap)
            item["teacher_id"] = rtid
            item["teacher_name"] = rname or ""
            item["homeroom_unresolved"] = unresolved
        else:
            item["teacher_id"] = _norm_int(item.get("teacher_id"))
            item["teacher_name"] = item.get("teacher_name") or ""
            item["homeroom_unresolved"] = False
        # А1: нагрузки «класс.рук.» без назначенного классрука в паспорт НЕ включаем.
        if item["teacher_is_homeroom"] and item["homeroom_unresolved"]:
            excluded_homeroom += 1
            continue
        hours_total = int(item.get("hours") or 0)
        hours_placed = lessons_by_load.get(item["id"], 0)
        loads.append({
            "id": int(item["id"]),
            "class_id": int(item["class_id"]),
            "subject_id": int(item["subject_id"]),
            "subject_name": item.get("subject_name") or "",
            "short_name": item.get("short_name") or "",
            "color": item.get("color") or "",
            "teacher_id": item["teacher_id"],
            "teacher_name": item["teacher_name"] or "",
            "teacher_is_homeroom": bool(item["teacher_is_homeroom"]),
            "homeroom_unresolved": bool(item["homeroom_unresolved"]),
            "hours_total": hours_total,
            "hours_placed": hours_placed,
            "hours_basket": max(0, hours_total - hours_placed),
            "is_extra": int(item.get("is_extra") or 0),
            "parent_load_id": _norm_int(item.get("parent_load_id")),
            "subgroup_label": item.get("subgroup_label") or "",
            "pair_mode": int(item.get("pair_mode") or 0),
            "double_mode": int(item.get("double_mode") or 0),
            "pair_id": pair_by_load.get(item["id"]),
        })

    n_loads = len(loads)
    n_divisions = sum(1 for l in loads if l["parent_load_id"] is not None)
    hours_total_sum = sum(l["hours_total"] for l in loads)
    hours_placed_sum = sum(l["hours_placed"] for l in loads)
    hours_basket_sum = sum(l["hours_basket"] for l in loads)

    return {
        "schema_version": 1,
        "school_info": {
            "school_name": settings.get("school_name") or "",
            "study_days": list(settings.get("study_days") or []),
            "max_lessons_1": int(settings.get("max_lessons_1") or 0),
            "max_lessons_2": int(settings.get("max_lessons_2") or 0),
            "shift2_start": settings.get("shift2_start"),
            "file_path": school_path or "",
        },
        "classes": classes,
        "rooms": rooms,
        "teachers": teachers,
        "teacher_off": teacher_off,
        "teacher_rooms": teacher_rooms,
        # О4: оперативные правила, которые решатель обязан уважать как жёсткие.
        "operational_substitutions": op_substitutions,          # [{load_id, substitute_teacher_id, days}]
        "operational_room_unavailability": op_room_unavail,    # [{room_id, day, slot}] — кабинет «на ремонте»
        "operational_school_unavailability": op_school_unavail,  # [{day, slot}] — праздник/закрытый день (все классы+кабинеты)
        "operational_closed_days": op_closed_days,              # [day] — дни, закрытые целиком (праздник, О4)
        "loads": loads,
        "lessons": lessons,
        "subject_pairs": subject_pairs,
        "stats": {
            "n_classes": len(classes),
            "n_teachers": len(teachers),
            "n_loads": n_loads,
            "n_divisions": n_divisions,
            "n_teacher_rooms": len(teacher_rooms),
            "n_teacher_off": len(teacher_off),
            "n_lessons": len(lessons),
            "n_subject_pairs": len(subject_pairs),
            "hours_total": hours_total_sum,
            "hours_placed": hours_placed_sum,
            "hours_basket": hours_basket_sum,
            "excluded_homeroom_loads": excluded_homeroom,
        },
    }
    lessons_by_load: Dict[int, int] = {}
    try:
        for r in conn.execute("SELECT id, load_id, day, slot, room_id, lesson_class_id, pair_id FROM lessons WHERE grid_id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id') ORDER BY day ASC, slot ASC, id ASC").fetchall():
            lid = _norm_int(r["load_id"])
            lessons.append({"load_id": lid, "day": int(r["day"]), "slot": int(r["slot"]),
                            "room_id": _norm_int(r["room_id"]), "class_id": _norm_int(r["lesson_class_id"]),
                            "pair_id": _norm_int(r["pair_id"])})
            if lid is not None:
                lessons_by_load[lid] = lessons_by_load.get(lid, 0) + 1
    except sqlite3.OperationalError:
        pass

def _print_passport(passport: Dict[str, Any]) -> None:
    s = passport.get("stats", {})
    si = passport.get("school_info", {})
    print("=== Паспорт школы для решателя ===")
    print(f"Файл: {passport.get('school_info', {}).get('file_path') or '—'}")
    print(f"Настройки шкалы: max_lessons_1={si.get('max_lessons_1')} max_lessons_2={si.get('max_lessons_2')} shift2_start={si.get('shift2_start')}")
    print(f"Классов: {s.get('n_classes')}, педагогов: {s.get('n_teachers')}, нагрузок: {s.get('n_loads')} "
          f"(делений: {s.get('n_divisions')}, исключено «класс.рук.» без классрука: {s.get('excluded_homeroom_loads')})")
    print(f"Закреплений teacher_rooms: {s.get('n_teacher_rooms')}, недоступностей teacher_off: {s.get('n_teacher_off')}")
    print(f"Уроков поставлено: {s.get('n_lessons')}")
    print(f"Часы: всего={s.get('hours_total')}, поставлено={s.get('hours_placed')}, в корзине={s.get('hours_basket')}")
    print(f"Пар предметов: {s.get('n_subject_pairs')}")
    print(f"Сбор: {passport.get('elapsed_sec', 0):.3f} c")


def collect_snapshot(school_path: str) -> Dict[str, Any]:
    """Консольный вход: открыть файл школы, собрать паспорт, напечатать статистику, вернуть его."""
    from backend._cp_debug import cp_debug_log  # noqa: PLC0415

    # Диагностика CP-SAT: значение пути НЕПОСРЕДСТВЕННО перед открытием соединения с БД.
    cp_debug_log(f"collect_snapshot: путь перед sqlite3.connect: {str(school_path)!r}")
    t0 = time.perf_counter()
    conn = sqlite3.connect(str(school_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        passport = _build_passport(conn, school_path)
    finally:
        conn.close()
    passport["elapsed_sec"] = time.perf_counter() - t0
    _print_passport(passport)
    return passport


class AutofillMixin:
    """Снапшот школы для решателя (вызывается из Backend/UI; read-only)."""

    def collect_snapshot(self) -> Dict[str, Any]:
        t0 = time.perf_counter()
        conn, should_close = reuse_school_conn(self)
        try:
            passport = _build_passport(conn, getattr(self, "current_school_path", "") or "")
        finally:
            if should_close:
                conn.close()
        passport["elapsed_sec"] = time.perf_counter() - t0
        _print_passport(passport)
        return passport


def _default_school_path() -> str:
    try:
        cfg_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.json")
        with open(cfg_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        recent = cfg.get("recent") or []
        if recent:
            return recent[0].get("path") or ""
    except Exception:
        pass
    return ""


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    path = sys.argv[1] if len(sys.argv) > 1 else _default_school_path()
    if not path:
        print("Укажите путь к файлу школы: python backend/autofill.py <path.school>")
        sys.exit(1)
    if not os.path.exists(path):
        print(f"Файл школы не найден: {path}")
        sys.exit(1)
    p = collect_snapshot(path)
    sys.exit(0 if (p.get("stats", {}).get("n_loads", -1) >= 0) else 1)

    pair_by_load: Dict[int, int] = {}
    subject_pairs: List[Dict[str, int]] = []
    try:
        for p in conn.execute("SELECT id, class_id, load_a_id, load_b_id FROM subject_pairs ORDER BY id ASC").fetchall():
            pid = int(p["id"]); a = int(p["load_a_id"]); b = int(p["load_b_id"])
            subject_pairs.append({"id": pid, "class_id": int(p["class_id"]), "load_a_id": a, "load_b_id": b})
            pair_by_load[a] = pid
            pair_by_load[b] = pid
    except sqlite3.OperationalError:
        pass