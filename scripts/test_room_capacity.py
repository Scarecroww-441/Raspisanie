# -*- coding: utf-8 -*-
"""Т-ВМ1: автотест вместимости кабинета (спортзал) в CP-SAT. Р-2 как жёсткая верхняя граница + честная причина корзины.
Запуск: raspisanie/Scripts/python.exe scripts/test_room_capacity.py  ->  exit 0 при всех PASSED."""
from __future__ import annotations
import os, sys, tempfile
from collections import Counter
from pathlib import Path
REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
from backend.api import Backend  # noqa: E402


def _sp(name):
    p = Path(tempfile.gettempdir()) / "top1_test" / ("%s_%d.school" % (name, os.getpid()))
    p.parent.mkdir(parents=True, exist_ok=True)
    return str(p)


def _solve(b, **kw):
    res = b.solve_basket(max_time_in_seconds=kw.get("t", 90), with_rooms=True, room_scope="auto", mode=kw.get("mode", "fast"))
    assert isinstance(res, dict), "solve_basket не-dict"
    return res


def _gym_counts(pl, rid):
    c = Counter()
    for p in pl or []:
        p = dict(p)
        if int(p.get("room_id") or 0) == rid:
            c[(int(p.get("day") or 1), int(p.get("slot") or 1))] += 1
    return c


def _placed_load_ids(pl):
    return set(int(p.get("load_id") or 0) for p in (pl or []))


def _close_all_except(b, keep=(1, 1)):
    for d in range(1, 6):
        slots = [s for s in range(1, 9) if not (d == keep[0] and s == keep[1])]
        if slots:
            b.add_operational_rule("school_unavailability", {"day": d, "slots": slots})


def build_base(b, hours=2, gym_cap=4):
    r = b.create_school(_sp("test_vm1_base.school"), {"school_name": "Тест-ВМ1", "study_days": ["Пн", "Вт", "Ср", "Чт", "Пт"], "max_lessons_1": 8})
    assert r.get("ok"), r.get("error")
    gid = int(b.add_room("Спортзал", capacity=gym_cap) or 0)
    t1 = int(b.add_teacher("Физрук 1") or 0); t2 = int(b.add_teacher("Физрук 2") or 0)
    b.add_teacher_room(t1, gid); b.add_teacher_room(t2, gid)
    sid = int(b.add_subject("Физкультура", "Физ-ра") or 0)
    cls = [int(b.add_class(5, L) or 0) for L in ["А", "Б", "В", "Г"]]
    loads = []
    for i, cid in enumerate(cls):
        lr = b.add_load(cid, sid, t1 if i < 2 else t2, hours=hours)
        assert lr.get("ok"), lr.get("error")
        loads.append(int(lr.get("id") or 0))
    b.set_active_grid(1)
    return gid, t1, t2, sid, cls, loads


def build_overflow(b, gym_cap=4, hours=1, bottleneck=True, distinct_teachers=True):
    r = b.create_school(_sp("test_vm1_over.school"), {"school_name": "Тест-ВМ1-Овер", "study_days": ["Пн", "Вт", "Ср", "Чт", "Пт"], "max_lessons_1": 8})
    assert r.get("ok"), r.get("error")
    gid = int(b.add_room("Спортзал", capacity=gym_cap) or 0)
    ncls = 5
    ts = [int(b.add_teacher("Физрук %d" % (i + 1)) or 0) for i in range(ncls)]
    for t_ in ts:
        rr = b.add_teacher_room(t_, gid)
        assert rr.get("ok", True), rr.get("error")
    sid = int(b.add_subject("Физкультура", "Физ-ра") or 0)
    cls = [int(b.add_class(5, chr(1040 + i)) or 0) for i in range(ncls)]
    loads = []
    for i, cid in enumerate(cls):
        lr = b.add_load(cid, sid, ts[i], hours=hours)
        assert lr.get("ok"), lr.get("error")
        loads.append(int(lr.get("id") or 0))
    b.set_active_grid(1)
    if bottleneck:
        _close_all_except(b, (1, 1))
    return gid, ts, sid, cls, loads


def main() -> int:
    results = []

    def check(name, cond, detail=""):
        results.append((name, bool(cond)))
        print(("PASSED  " if cond else "FAILED  ") + name + ((" — " + detail) if detail else ""))

    # --- (а)(б)(в) базовый сценарий Влада: спортзал cap=4, 2 педагога физры по 2 класса, полная неделя
    try:
        b = Backend()
        gid, t1, t2, sid, cls, loads = build_base(b, hours=2, gym_cap=4)
        res = _solve(b)
        pl = res.get("placements") or []
        gc = _gym_counts(pl, gid)
        max_gym = max(gc.values()) if gc else 0
        plids = _placed_load_ids(pl)
        t1_ok = any(lid in plids for lid in loads[0:2])
        t2_ok = any(lid in plids for lid in loads[2:4])
        placed = int(res.get("placed_hours") or 0)
        status = res.get("status")
        check("(а) вместимость зала: ни один слот не превышает capacity=4", max_gym <= 4 and status == "OPTIMAL",
              f"max_gym_per_slot={max_gym} placed={placed} status={status}")
        check("(б) оба педагога физры размещены (часов/ограничений хватает)", t1_ok and t2_ok and placed == 8,
              f"t1={t1_ok} t2={t2_ok} placed={placed}")
        check("(в) зал НЕ добивается до полной вместимости 4 в слоте без причины (размазывание по неделе)",
              max_gym < 4 and placed == 8, f"max_gym_per_slot={max_gym} (ожидалось <4)")
        b.reset_operational_rules()
    except Exception as e:
        check("(а)(б)(в) база: без падения", False, f"{type(e).__name__}: {e}")
        import traceback as _tb
        _tb.print_exc()

    # --- (г) 5-й класс сверх вместимости зала + горлышко (единственный открытый слот) => честная «вместимость зала»
    try:
        b2 = Backend()
        gid2, ts2, sid2, cls2, loads2 = build_overflow(b2, gym_cap=4, hours=1, bottleneck=True, distinct_teachers=True)
        res2 = _solve(b2)
        pl2 = res2.get("placements") or []
        gc2 = _gym_counts(pl2, gid2)
        max_gym2 = max(gc2.values()) if gc2 else 0
        placed2 = int(res2.get("placed_hours") or 0)
        remaining2 = int(res2.get("remaining_hours") or 0)
        msg = str(res2.get("message") or "")
        unplaced = res2.get("unplaced") or []
        low = msg.lower()
        adv_low = " ".join(str(u.get("advice") or "") for u in unplaced).lower()
        both_low = low + " " + adv_low
        reason_honest = ("вместимост" in both_low) and ("спортзал" in both_low or "зала" in both_low or "кабинет" in both_low)
        check("(г) вместимость — жёсткий потолок: в слоте зала не больше capacity=4", max_gym2 <= 4, f"max_gym_per_slot={max_gym2}")
        check("(г) capacity как реальная верхняя граница — ровно 4 помещаются (5-й класс отсекается потолком)",
              placed2 == 4, f"placed={placed2} (ожидалось 4: cap=4, 5-й класс сверх вместимости)")
        check("(г) честная корзина: 5-й час не влез (remaining>0), не тихий успех и не падение",
              placed2 < 5 and remaining2 >= 1 and not (res2.get("ok") and remaining2 == 0),
              f"ok={res2.get('ok')} placed={placed2} remaining={remaining2}")
        check("(г) честная причина в отчёте корзины вида «вместимость зала»",
              reason_honest and len(unplaced) >= 1,
              f"вместимост={'вместимост' in low} спортзал={'спортзал' in low} unplaced_n={len(unplaced)}")
    except Exception as e:
        check("(г) overflow: без падения", False, f"{type(e).__name__}: {e}")
        import traceback as _tb2
        _tb2.print_exc()

    failed = [n for n, ok in results if not ok]
    print("\n" + "=" * 60)
    print(f"ИТОГ: {len(results)} пунктов, FAILED: {len(failed)}")
    for n in failed:
        print("  FAILED: " + n)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())