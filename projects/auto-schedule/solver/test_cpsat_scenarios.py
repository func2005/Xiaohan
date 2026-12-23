"""CP-SAT fixed scenarios for the store defaults."""
from __future__ import annotations

import unittest
import pathlib
import sys
from datetime import date, timedelta

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from schedule_solver import Solver


WEEK = date(2026, 12, 21)


def make_request(people, minimum=1, target=2, maximum=3, timeout_ms=12000):
    demands = []
    for offset in range(7):
        day = WEEK + timedelta(days=offset)
        close = 22 * 60 + (30 if day.weekday() in (4, 5) else 0)
        for point in range(7 * 60, close, 15):
            effective_minimum = minimum if point >= 8 * 60 and point < 20 * 60 else min(minimum, 2)
            demands.append({
                "date": day.isoformat(),
                "start_time": f"{day.isoformat()}T{point // 60:02d}:{point % 60:02d}",
                "end_time": f"{day.isoformat()}T{(point + 15) // 60:02d}:{(point + 15) % 60:02d}",
                "role": "all", "minimum": effective_minimum, "target": target, "maximum": max(maximum, effective_minimum),
            })
    return {"version": 1, "weekStart": WEEK.isoformat(), "timeoutMs": timeout_ms,
            "store": {"opening_time": "07:00", "closing_time": "22:00",
                      "closing_by_weekday": {"4": "22:30", "5": "22:30"}},
            "employees": people, "demands": demands, "shifts": [], "constraints": []}


def people_with_supervisors(regular=7):
    roles = ["manager"] + ["duty"] * 5 + ["regular"] * regular + ["flex"]
    return [{"id": f"e{index}", "role": role, "target_hours": 32 if role == "regular" else 40,
             "max_hours": 40, "hourly_rate": 20} for index, role in enumerate(roles)]


class CpsatScenarioTests(unittest.TestCase):
    def test_default_store_has_full_supervisor_coverage(self):
        result = Solver(make_request(people_with_supervisors())).solve()
        self.assertEqual(result["status"], "generated")
        self.assertFalse([gap for gap in result["gaps"] if gap["role"] == "监管在店"])
        self.assertTrue(result["diagnostics"]["stages"])

    def test_high_demand_keeps_best_effort_and_reports_gaps(self):
        result = Solver(make_request(people_with_supervisors(), minimum=5, target=6, maximum=7)).solve()
        self.assertEqual(result["status"], "generated")
        self.assertGreater(len(result["gaps"]), 0)
        self.assertFalse([gap for gap in result["gaps"] if gap["role"] == "监管在店"])

    def test_low_supervisor_staffing_is_infeasible(self):
        people = [{"id": "manager", "role": "manager", "target_hours": 40, "max_hours": 40}]
        result = Solver(make_request(people, minimum=1, target=1, maximum=2)).solve()
        self.assertEqual(result["status"], "infeasible")
        self.assertTrue(any(gap["role"] == "监管在店" for gap in result["gaps"]))

    def test_low_regular_staffing_commits_best_effort_gaps(self):
        people = [{"id": "manager", "role": "manager", "target_hours": 40, "max_hours": 40}]
        people.extend({"id": f"duty{i}", "role": "duty", "target_hours": 40, "max_hours": 40} for i in range(1, 6))
        people.extend({"id": f"partner{i}", "role": "regular", "max_hours": 40} for i in range(4))
        result = Solver(make_request(people, minimum=3, target=3, maximum=4)).solve()
        self.assertEqual(result["status"], "generated")
        self.assertTrue(any(gap["role"] == "all" for gap in result["gaps"]))
        self.assertFalse(any(gap["role"] == "监管在店" for gap in result["gaps"]))

    def test_one_hundred_people_pressure_case_is_bounded(self):
        roles = ["manager"] + ["duty"] * 5 + ["regular"] * 93 + ["flex"]
        people = [{"id": f"e{index}", "role": role, "target_hours": 20, "max_hours": 40,
                   "hourly_rate": 20} for index, role in enumerate(roles)]
        result = Solver(make_request(people, minimum=2, target=3, maximum=4, timeout_ms=20000)).solve()
        self.assertEqual(result["status"], "generated")
        self.assertLessEqual(result["diagnostics"]["elapsedMs"], 20000)
        self.assertGreaterEqual(len(result["diagnostics"]["stages"]), 1)


if __name__ == "__main__":
    unittest.main()
