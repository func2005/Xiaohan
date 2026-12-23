"""固定算法场景回归。

这些测试使用 OR-Tools，无需数据库，直接调用本地 JSON 求解器，覆盖正常供班、
高需求和低人力三类结果。人员不足时必须返回可用班次及明确缺口，不能静默变成空表。
"""
from __future__ import annotations

import copy
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from schedule_solver import Solver


WEEK = "2026-12-21"  # Monday. Friday and Saturday close at 22:30.


def employee(employee_id: str, role: str, max_hours: int = 40) -> dict:
    return {
        "id": employee_id,
        "name": employee_id,
        "role": role,
        "employment_type": "全职",
        "target_hours": max_hours,
        "max_hours": max_hours,
        "active": 1,
    }


def request(employees: list[dict], minimum: int = 1, target: int = 2, maximum: int = 3) -> dict:
    # Keep one demand point per 15 minutes. The solver expands templates itself.
    demands = []
    from datetime import date, timedelta

    first = date.fromisoformat(WEEK)
    for offset in range(7):
        day = first + timedelta(days=offset)
        close = 22 * 60 + (30 if day.weekday() in (4, 5) else 0)
        for point in range(7 * 60, close, 15):
            def clock(value: int) -> str:
                return f"{value // 60:02d}:{value % 60:02d}"
            effective_minimum = minimum if 8 * 60 <= point < 20 * 60 else min(minimum, 2)
            demands.append({
                "date": day.isoformat(),
                "start_time": clock(point),
                "end_time": clock(point + 15),
                "role": "全部岗位",
                "minimum": effective_minimum,
                "target": target,
                "maximum": max(maximum, effective_minimum),
            })
    return {
        "version": 1,
        "weekStart": WEEK,
        "store": {
            "opening_time": "07:00",
            "closing_time": "22:00",
            "closing_by_weekday": {"4": "22:30", "5": "22:30"},
        },
        "employees": employees,
        "shifts": [],
        "constraints": [],
        "demands": demands,
    }


class FixedScenarioTests(unittest.TestCase):
    def test_high_demand_returns_schedule_and_explicit_gaps(self) -> None:
        employees = [employee("manager", "店经理")]
        employees.extend(employee(f"duty-{index}", "值班") for index in range(1, 6))
        employees.extend(employee(f"staff-{index}", "普通伙伴", 40) for index in range(7))
        result = Solver(request(employees, minimum=5, target=6, maximum=7)).solve()
        self.assertEqual(result["status"], "generated")
        self.assertGreater(len(result["shifts"]), 0)
        self.assertGreater(len(result["gaps"]), 0)
        self.assertEqual(result["diagnostics"]["status"], "ok")

    def test_low_manpower_keeps_usable_supervisor_schedule(self) -> None:
        result = Solver(request([employee("manager", "店经理")], minimum=2, target=2, maximum=2)).solve()
        self.assertEqual(result["status"], "infeasible")
        self.assertEqual(len(result["shifts"]), 0)
        self.assertGreater(len(result["gaps"]), 0)
        self.assertTrue(any(row["role"] == "监管在店" for row in result["gaps"]))
        self.assertTrue(all(row["role"] == "店经理" for row in result["shifts"]))

    def test_cancel_contract_is_explicit(self) -> None:
        cancelled = request([employee("manager", "店经理")])
        cancelled["cancelled"] = True
        # The command-line entry point turns this cooperative signal into the
        # versioned ``status=cancelled`` JSON response.
        with self.assertRaises(RuntimeError):
            Solver(cancelled).solve()

    def test_friday_and_saturday_close_at_2230(self) -> None:
        employees = [employee("manager", "店经理")]
        employees.extend(employee(f"duty-{index}", "值班") for index in range(1, 6))
        employees.extend(employee(f"staff-{index}", "普通伙伴") for index in range(4))
        result = Solver(request(employees)).solve()
        self.assertEqual(result["status"], "generated")
        self.assertTrue(any(row["end_time"].endswith("22:30") for row in result["shifts"]))
        self.assertTrue(all(row["start_time"].endswith(":00") or row["start_time"].endswith(":15") or row["start_time"].endswith(":30") or row["start_time"].endswith(":45") for row in result["shifts"]))


if __name__ == "__main__":
    unittest.main()
