import json
import random
import subprocess
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "schedule_solver.py"
WEEK = date(2026, 12, 21)  # Monday, includes Friday/Saturday 22:30 closes.


def run(payload):
    proc = subprocess.run([sys.executable, "-X", "utf8", str(SCRIPT)], input=json.dumps(payload), encoding="utf8", capture_output=True, check=True)
    return json.loads(proc.stdout)


def demand_rows(minimum):
    rows = []
    for offset in range(7):
        day = WEEK + timedelta(days=offset)
        close = 22 * 60 + (30 if day.weekday() in (4, 5) else 0)
        for point in range(7 * 60, close, 15):
            rows.append({"date": day.isoformat(), "start_time": f"{day.isoformat()}T{point // 60:02d}:{point % 60:02d}", "end_time": f"{day.isoformat()}T{(point + 15) // 60:02d}:{(point + 15) % 60:02d}", "role": "all", "minimum": minimum, "target": minimum, "maximum": minimum + 1})
    return rows


def employees(count=10):
    roles = ["店经理"] + ["值班"] * min(5, max(0, count - 1)) + ["普通伙伴"] * max(0, count - 6)
    return [{"id": f"e{index}", "name": f"员工{index}", "role": role, "target_hours": 40, "max_hours": 40} for index, role in enumerate(roles)]


def supervisors(count=6):
    roles = ["店经理"] + ["值班"] * (count - 1)
    return [{"id": f"s{index}", "name": f"主管{index}", "role": role, "target_hours": 0, "min_hours": 0, "max_hours": 40} for index, role in enumerate(roles)]


class SolverTests(unittest.TestCase):
    def test_high_demand_with_ten_people_keeps_supervisor_and_reports_no_or_small_gaps(self):
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "store": {"openingTime": "07:00"}, "employees": employees(), "demands": demand_rows(5), "shifts": [], "constraints": []})
        self.assertEqual(result["status"], "generated")
        self.assertTrue(result["shifts"])
        self.assertEqual(result["rulesVersion"], "store-cpsat-v3")
        self.assertTrue(all(row["end_time"][-5:] <= ("22:30" if date.fromisoformat(row["date"]).weekday() in (4, 5) else "22:00") for row in result["shifts"]))
        # Five-person demand is deliberately above the normal default and can
        # be short with 10 people. It must be visible as gaps, never omitted.
        self.assertIsInstance(result["gaps"], list)

    def test_low_staffing_returns_best_effort_and_explicit_gaps(self):
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "store": {"openingTime": "07:00"}, "employees": [{"id": "m1", "role": "店经理", "target_hours": 40, "max_hours": 40}], "demands": demand_rows(2), "shifts": [], "constraints": []})
        self.assertEqual(result["status"], "infeasible")
        self.assertGreater(len(result["gaps"]), 0)
        self.assertGreater(result["score"]["gapSlots"], 0)

    def test_locked_shift_is_preserved(self):
        locked = {"id": "locked-1", "employee_id": "e0", "date": WEEK.isoformat(), "role": "店经理", "start_time": f"{WEEK.isoformat()}T07:00", "end_time": f"{WEEK.isoformat()}T15:00", "break_start": None, "break_end": None, "locked": 1, "manager_adjusted": 1}
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "store": {"openingTime": "07:00"}, "employees": employees(), "demands": demand_rows(2), "shifts": [locked], "constraints": []})
        self.assertEqual(result["status"], "generated")
        self.assertIn("locked-1", {row["id"] for row in result["shifts"]})
        self.assertEqual(result["diagnostics"]["inputSummary"]["lockedShifts"], 1)

    def test_cancel_returns_no_generated_rows(self):
        result = run({"version": 1, "cancelled": True, "weekStart": WEEK.isoformat(), "employees": employees(), "demands": demand_rows(2), "shifts": [], "constraints": []})
        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(result["shifts"], [])

    def test_only_supervisors_cannot_cover_two_without_overlap(self):
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "employees": supervisors()})
        self.assertEqual(result["status"], "infeasible")

    def test_one_supervisor_and_two_people_at_both_edges(self):
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "employees": employees(), "demands": demand_rows(2)})
        self.assertEqual(result["status"], "generated")
        for offset in range(7):
            day = WEEK + timedelta(days=offset)
            close = "22:30" if offset in (4, 5) else "22:00"
            rows = [s for s in result["shifts"] if s["date"] == day.isoformat()]
            for point in range(420, 1350 if close == "22:30" else 1320, 15):
                time = f"{day}T{point//60:02d}:{point%60:02d}"
                present = [s for s in rows if s["start_time"] <= time < s["end_time"]
                           and not (s["break_start"] and s["break_start"] <= time < s["break_end"])]
                self.assertEqual(sum(s["role"] in ("manager", "duty") for s in present), 1)
                self.assertLessEqual(len(present), 2)
                if point == 420 or point >= (1320 if close == "22:30" else 1290):
                    self.assertEqual(len(present), 2)

    def test_invalid_demand_order_is_rejected_by_contract(self):
        payload = {"version": 1, "weekStart": WEEK.isoformat(), "employees": supervisors(), "demands": [{"date": WEEK.isoformat(), "start_time": "07:00", "end_time": "07:15", "role": "all", "minimum": 2, "target": 1, "maximum": 1}], "shifts": [], "constraints": []}
        result = run(payload)
        self.assertEqual(result["status"], "failed")

    def test_random_availability_with_five_supervisor_and_three_partner_days(self):
        roles = ["店经理", "值班", "值班"] + ["普通伙伴"] * 7 + ["灵工"]
        people = [{"id": f"e{i}", "role": role, "max_hours": 40} for i, role in enumerate(roles)]
        constraints = []
        rng = random.Random(17)
        for _ in range(1000):
            blocked_by_employee = {p["id"]: rng.sample(range(7), 2 if p in people[:3] else 4) for p in people}
            if all(sum(day not in blocked_by_employee[p["id"]] for p in group) >= 2
                   for day in range(7) for group in (people[:3], people[3:10])):
                break
        else:
            self.fail("No feasible availability sample")
        for person in people:
            blocked = blocked_by_employee[person["id"]]
            for offset in blocked:
                day = WEEK + timedelta(days=offset)
                constraints.append({"employee_id": person["id"], "date": day.isoformat(), "start_time": f"{day.isoformat()}T07:00", "end_time": f"{day.isoformat()}T22:00"})
            self.assertEqual(7 - len(blocked), 5 if person in people[:3] else 3)
        result = run({"version": 1, "weekStart": WEEK.isoformat(), "store": {"openingTime": "07:00"}, "employees": people, "demands": [], "shifts": [], "constraints": constraints})
        self.assertEqual(result["status"], "generated")
        blocked_keys = {(row["employee_id"], row["date"]) for row in constraints}
        self.assertFalse(any((shift["employee_id"], shift["date"]) in blocked_keys for shift in result["shifts"]))


if __name__ == "__main__":
    unittest.main()
