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
    def test_template_beats_builtin_without_sacrificing_minimum_coverage(self):
        request = make_request(people_with_supervisors())
        request["store"].update(priority_order=["templates", "cost"], cost_optimization=0)
        request["templates"] = [{
            "role_scope": "普通伙伴", "category": "早班", "priority": 70,
            "start_time": "07:00", "end_time": "15:00", "break_start": "11:00", "break_end": "11:30",
        }]
        result = Solver(request).solve()
        self.assertEqual(result["status"], "generated")
        self.assertFalse(result["gaps"])
        matches = [s for s in result["shifts"] if s["role"] == "regular"
                   and [s[k][-5:] if s[k] else None for k in ("start_time", "end_time", "break_start", "break_end")]
                   == ["07:00", "15:00", "11:00", "11:30"]]
        self.assertEqual(len(matches), 7)
        self.assertEqual(result["diagnostics"]["templateMatches"], 7)
        self.assertNotIn("cost", [step["stage"] for step in result["diagnostics"]["stages"]])

    def test_cost_flag_and_template_scope(self):
        request = make_request(people_with_supervisors())
        request["templates"] = [
            {"category": "早班", "role_scope": "值班", "start_time": "08:00", "end_time": "15:00",
             "employment_type_scope": "全职", "priority": 80},
            {"category": "高峰班", "role_scope": "灵工", "start_time": "11:00", "end_time": "13:00"},
            {"category": "中间班", "role_scope": "灵工", "start_time": "12:00", "end_time": "14:00", "enabled": 0},
        ]
        request["store"]["cost_optimization"] = 0
        solver = Solver(request)
        self.assertFalse(solver.cost_optimization)
        duty = dict(role="duty", employment_type="全职")
        self.assertEqual([row[:4] for row in solver.template_patterns(duty, solver.days[0])],
                         [(480, 900, None, None)])
        self.assertFalse(list(solver.template_patterns(dict(duty, employment_type="兼职"), solver.days[0])))
        self.assertEqual([row[:4] for row in solver.template_patterns(dict(role="flex"), solver.days[0])],
                         [(660, 780, None, None)])
        request["store"]["cost_optimization"] = 1
        self.assertTrue(Solver(request).cost_optimization)

    def test_invalid_template_falls_back_and_explains_why(self):
        request = make_request(people_with_supervisors())
        request["store"]["priority_order"] = ["templates"]
        request["templates"] = [{"role_scope": "普通伙伴", "start_time": "05:00", "end_time": "13:00"}]
        result = Solver(request).solve()
        self.assertEqual(result["status"], "generated")
        self.assertEqual(result["diagnostics"]["templateMatches"], 0)
        self.assertTrue(result["diagnostics"]["templateFallbacks"])

    def test_duration_templates_respect_buffer_breaks_and_flex_employment(self):
        regular = {"id": "employee", "role": "regular", "employment_type": "兼职"}
        flex = {"id": "temp", "role": "regular", "employment_type": "灵工"}
        request = make_request([regular, flex])
        request["templates"] = [{"category": "固定时长", "duration_minutes": 180, "break_minutes": 30}]
        request["constraints"] = [{"employee_id": regular["id"], "date": WEEK.isoformat(),
                                   "start_time": "07:00", "end_time": "09:45"}]
        solver = Solver(request)
        solver.make_options()
        day = solver.days[0]
        choices = [s for s, var in solver.options[regular["id"], day] if var in solver.template_rewards]
        self.assertEqual(choices[0].start, 10 * 60 + 15)
        self.assertEqual(choices[0].break_start, 11 * 60 + 30)
        self.assertEqual(choices[-1].end, 22 * 60)
        self.assertTrue(all(s.work_minutes == 150 for s in choices))
        self.assertTrue(all(s.work_minutes == 120 and not s.break_start
                            for s, var in solver.options[flex["id"], day]))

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
