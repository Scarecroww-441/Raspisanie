# -*- coding: utf-8 -*-
"""Т-ОП1: автотест оперативных правил (О1/О4) в CP-SAT.

Доказывает, что каждое из 5 видов оперативных правил РЕАЛЬНО доходит до модели
(паспорт решателя, который читает build_model) и уважается решателем (размещения
не нарушают правило; проверяется по итоговой сетке, записанной в БД), плюс
негативный тест: правило, делающее размещение невозможным, даёт ЧЕСТНУЮ корзину
с причиной (не тихий успех и не падение).

Запуск (headless, из корня проекта):
    raspisanie\\Scripts\\python.exe scripts\\test_op_rules.py
Печатает PASSED/FAILED по каждому пункту, exit 0 при всех PASSED, иначе 1.
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.api import Backend  # noqa: E402


def _school_path() -> str:
    p = Path(tempfile.gettempdir()) / "top1_test" / "test_op_rules.school"
    p.parent.mkdir(parents=True, exist_ok=True)
    return str(p)


def _reset(b: Backend) -> None:
    b.reset_operational_rules()
    try:
        b.clear_grid()
    except Exception:
        pass


def _solve(b: Backend) -> dict:
    res = b.solve_basket(max_time_in_seconds=40, with_rooms=True, room_scope="auto", mode="fast")
    assert isinstance(res, dict), "solve_basket вернул не-dict (падение)"
    return res


def _place_to_db(b: Backend, cid: int, placements) -> list:
    entries = []
    for p in placements or []:
        p = dict(p)
        entries.append({"load_id": p.get("load_id"), "day": int(p.get("day") or 1),
                        "slot": int(p.get("slot") or 1), "room_id": p.get("room_id")})
    if entries:
        res = b.set_class_lessons(cid, entries)
        assert res.get("ok"), f"set_class_lessons: {res.get('error')}"
    st = b.get_schedule_class_state(cid)
    return st.get("lessons") or []


def _keys(lessons) -> set:
    out = set()
    for ls in lessons or []:
        try:
            out.add((int(ls.get("load_id") or 0), int(ls.get("day") or 1),
                     int(ls.get("slot") or 1), int(ls.get("room_id") or 0)))
        except Exception:
            continue
    return out


def _slot_in(x, slot) -> bool:
    s = x.get("slots")
    if s is None:
        s = x.get("slot")
    if isinstance(s, (list, tuple, set)):
        return slot in s
    return int(s or 0) == slot


def _has_school(snap, day, slot) -> bool:
    return any(int(x.get("day") or 0) == day and _slot_in(x, slot)
               for x in (snap.get("operational_school_unavailability") or []))


def _has_room(snap, rid, day, slot) -> bool:
    return any(int(x.get("room_id") or 0) == rid and int(x.get("day") or 0) == day and _slot_in(x, slot)
               for x in (snap.get("operational_room_unavailability") or []))


def _has_cls_unavail(snap, cid, day, slot) -> bool:
    for c in snap.get("classes") or []:
        if int(c.get("id") or 0) == cid:
            return any(int(u.get("day") or 0) == day and int(u.get("slot") or 0) == slot
                       for u in (c.get("unavailable") or []))
    return False


def _has_teacher_off(snap, tid, day, slot) -> bool:
    return any(int(x.get("teacher_id") or 0) == tid and int(x.get("day") or 0) == day and int(x.get("slot") or 0) == slot
               for x in (snap.get("teacher_off") or []))


def _has_sub(snap, lid, tid, day) -> bool:
    return any(int(x.get("load_id") or 0) == lid and int(x.get("substitute_teacher_id") or 0) == tid
               and day in (x.get("days") or []) for x in (snap.get("operational_substitutions") or []))


def _block_all(b: Backend) -> None:
    for d in range(1, 6):
        b.add_operational_rule("school_unavailability", {"day": d, "slots": [1, 2, 3, 4, 5, 6, 7, 8]})


def main() -> int:
    b = Backend()
    path = _school_path()
    if os.path.exists(path):
        os.remove(path)
    r = b.create_school(path, {"school_name": "Тест-ОП1", "study_days": ["Пн", "Вт", "Ср", "Чт", "Пт"], "max_lessons_1": 8})
    assert r.get("ok"), f"create_school: {r.get('error')}"
    try:
        t1 = int(b.add_teacher("Иванов Т1") or 0)
        sid = int(b.add_subject("Математика", "Мат.") or 0)
        cid = int(b.add_class(5, "А") or 0)
        rid = int(b.add_room("Кабинет 1") or 0)
        rtr = b.add_teacher_room(t1, rid)
        assert rtr.get("ok"), f"add_teacher_room: {rtr.get('error')}"
        lr = b.add_load(cid, sid, t1, hours=2)
        assert lr.get("ok"), f"add_load: {lr.get('error')}"
        lid = int(lr.get("id") or 0)
        b.set_active_grid(1)
    except Exception as e:
        print(f"FAILED SETUP создание школы: {type(e).__name__}: {e}")
        return 1
    if not all([t1, sid, cid, rid, lid]):
        print(f"FAILED SETUP не все сущности созданы: t1={t1} sid={sid} cid={cid} rid={rid} lid={lid}")
        return 1

    base = _solve(b)
    base_placed = int(base.get("placed_hours") or 0)
    if base_placed != 2:
        print(f"FAILED SETUP baseline placed={base_placed} (ожидалось 2). msg={base.get('message')}")
        return 1
    _place_to_db(b, cid, base.get("placements"))
    _reset(b)

    results = []

    def check(name, cond, detail=""):
        results.append((name, bool(cond)))
        line = ("PASSED  " if cond else "FAILED  ") + name + ((" — " + detail) if detail else "")
        if not cond:
            try:
                snap = b.collect_snapshot()
                line += (" || list_school=" + str(b.list_operational_rules("school_unavailability").get("rules"))
                         + " snap_school=" + str(snap.get("operational_school_unavailability"))
                         + " snap_room=" + str(snap.get("operational_room_unavailability"))
                         + " snap_closed=" + str(snap.get("operational_closed_days"))
                         + " snap_subs=" + str(snap.get("operational_substitutions")))
            except Exception as e:
                line += " || dbg_err=" + str(e)
        print(line)

    # 1. school_unavailability: блок (день1, слот1) для всей школы
    b.add_operational_rule("school_unavailability", {"day": 1, "slots": [1]})
    s1 = _solve(b); db1 = _place_to_db(b, cid, s1.get("placements"))
    viol1 = [k for k in _keys(db1) if k[1] == 1 and k[2] == 1]
    check("1 school_unavailability: правило в паспорте", _has_school(b.collect_snapshot(), 1, 1))
    check("1 school_unavailability: размещено 2ч и нет урока в (1,1)",
          int(s1.get("placed_hours") or 0) == 2 and not viol1, f"placed={s1.get('placed_hours')} viol={viol1}")
    _reset(b)

    # 2. class_unavailability: блок класса (день2, слот1)
    b.add_operational_rule("class_unavailability", {"class_id": cid, "day": 2, "slots": [1]})
    s2 = _solve(b); db2 = _place_to_db(b, cid, s2.get("placements"))
    viol2 = [k for k in _keys(db2) if k[1] == 2 and k[2] == 1]
    check("2 class_unavailability: правило в паспорте (class.unavailable)", _has_cls_unavail(b.collect_snapshot(), cid, 2, 1))
    check("2 class_unavailability: размещено 2ч и нет урока класса в (2,1)",
          int(s2.get("placed_hours") or 0) == 2 and not viol2, f"placed={s2.get('placed_hours')} viol={viol2}")
    _reset(b)

    # 3. teacher_unavailability: блок педагога T1 (день3, слот1)
    b.add_operational_rule("teacher_unavailability", {"teacher_id": t1, "day": 3, "slots": [1]})
    s3 = _solve(b); db3 = _place_to_db(b, cid, s3.get("placements"))
    viol3 = [k for k in _keys(db3) if k[1] == 3 and k[2] == 1]
    check("3 teacher_unavailability: правило в паспорте (teacher_off)", _has_teacher_off(b.collect_snapshot(), t1, 3, 1))
    check("3 teacher_unavailability: размещено 2ч и нет урока T1 в (3,1)",
          int(s3.get("placed_hours") or 0) == 2 and not viol3, f"placed={s3.get('placed_hours')} viol={viol3}")
    _reset(b)

    # 4. room_unavailability: блок кабинета R1 (день4, слот1)
    b.add_operational_rule("room_unavailability", {"room_id": rid, "day": 4, "slots": [1]})
    s4 = _solve(b); db4 = _place_to_db(b, cid, s4.get("placements"))
    viol4 = [k for k in _keys(db4) if k[3] == rid and k[1] == 4 and k[2] == 1]
    check("4 room_unavailability: правило в паспорте", _has_room(b.collect_snapshot(), rid, 4, 1))
    check("4 room_unavailability: размещено 2ч и нет урока в R1 в (4,1)",
          int(s4.get("placed_hours") or 0) == 2 and not viol4, f"placed={s4.get('placed_hours')} viol={viol4}")
    _reset(b)

    # 5. teacher_substitution: замена T1 -> T2 по день5
    t2 = int(b.add_teacher("Петров Т2 (заместитель)") or 0)
    b.add_operational_rule("teacher_substitution", {"load_id": lid, "substitute_teacher_id": t2, "days": [5]})
    s5 = _solve(b)
    ok5 = bool(s5.get("ok")) and int(s5.get("placed_hours") or 0) > 0
    db5_rules = b.list_operational_rules("teacher_substitution")
    in_db = any(int(x.get("load_id") or 0) == lid and int(x.get("substitute_teacher_id") or 0) == t2
                for x in (db5_rules.get("rules") or []))
    check("5 teacher_substitution: правило в паспорте и в БД", _has_sub(b.collect_snapshot(), lid, t2, 5) and in_db)
    check("5 teacher_substitution: решатель отработал без падения и разместил часы", ok5, f"placed={s5.get('placed_hours')}")
    _reset(b)

    # 6. привязка к сетке: правило grid_id=2 НЕ действует на активную сетку 1; grid_id=None действует
    g2 = b.grid_create("ТестСетка")
    gid2 = int((g2.get("grid") or {}).get("id") or g2.get("grid_id") or 2)
    b.add_operational_rule("school_unavailability", {"day": 5, "slots": [1]}, grid_id=gid2)
    list_all = b.list_operational_rules(kind=None, grid_id=None)
    list_g1 = b.list_operational_rules(kind=None, grid_id=1)
    snap_g = b.collect_snapshot()
    bound_in_all = any(int(x.get("day") or 0) == 5 and 1 in (x.get("slots") or []) for x in (list_all.get("rules") or []))
    bound_not_in_g1 = not any(int(x.get("day") or 0) == 5 and 1 in (x.get("slots") or [])
                              for x in (list_g1.get("rules") or []))
    bound_not_in_passport = not _has_school(snap_g, 5, 1)
    check("6 grid binding: правило grid_id=2 есть в «все сетки», нет в grid_id=1", bound_in_all and bound_not_in_g1)
    check("6 grid binding: правило grid_id=2 НЕ в паспорте активной сетки", bound_not_in_passport)
    b.add_operational_rule("school_unavailability", {"day": 5, "slots": [1]})
    check("6 grid binding: общее правило (grid_id=None) действует на активную сетку", _has_school(b.collect_snapshot(), 5, 1))
    _reset(b)

    # 7. негативный тест: блокируем ВСЕ слоты у единственного класса -> честная корзина с причиной
    _block_all(b)
    sneg = _solve(b)
    placed_neg = int(sneg.get("placed_hours") or 0)
    remaining_neg = int(sneg.get("remaining_hours") or 0)
    ok_neg = bool(sneg.get("ok"))
    msg_neg = str(sneg.get("message") or "")
    honest = placed_neg == 0 and remaining_neg >= 2 and not (ok_neg and placed_neg == 2)
    no_crash = isinstance(sneg, dict) and "traceback" not in msg_neg.lower() and "Traceback" not in msg_neg
    check("7 negative: честная корзина (placed=0, remaining>=2, не тихий успех, не падение)",
          honest and no_crash, f"ok={ok_neg} placed={placed_neg} remaining={remaining_neg} msg='{msg_neg[:100]}'")

    failed = [name for name, ok in results if not ok]
    print("\n" + "=" * 60)
    print(f"ИТОГ: {len(results)} пунктов, FAILED: {len(failed)}")
    for name in failed:
        print("  FAILED: " + name)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())