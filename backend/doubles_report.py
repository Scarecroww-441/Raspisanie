# -*- coding: utf-8 -*-
"""А9v3 (п.3/п.4): почему у «любит»-нагрузки не сложилась двойка.

Read-only разбор паспорта школы + размещений решателя. Ничего не пишет в БД/модель.
Причины — ровно из списка задачи:
  - «нет соседних свободных слотов у класса»
  - «педагог занят в соседнем слоте»
  - «кабинет занят»
  - «слоты через стык смен»
Строка отчёта: «Труд 5А: двойка не сложилась - педагог занят в соседнем слоте».
"""

from typing import Any, Dict, List, Optional, Tuple


def _norm_int(v: Any, default: Optional[int] = None) -> Optional[int]:
    if v is None:
        return default
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _day_indices(school_info: Dict[str, Any]) -> List[int]:
    days = school_info.get("study_days") or []
    n = len(days) if isinstance(days, (list, tuple)) else 0
    if n <= 0:
        n = 5
    return list(range(1, n + 1))


def _shift_slots(school_info: Dict[str, Any], shift: int) -> List[int]:
    raw_s2 = school_info.get("shift2_start")
    m1 = int(school_info.get("max_lessons_1") or 0)
    m2 = int(school_info.get("max_lessons_2") or 0)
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


def _same_shift_adjacent(a: int, b: int, s2: Optional[int]) -> bool:
    """Соседние физические слоты одной смены (не через стык shift2_start)."""
    return b - a == 1 and not (s2 is not None and sorted((a, b)) == [s2 - 1, s2])


def _load_is_love(l: Dict[str, Any]) -> bool:
    """А9v3: нагрузка «любит» двойки — по флагу решателя double_mode=2 ЛИБО по
    историческому pair_mode=2 («обязательно»), который UI писал до А9v3."""
    try:
        return int(l.get("double_mode") or 0) == 2 or int(l.get("pair_mode") or 0) == 2
    except Exception:
        return False
def _double_reasons(snapshot: Dict[str, Any], placements: List[Dict[str, int]]) -> List[str]:
    reasons: List[str] = []
    try:
        loads = snapshot.get("loads") or []
        classes = snapshot.get("classes") or []
        lessons = snapshot.get("lessons") or []
        si = snapshot.get("school_info") or {}
        days = _day_indices(si)
        s2_raw = si.get("shift2_start")
        s2 = int(s2_raw) if s2_raw not in (None, "", "None", "null") else None
        class_shift: Dict[int, int] = {int(c["id"]): int(c.get("shift") or 1) for c in classes}
        class_slots: Dict[int, List[int]] = {cid: _shift_slots(si, sh) for cid, sh in class_shift.items()}

        class_unavail = set()
        for c in classes:
            cid = int(c["id"])
            for u in c.get("unavailable") or []:
                try:
                    class_unavail.add((cid, int(u["day"]), int(u["slot"])))
                except Exception:
                    pass
        class_occ = set()
        for ls in lessons:
            try:
                class_occ.add((int(ls.get("class_id") or 0), int(ls.get("day") or 1), int(ls.get("slot") or 1)))
            except Exception:
                pass
        teacher_occ = set()
        for ls in lessons:
            try:
                tid = int(ls.get("teacher_id") or 0)
                if tid:
                    teacher_occ.add((tid, int(ls.get("day") or 1), int(ls.get("slot") or 1)))
            except Exception:
                pass
        teacher_off = set()
        for t in (snapshot.get("teacher_off") or []):
            try:
                tid = int(t.get("teacher_id") or 0)
                if tid:
                    teacher_off.add((tid, int(t.get("day") or 1), int(t.get("slot") or 1)))
            except Exception:
                pass
        fixed_room_occ = set()
        for ls in lessons:
            try:
                rid = _norm_int(ls.get("room_id"))
                if rid is not None:
                    fixed_room_occ.add((rid, int(ls.get("day") or 1), int(ls.get("slot") or 1)))
            except Exception:
                pass
        teacher_rooms_by_teacher: Dict[int, set] = {}
        for tr in (snapshot.get("teacher_rooms") or []):
            tid = _norm_int(tr.get("teacher_id")); rid = _norm_int(tr.get("room_id"))
            if tid is not None and rid is not None:
                teacher_rooms_by_teacher.setdefault(tid, set()).add(rid)
        with_rooms = bool(snapshot.get("rooms") or [])

        by_load: Dict[int, List[Tuple[int, int]]] = {}
        for ls in lessons:
            lid = _norm_int(ls.get("load_id"))
            if lid is not None:
                by_load.setdefault(lid, []).append((int(ls.get("day") or 1), int(ls.get("slot") or 1)))
        for p in placements or []:
            lid = _norm_int(p.get("load_id"))
            if lid is not None:
                by_load.setdefault(lid, []).append((int(p.get("day") or 1), int(p.get("slot") or 1)))

        def _double_formed(slots: List[Tuple[int, int]]) -> bool:
            by_day: Dict[int, List[int]] = {}
            for d, s in slots:
                by_day.setdefault(d, []).append(s)
            for d, ss in by_day.items():
                for a in ss:
                    for b in ss:
                        if b > a and _same_shift_adjacent(a, b, s2):
                            return True
            return False
        for l in loads:
            try:
                lid = int(l["id"])
            except Exception:
                continue
            if not _load_is_love(l):
                continue
            basket = max(0, int(l.get("hours_basket") or 0))
            if basket < 2:
                continue
            slots = by_load.get(lid, [])
            if _double_formed(slots):
                continue
            cid = int(l.get("class_id") or 0)
            tid = _norm_int(l.get("teacher_id"))
            cls_name = next((str(c.get("name") or "") for c in classes if int(c.get("id") or 0) == cid), "")
            subj = str(l.get("subject_name") or "урок").strip() or "урок"
            cls_name = cls_name.strip() or f"класс {cid}"
            slots_c = class_slots.get(cid, [])
            free_by_day: Dict[int, List[int]] = {}
            for d in days:
                free = [s for s in slots_c
                        if (cid, d, s) not in class_unavail and (cid, d, s) not in class_occ]
                if free:
                    free_by_day[d] = free
            phys_pairs: List[Tuple[int, int, int]] = []
            same_pairs: List[Tuple[int, int, int]] = []
            for d, free in free_by_day.items():
                for i in range(len(free) - 1):
                    a, b = free[i], free[i + 1]
                    if b - a == 1:
                        phys_pairs.append((d, a, b))
                        if _same_shift_adjacent(a, b, s2):
                            same_pairs.append((d, a, b))
            if not same_pairs:
                if phys_pairs and s2 is not None and all(sorted((a, b)) == [s2 - 1, s2] for _, a, b in phys_pairs):
                    reason = "слоты через стык смен"
                else:
                    reason = "нет соседних свободных слотов у класса"
            else:
                t_ok = [(d, a, b) for (d, a, b) in same_pairs
                        if tid is not None
                        and (tid, d, a) not in teacher_occ and (tid, d, a) not in teacher_off
                        and (tid, d, b) not in teacher_occ and (tid, d, b) not in teacher_off]
                if not t_ok:
                    reason = "педагог занят в соседнем слоте"
                elif with_rooms:
                    t_rooms = teacher_rooms_by_teacher.get(tid, set()) if tid is not None else set()
                    if t_rooms:
                        r_ok = [(d, a, b) for (d, a, b) in t_ok
                                if all((rid, d, a) not in fixed_room_occ and (rid, d, b) not in fixed_room_occ
                                       for rid in t_rooms)]
                        if not r_ok:
                            reason = "кабинет занят"
                        else:
                            reason = "нет соседних свободных слотов у класса"
                    else:
                        reason = "нет соседних свободных слотов у класса"
                else:
                    reason = "нет соседних свободных слотов у класса"
            reasons.append(f"{subj} {cls_name}: двойка не сложилась - {reason}")
    except Exception as e:
        try:
            reasons.append(f"разбор двоек не посчитан ({e})")
        except Exception:
            pass
    return reasons


def _print_double_reasons(snapshot: Dict[str, Any], placements: List[Dict[str, int]]) -> List[str]:
    lines = _double_reasons(snapshot, placements)
    for line in lines:
        print(f"[solver] двойка: {line}")
    return lines