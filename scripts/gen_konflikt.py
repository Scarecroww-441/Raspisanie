"""Генератор «гиперконфликтной» школы для headless-смоука (`main.py --smoke`).

Создаёт временный файл школы (.school) с избытком часов относительно доступных
слотов/кабинетов, чтобы CP-SAT гарантированно имел что расставлять (placed > 0)
и при этом часть часов оставалась неразмещённой (конфликт). Детерминирован:
состав школы не зависит от сидa (сид принят ради совместимости со смоуком).

Использование (из смоука):
    conn, meta = gen_konflikt.build(str(school_path), 1000)
    # meta = {"n_loads": int, "hours": int}
"""

from __future__ import annotations

import os
import pathlib
import sqlite3


SUBJECTS = ["Математика", "Физика", "Русский язык", "Литература"]
TEACHERS = ["Смоук Т1", "Смоук Т2"]
ROOMS = ["Каб 1", "Каб 2"]
CLASSES = [(1, "А"), (2, "А")]  # (параллель, буква)
HOURS_PER_LOAD = 16
DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт"]
MAX_LESSONS_1 = 8


def _subject_teacher_map():
    """Т1 ведёт первые два предмета, Т2 — последние два."""
    return {0: 0, 1: 0, 2: 1, 3: 1}


def build(path: str, seed: int = 1000):
    school = pathlib.Path(path)
    if school.exists():
        try:
            school.unlink()
        except OSError:
            pass
    school.parent.mkdir(parents=True, exist_ok=True)

    from backend.api import Backend
    from backend.db import DEFAULT_STUDY_DAYS, open_school_conn

    b = Backend()
    res = b.create_school(
        str(school),
        {
            "school_name": "Смоук-школа",
            "study_days": list(DEFAULT_STUDY_DAYS),
            "max_lessons_1": MAX_LESSONS_1,
        },
    )
    if not res.get("ok"):
        raise RuntimeError(f"create_school failed: {res.get('error')}")

    room_ids = [b.add_room(name) for name in ROOMS]
    subject_ids = [b.add_subject(name) for name in SUBJECTS]

    t_map = _subject_teacher_map()
    teacher_ids = []
    for ti, tname in enumerate(TEACHERS):
        subj_ids = [subject_ids[i] for i, t in t_map.items() if t == ti]
        room_ids_for = [room_ids[ti]] if ti < len(room_ids) else []
        teacher_ids.append(b.add_teacher(tname, subject_ids=subj_ids, room_ids=room_ids_for))

    class_ids = [b.add_class(grade, letter) for grade, letter in CLASSES]

    n_loads = 0
    total_hours = 0
    for cid in class_ids:
        for si in range(len(subject_ids)):
            tid = teacher_ids[t_map[si]]
            r = b.add_load(cid, subject_ids[si], tid, hours=HOURS_PER_LOAD)
            if r.get("ok"):
                n_loads += 1
                total_hours += HOURS_PER_LOAD

    conn = open_school_conn(str(school), init=False)[0]
    conn.commit()
    return conn, {"n_loads": n_loads, "hours": total_hours}


if __name__ == "__main__":
    import sys

    p = sys.argv[1] if len(sys.argv) > 1 else "smoke_temp.school"
    c, m = build(p, 1000)
    print(f"gen_konflikt: built {p} n_loads={m['n_loads']} hours={m['hours']}")
    c.close()