#!/usr/bin/env python3
"""Local schedule solver.

The process accepts one JSON document on stdin and writes one JSON document on
stdout.  It deliberately has no database dependency so Node can take a
consistent snapshot and validate the result before committing it.
"""
from __future__ import annotations

import json
import sys
import time
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from collections import defaultdict
from itertools import chain
from math import ceil, floor
from ortools.sat.python import cp_model

CONTRACT_VERSION = 1
RULES_VERSION = "store-cpsat-v3"
TEMPLATE_VERSION = "opening-closing-peak-v2"
ROLES = {"店经理", "值班", "普通伙伴", "灵工"}
ALL_ROLES = {"", "all", "全部岗位", "所有伙伴", "全部", "*"}
QUARTER = 15


def minutes(value: str) -> int:
    """Accept HH:mm or an ISO datetime and return minutes from midnight."""
    text = str(value)
    if "T" in text:
        text = text.split("T", 1)[1]
    if text.endswith("Z"):
        text = text[:-1]
    hour, minute = text[:5].split(":")
    return int(hour) * 60 + int(minute)


def hm(value: int) -> str:
    return f"{value // 60:02d}:{value % 60:02d}"


def iso_day(value: str) -> date:
    return date.fromisoformat(str(value)[:10])


def day_time(day: str, minute: int) -> str:
    return f"{day}T{hm(minute)}"


def week_days(request: dict[str, Any]) -> list[str]:
    start = request.get("weekStart") or request.get("week_start")
    if not start:
        rows = request.get("demands") or request.get("shifts") or []
        start = min((str(row.get("date", ""))[:10] for row in rows), default=date.today().isoformat())
    first = iso_day(start)
    return [(first + timedelta(days=index)).isoformat() for index in range(7)]


def opening_and_closing(store: dict[str, Any], day: str) -> tuple[int, int]:
    opening = store.get("openingTime", store.get("opening_time", "07:00"))
    opening_by_day = store.get("openingByWeekday") or store.get("opening_by_weekday") or {}
    close = store.get("closingTime", store.get("closing_time"))
    closing_by_day = store.get("closingByWeekday") or store.get("closing_by_weekday") or {}
    weekday = iso_day(day).weekday()  # Monday is 0, Sunday is 6.
    if str(weekday) in opening_by_day:
        opening = opening_by_day[str(weekday)]
    if str(weekday) in closing_by_day:
        close = closing_by_day[str(weekday)]
    if not close:
        # Sunday through Thursday close at 22:00. Friday and Saturday close at
        # 22:30. This is explicit so a missing setting cannot silently create
        # an uncovered half-hour.
        close = "22:30" if weekday in (4, 5) else "22:00"
    return minutes(opening), minutes(close)


def role_is_supervisor(role: str) -> bool:
    return role in {"店经理", "值班", "manager", "duty"}


def is_all_role(role: str) -> bool:
    return role in ALL_ROLES


all_role = is_all_role


def overlaps(a_start: int, a_end: int, b_start: int, b_end: int) -> bool:
    return a_start < b_end and b_start < a_end


def has_overlap_break(start: int, end: int, break_start: int | None, break_end: int | None, point: int) -> bool:
    return start <= point < end and not (break_start is not None and break_start <= point < (break_end or break_start))


# Public name used by coverage and candidate filtering. Breaks are excluded
# from both productive coverage and the in-store headcount.
works_at = has_overlap_break


@dataclass
class Shift:
    id: str
    employee_id: str
    date: str
    role: str
    start: int
    end: int
    break_start: int | None = None
    break_end: int | None = None
    locked: bool = False
    manager_adjusted: bool = False

    @property
    def work_minutes(self) -> int:
        return self.end - self.start - ((self.break_end or self.end) - self.break_start if self.break_start is not None and self.break_end is not None else 0)

    def as_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "employee_id": self.employee_id,
            "date": self.date,
            "role": self.role,
            "start_time": day_time(self.date, self.start),
            "end_time": day_time(self.date, self.end),
            "break_start": day_time(self.date, self.break_start) if self.break_start is not None else None,
            "break_end": day_time(self.date, self.break_end) if self.break_end is not None else None,
            "locked": 1 if self.locked else 0,
            "manager_adjusted": 1 if self.manager_adjusted else 0,
        }



def role_key(role):
    return {"店经理": "manager", "值班": "duty", "普通伙伴": "regular", "灵工": "flex"}.get(role, role)


VALID_ROLE_KEYS = {"manager", "duty", "regular", "flex"}


def is_flex_person(person):
    return role_key(person["role"]) == "flex" or person.get("employment_type") == "灵工"


def category(s, bounds):
    if s.start == bounds[0]:
        return "early"
    if s.end == bounds[1]:
        return "late"
    return "middle"


def parse_shift(raw):
    day = raw["date"]
    for field in ("start_time", "end_time", "break_start", "break_end"):
        if raw.get(field) and "T" in raw[field] and not raw[field].startswith(day + "T"):
            raise ValueError(f"跨日班次 {raw.get('id')}")
    return Shift(raw.get("id"), raw["employee_id"], day, role_key(raw.get("role")),
                 minutes(raw["start_time"]), minutes(raw["end_time"]),
                 minutes(raw["break_start"]) if raw.get("break_start") else None,
                 minutes(raw["break_end"]) if raw.get("break_end") else None,
                 bool(raw.get("locked")), bool(raw.get("manager_adjusted")))


class Solver:
    def __init__(self, request):
        self.started = time.perf_counter()
        self.req = request
        self.validate_request(request)
        self.days = week_days(request)
        self.store = request.get("store") or {}
        self.bounds = {day: opening_and_closing(self.store, day) for day in self.days}
        self.people = {p["id"]: p for p in sorted(request.get("employees", []), key=lambda p: p["id"]) if p.get("active", 1)}
        self.locks = [parse_shift(s) for s in request.get("shifts", []) if s.get("locked")]
        self.adjacent = {(s["employee_id"], s["date"]): parse_shift(s)
                         for s in request.get("adjacentShifts", []) if s["date"] not in self.days}
        self.occupied = {(s.employee_id, s.date): s for s in self.locks}
        self.blocks = defaultdict(list)
        self.demands = request.get("demands", [])
        buffer = int(self.store.get("unavailableBufferMinutes", self.store.get("buffer_minutes", self.store.get("unavailable_buffer_minutes", 30))))
        for row in request.get("constraints", []):
            self.blocks[row["employee_id"], row["date"]].append(
                (minutes(row["start_time"]) - buffer, minutes(row["end_time"]) + buffer))
        self.needs = defaultdict(list)
        for row in self.demands:
            for t in range(minutes(row["start_time"]), minutes(row["end_time"]), QUARTER):
                self.needs[row["date"], t].append(row)
        self.stages = []
        self.model = cp_model.CpModel()
        self.options = defaultdict(list)
        self.template_rewards = {}
        self.template_shift_ids = set()
        self.template_fallbacks = []
        self.messages = []
        self.supervisor_gaps = []
        self.categories = ("early", "late", "middle")
        self.priority_order = self.read_priority_order(self.store.get("priority_order"))
        self.cost_optimization = self.store.get("cost_optimization", 0) in (1, "1", True)

    @staticmethod
    def read_priority_order(value):
        default = ["templates", "fairness", "target", "excess", "cost", "hours"]
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except (TypeError, ValueError):
                value = None
        if not isinstance(value, list):
            return default
        allowed = ["fairness", "target", "hours", "excess", "templates", "cost"]
        result = [item for item in value if item in allowed]
        return result or default

    @staticmethod
    def validate_request(request):
        if not isinstance(request, dict):
            raise ValueError("请求必须是 JSON 对象")
        week_days(request)
        employees = request.get("employees", [])
        ids = set()
        for employee in employees:
            if not employee.get("id") or employee["id"] in ids:
                raise ValueError("员工编号必须唯一且不能为空")
            ids.add(employee["id"])
            if role_key(employee.get("role")) not in VALID_ROLE_KEYS:
                raise ValueError(f"员工岗位无效: {employee.get('role')}")
        days = set(week_days(request))
        for shift in request.get("shifts", []) + request.get("adjacentShifts", []):
            if role_key(shift.get("role")) not in VALID_ROLE_KEYS:
                raise ValueError(f"班次岗位无效: {shift.get('role')}")
            day = str(shift.get("date", ""))[:10]
            if not day:
                raise ValueError("班次日期不能为空")
            for field in ("start_time", "end_time", "break_start", "break_end"):
                value = shift.get(field)
                if value:
                    if "T" in str(value) and not str(value).startswith(day + "T"):
                        raise ValueError(f"跨日班次 {shift.get('id')}")
                    if minutes(value) % QUARTER:
                        raise ValueError(f"班次字段未按15分钟对齐: {field}")
            if minutes(shift["end_time"]) <= minutes(shift["start_time"]):
                raise ValueError(f"班次起止时间无效: {shift.get('id')}")
        for demand in request.get("demands", []):
            try:
                minimum = int(demand["minimum"]); target = int(demand["target"]); maximum = int(demand["maximum"])
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError("需求人数必须是整数") from error
            if min(minimum, target, maximum) < 0 or not minimum <= target <= maximum:
                raise ValueError("需求人数必须满足最低 ≤ 目标 ≤ 最大")
            role = demand.get("role", "all")
            if not (is_all_role(role) or role_key(role) in VALID_ROLE_KEYS):
                raise ValueError(f"需求岗位无效: {role}")
            day = str(demand.get("date", ""))[:10]
            if day not in days:
                raise ValueError("需求日期不属于目标周")
            start = minutes(demand["start_time"]); end = minutes(demand["end_time"])
            if start % QUARTER or end % QUARTER or end <= start:
                raise ValueError("需求必须使用15分钟对齐的连续时段")
        for constraint in request.get("constraints", []):
            if constraint.get("employee_id") not in ids:
                raise ValueError("禁排约束员工不存在")
            day = str(constraint.get("date", ""))[:10]
            if day not in days:
                raise ValueError("禁排约束日期不属于目标周")
            start = minutes(constraint["start_time"]); end = minutes(constraint["end_time"])
            if start % QUARTER or end % QUARTER or end <= start:
                raise ValueError("禁排约束必须使用15分钟对齐的连续时段")

    def emit(self, stage, **extra):
        print(json.dumps({"stage": stage, **extra}, ensure_ascii=False), file=sys.stderr, flush=True)

    def problems(self, s):
        if s.date not in self.bounds or s.employee_id not in self.people:
            return ["员工停用或班次不属于目标周"]
        errors = []
        op, cl = self.bounds[s.date]
        if not op <= s.start < s.end <= cl or any(t % 15 for t in (s.start, s.end, s.break_start, s.break_end) if t is not None):
            errors.append("营业边界或15分钟对齐冲突")
        if s.break_start is not None or s.break_end is not None:
            if s.break_start is None or s.break_end is None or not s.start + 30 <= s.break_start < s.break_end <= s.end - 30:
                errors.append("休息前后须各工作至少30分钟")
        if is_flex_person(self.people[s.employee_id]) and (s.end - s.start != 120 or s.break_start is not None):
            errors.append("灵工仅允许连续两小时")
        if any(overlaps(s.start, s.end, a, b) for a, b in self.blocks[s.employee_id, s.date]):
            errors.append("与禁排缓冲重叠")
        return errors

    def template_patterns(self, p, day):
        op, cl = self.bounds[day]
        for template in self.req.get("templates", []):
            if not template.get("enabled", True):
                continue
            roles = template.get("roles") or ([template["role_scope"]] if template.get("role_scope") else [])
            types = template.get("employmentTypes") or ([template["employment_type_scope"]] if template.get("employment_type_scope") else [])
            if (roles and role_key(p["role"]) not in map(role_key, roles)) or (types and p.get("employment_type") not in types):
                continue
            kind = template.get("category", "")
            # A saved wall-clock interval must match manual application. Only
            # duration-only templates move with the store's opening/closing.
            length = int(template.get("durationMinutes") or template.get("duration_minutes") or 0)
            if template.get("start_time") and template.get("end_time"):
                start = minutes(template["start_time"])
                length = minutes(template["end_time"]) - start
                starts = [start]
            elif kind in ("早班", "开铺班", "opening"):
                starts = [op]
            elif kind in ("晚班", "打烊班", "closing"):
                starts = [cl - length]
            else:
                starts = range(op, cl - length + 1, QUARTER)
            if length <= 0 or length % QUARTER:
                continue
            pause = int(template.get("break_minutes") or template.get("breakMinutes") or 0)
            explicit_break_start = template.get("break_start")
            explicit_break_end = template.get("break_end")
            priority = max(0, min(100, int(template.get("priority", 0))))
            for start in starts:
                if explicit_break_start and explicit_break_end:
                    b = minutes(explicit_break_start)
                    pause = minutes(explicit_break_end) - b
                else:
                    b = start + ((length-pause)//30)*15 if pause else None
                yield start, start + length, b, b + pause if pause else None, 1 + priority

    def patterns(self, p, day):
        op, cl = self.bounds[day]
        limited = len(self.people) > 30
        if is_flex_person(p):
            for start in range(op, cl - 119, 30 if limited else 15):
                yield start, start+120, None, None, 0
            return
        # Management coverage is split into a non-overlapping opening or
        # closing block. These candidates intentionally have no break so two
        # supervisors can hand over at the boundary without an uncovered slot.
        if role_is_supervisor(p["role"]):
            for end in (op + 420, op + 450, op + 480):
                if end <= cl:
                    yield op, end, None, None, 0
            for start in (cl - 480, cl - 450, cl - 420):
                if start >= op:
                    yield start, cl, None, None, 0
            return
        # Add demand-aligned blocks so the optimizer can stop at a target
        # boundary instead of extending a long shift past a satisfied period.
        boundaries = {op, cl}
        day_demands = sorted((row for row in self.demands if row.get("date") == day), key=lambda row: minutes(row["start_time"]))
        previous_target = None
        for row in day_demands:
            target = int(row.get("target", row.get("minimum", 0)) or 0)
            if target != previous_target:
                boundaries.add(minutes(row["start_time"]))
                previous_target = target
            boundaries.add(minutes(row["end_time"]))
        ordered = sorted(value for value in boundaries if op <= value <= cl)
        for start, end in zip(ordered, ordered[1:]):
            if 60 <= end - start <= 600:
                yield start, end, None, None, 0
        # Built-in opening and closing patterns include a choice of staggered breaks.
        for length in ([480] if limited else [450, 480, 510]):
            for start, end in [(op, op + length), (cl-length, cl)]:
                for offset in ((210, 240) if length == 480 else (225,)):
                    yield start, end, start+offset, start+offset+30, 0
        peak = max(op, min(cl-240, 600))
        for length in ([] if limited else [240, 270, 300]):
            b = peak+150 if length > 240 else None
            yield peak, peak+length, b, b+30 if b else None, 0
        if not limited:
            # Extra options touch the boundaries of short availability windows.
            for a, b in self.blocks[p["id"], day]:
                yield a-240, a, None, None, 0
                yield b, b+240, None, None, 0
            for start in (op+60, peak+120, cl-360):
                yield start, start+240, None, None, 0

    def template_coverage_units(self, shift):
        # Only reward intervals covering demand or a mandatory edge window.
        day = shift.date
        units = 0
        for point in range(shift.start, shift.end, QUARTER):
            if not works_at(shift.start, shift.end, shift.break_start, shift.break_end, point):
                continue
            if self.is_opening_double_window(day, point) or self.is_closing_double_window(day, point):
                units += 1
            elif any(int(row["target"]) > 0 and (all_role(row.get("role", "all")) or role_key(row["role"]) == shift.role)
                     for row in self.needs.get((day, point), ())):
                units += 1
        return units

    def make_options(self):
        for key, s in self.occupied.items():
            self.options[key].append((s, 1))
        for emp, p in self.people.items():
            for day in self.days:
                if (emp, day) in self.occupied:
                    continue
                seen = set()
                # Deduplicate only after giving the highest-priority matching
                # template precedence over identical built-in candidates.
                templates = sorted(self.template_patterns(p, day), key=lambda item: -item[4])
                valid_templates = 0
                for a, b, c, d, weight in chain(templates, self.patterns(p, day)):
                    if (a, b, c, d) in seen:
                        continue
                    seen.add((a,b,c,d))
                    option_index = len(self.options[emp, day])
                    s = Shift(f"generated-{day}-{emp}-{option_index}", emp, day, role_key(p["role"]), a,b,c,d)
                    if self.problems(s) or (role_is_supervisor(s.role) and c is not None):
                        continue
                    var = self.model.new_bool_var("")
                    self.options[emp,day].append((s, var))
                    if weight:
                        valid_templates += 1
                        self.template_shift_ids.add(s.id)
                        self.template_rewards[var] = weight * self.template_coverage_units(s)
                if templates and not valid_templates:
                    self.template_fallbacks.append(f"{emp} {day}: 模板候选均违反硬约束，已回退内置候选")
                self.model.add_at_most_one(v for _, v in self.options[emp,day])

    def weekly_limits(self, p):
        return ceil(float(p.get("min_hours", 0))*4), floor(float(p.get("max_hours", 40))*4)

    def fairness(self):
        model = self.model
        first = iso_day(self.days[0])
        days = [(first+timedelta(days=i)).isoformat() for i in range(-6,13)]
        groups = defaultdict(list)
        penalties = []
        costs = []
        for emp, p in self.people.items():
            work = {}
            counts = {}
            units = []
            for day in days:
                if day in self.days:
                    pairs = self.options[emp, day]
                    work[day] = sum(v for _,v in pairs)
                    for k in self.categories:
                        counts[day,k] = sum(v for s,v in pairs if category(s,self.bounds[day]) == k)
                    units.extend(s.work_minutes//15*v for s,v in pairs)
                else:
                    prev = self.adjacent.get((emp,day))
                    work[day] = int(prev is not None)
                    for k in self.categories:
                        counts[day,k] = int(bool(prev) and category(prev,opening_and_closing(self.store,day)) == k)
            for i in range(13):
                model.add(sum(work[d] for d in days[i:i+7]) <= 6)
            for i in range(5,13):
                both = model.new_bool_var("")
                model.add(both >= counts[days[i],"late"]+counts[days[i+1],"early"]-1)
                penalties.append(120*both)
            lo, hi = self.weekly_limits(p)
            total = model.new_int_var(0, 7*96, "")
            model.add(total == sum(units))
            model.add(total >= lo)
            model.add(total <= hi)
            costs.append(round(100*float(p.get("hourly_rate", 0)))*total)
            if is_flex_person(p):
                penalties.append(80*total)
            elif hi > 0:
                groups[role_key(p["role"])].append([total]+[sum(counts[d,k] for d in self.days) for k in self.categories])
        for group in groups.values():
            if len(group) < 2:
                continue
            for idx, column in enumerate(zip(*group)):
                cap = 672 if idx == 0 else 7
                low = model.new_int_var(0, cap, "")
                high = model.new_int_var(0, cap, "")
                for value in column:
                    model.add(value <= high)
                    model.add(value >= low)
                penalties.append((high-low)*(1 if idx == 0 else 30))
        return sum(penalties), sum(costs)
    def constraints(self):
        # Hard supervisor presence and coverage bounds are created once before
        # the lexicographic objective stages.
        self.cover_min = []
        self.cover_target = []
        self.coverage_actuals = []
        self.min_gap_keys = []
        self.supervisor_gaps = []
        for day in self.days:
            # The high-cost management shifts must hand over without overlap.
            fixed_supervisors = [shift for shift in self.locks if shift.date == day and role_is_supervisor(shift.role)]
            for index, first in enumerate(fixed_supervisors):
                for second in fixed_supervisors[index + 1:]:
                    if overlaps(first.start, first.end, second.start, second.end):
                        self.messages.append(f"管理岗锁定班次 {first.id} 与 {second.id} 重叠")
            supervisor_options = [(shift, var) for (employee, candidate_day), pairs in self.options.items()
                                  if candidate_day == day for shift, var in pairs if role_is_supervisor(shift.role) and not shift.locked]
            for shift, var in supervisor_options:
                if any(overlaps(shift.start, shift.end, fixed.start, fixed.end) for fixed in fixed_supervisors):
                    self.model.add(var == 0)
            for index, (first, first_var) in enumerate(supervisor_options):
                for second, second_var in supervisor_options[index + 1:]:
                    if first.employee_id != second.employee_id and overlaps(first.start, first.end, second.start, second.end):
                        self.model.add(first_var + second_var <= 1)
            opening, closing = self.bounds[day]
            for point in range(opening, closing, QUARTER):
                fixed_supervisor = sum(1 for shift in self.locks if shift.date == day and shift.role in {"manager", "duty"} and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point))
                supervisor_vars = [var for shift, var in self.options_for_point(day, point, supervisor=True)]
                if fixed_supervisor + len(supervisor_vars) == 0:
                    self.supervisor_gaps.append({"date": day, "start_time": day_time(day, point), "role": "监管在店", "minimum": 1, "target": 1, "maximum": 1, "actual": 0, "gap": 1, "reason": "每个营业时段必须有经理或值班在岗"})
                else:
                    self.model.add(fixed_supervisor + sum(supervisor_vars) >= 1)
                # Opening and closing windows require exactly two people in
                # store. At least one of those two must be a manager or duty
                # supervisor. The second person may be any role.
                if self.is_opening_double_window(day, point) or self.is_closing_double_window(day, point):
                    fixed_total = sum(1 for shift in self.locks if shift.date == day and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point))
                    total_vars = [var for shift, var in self.options_for_point(day, point)]
                    if fixed_total > 2:
                        self.messages.append(f"{day} {day_time(day, point)} 开闭店窗口锁定班次超过 2 人")
                    else:
                        self.model.add(fixed_total + sum(total_vars) == 2)
                for index, row in enumerate(self.needs.get((day, point), [])):
                    role = row.get("role", "all")
                    fixed = sum(1 for shift in self.locks if shift.date == day and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point) and (all_role(role) or shift.role == role_key(role)))
                    vars_here = [var for shift, var in self.options_for_point(day, point, role=role)]
                    actual = fixed + sum(vars_here)
                    minimum = int(row.get("minimum", 0)); target = int(row.get("target", minimum)); maximum = int(row.get("maximum", target))
                    # Target is the staffing ceiling for ordinary demand. The
                    # opening and closing two-person rule is a hard store-safety
                    # requirement, so it can raise the local ceiling to two when
                    # a demand target was configured below that requirement.
                    double_window = self.is_opening_double_window(day, point) or self.is_closing_double_window(day, point)
                    self.model.add(actual <= max(target, 2) if double_window else actual <= target)
                    covered_min = self.model.new_int_var(0, max(0, minimum), f"covered-min-{day}-{point}-{index}")
                    self.model.add(covered_min <= actual)
                    covered_target = self.model.new_int_var(0, max(0, target), f"covered-target-{day}-{point}-{index}")
                    self.model.add(covered_target <= actual)
                    self.cover_min.append(covered_min)
                    self.cover_target.append(covered_target)
                    # Once target coverage is frozen, excess is measured above
                    # the target. The maximum tier remains a reporting bound.
                    self.coverage_actuals.append((actual, target))
                    self.min_gap_keys.append((day, point, role, minimum))
            fixed_day_duty = sum(1 for shift in self.locks if shift.date == day and shift.role == "duty")
            day_duty_vars = [var for (employee, candidate_day), pairs in self.options.items() if candidate_day == day for shift, var in pairs if shift.role == "duty"]
            self.model.add(fixed_day_duty + sum(day_duty_vars) >= 1)
        self.coverage_min_expr = sum(self.cover_min)
        self.coverage_target_expr = sum(self.cover_target)

    def options_for_point(self, day, point, role=None, supervisor=False):
        result = []
        for (employee, candidate_day), pairs in self.options.items():
            if candidate_day != day:
                continue
            for shift, var in pairs:
                if shift.locked:
                    continue
                if supervisor:
                    if shift.role in {"manager", "duty"} and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point):
                        result.append((shift, var))
                elif works_at(shift.start, shift.end, shift.break_start, shift.break_end, point) and (role is None or all_role(role) or shift.role == role_key(role)):
                    result.append((shift, var))
        return result

    def is_opening_double_window(self, day, point):
        opening, _ = self.bounds[day]
        minutes_value = int(self.store.get("opening_coverage_minutes", 15) or 15)
        return opening <= point < min(opening + max(15, minutes_value), self.bounds[day][1])

    def is_closing_double_window(self, day, point):
        _, closing = self.bounds[day]
        minutes_value = int(self.store.get("closing_coverage_minutes", 30) or 30)
        return max(self.bounds[day][0], closing - max(15, minutes_value)) <= point < closing

    def objectives(self):
        fairness = []
        hours = []
        scheduled_units = []
        free_day_penalties = []
        excess = []
        costs = []
        first_day = iso_day(self.days[0])
        timeline_days = [(first_day + timedelta(days=i)).isoformat() for i in range(-6, 13)]
        for employee in self.people:
            day_work = []
            for day in timeline_days:
                if day in self.days:
                    day_work.append(sum(var for shift, var in self.options.get((employee, day), [])))
                else:
                    day_work.append(1 if (employee, day) in self.adjacent else 0)
            for index in range(len(day_work) - 6):
                self.model.add(sum(day_work[index:index + 7]) <= 6)
            role = role_key(self.people[employee].get("role"))
            if role == "regular":
                # Ordinary partners must have at least three completely free
                # days in the generated week.
                self.model.add(sum(day_work[6:13]) <= 4)
            # Availability is supplied by blocked intervals. Being available
            # on five days does not require five assigned shifts.
            elif role != "duty":
                free_day_excess = self.model.new_int_var(0, 7, f"free-day-excess-{employee}")
                self.model.add(free_day_excess >= sum(day_work[6:13]) - 4)
                free_day_penalties.append(free_day_excess)
        for employee, person in self.people.items():
            work = sum((shift.work_minutes // 15) * var for day in self.days for shift, var in self.options.get((employee, day), []))
            total = self.model.new_int_var(0, 7 * 96, f"hours-{employee}")
            self.model.add(total == work)
            minimum_units, maximum_units = self.weekly_limits(person)
            self.model.add(total >= minimum_units)
            self.model.add(total <= maximum_units)
            # Weekly target hours remain informational. Once demand is met,
            # minimizing scheduled units prevents the solver from adding shifts
            # just to reach an employee target.
            scheduled_units.append(total)
            min_hours = int(float(person.get("min_hours", person.get("minimum_hours", 0)) or 0) * 4)
            if min_hours:
                deficit = self.model.new_int_var(0, min_hours, f"min-deficit-{employee}")
                self.model.add(deficit >= min_hours - total)
                hours.append(deficit)
            costs.append(int(float(person.get("hourly_rate", 0) or 0) * 100) * work)
        # Count category distribution within each role and minimize the spread.
        def fairness_role(person):
            role = role_key(person.get("role"))
            return "supervisor" if role in {"manager", "duty"} else role
        for role in sorted({fairness_role(person) for person in self.people.values()}):
            members = [employee for employee, person in self.people.items() if fairness_role(person) == role]
            if len(members) < 2:
                continue
            totals = []
            for employee in members:
                total_units = sum((shift.work_minutes // 15) * var for day in self.days for shift, var in self.options.get((employee, day), []))
                totals.append(total_units)
            total_low = self.model.new_int_var(0, 7 * 96, f"{role}-hours-low")
            total_high = self.model.new_int_var(0, 7 * 96, f"{role}-hours-high")
            for total_units in totals:
                self.model.add(total_units >= total_low)
                self.model.add(total_units <= total_high)
            # Same-role fairness is measured by total-hours spread before
            # target coverage and cost are considered.
            fairness.append(1000 * (total_high - total_low))
            category_lists = []
            for category_name in ("early", "middle", "late"):
                counts = []
                for employee in members:
                    counts.append(sum(var for (emp, day), pairs in self.options.items() if emp == employee for shift, var in pairs if category(shift, self.bounds[day]) == category_name))
                category_lists.append(counts)
            for counts in category_lists:
                low = self.model.new_int_var(0, 7, f"{role}-low-{len(fairness)}")
                high = self.model.new_int_var(0, 7, f"{role}-high-{len(fairness)}")
                for count in counts:
                    self.model.add(count >= low); self.model.add(count <= high)
                fairness.append(30 * (high - low))
        # Adjacent late-to-early combinations are soft penalties.
        for employee in self.people:
            for following in self.adjacent.values():
                if following.employee_id != employee or following.start > 8 * 60:
                    continue
                previous_day = (iso_day(following.date) - timedelta(days=1)).isoformat()
                for shift, var in self.options.get((employee, previous_day), []):
                    if shift.end >= 20 * 60:
                        fairness.append(120 * var)
            for previous in self.adjacent.values():
                if previous.employee_id != employee or previous.end < 20 * 60:
                    continue
                next_day = (iso_day(previous.date) + timedelta(days=1)).isoformat()
                for shift, var in self.options.get((employee, next_day), []):
                    if shift.start <= 8 * 60:
                        fairness.append(120 * var)
            for (emp, day), pairs in self.options.items():
                if emp != employee:
                    continue
                next_day = (iso_day(day) + timedelta(days=1)).isoformat()
                for current, current_var in pairs:
                    for following, following_var in self.options.get((employee, next_day), []):
                        if current.end >= 20 * 60 and following.start <= 8 * 60:
                            both = self.model.new_bool_var(f"late-early-{current.id}-{following.id}")
                            self.model.add(both <= current_var); self.model.add(both <= following_var)
                            self.model.add(both >= current_var + following_var - 1)
                            fairness.append(120 * both)
        for index, (actual, maximum) in enumerate(self.coverage_actuals):
            value = self.model.new_int_var(0, 100000, f"excess-{index}")
            self.model.add(value >= actual - maximum)
            excess.append(value)
        self.fairness_expr = sum(fairness)
        self.hours_expr = sum(scheduled_units) + 1000 * sum(free_day_penalties)
        self.excess_expr = sum(excess)
        self.template_expr = sum(reward * var for var, reward in self.template_rewards.items())
        self.cost_expr = sum(costs)

    def run(self):
        for locked in self.locks:
            self.messages.extend(f"锁定班次 {locked.id}: {reason}" for reason in self.problems(locked))
        for index, first in enumerate(self.locks):
            for second in self.locks[index + 1:]:
                if first.employee_id == second.employee_id and first.date == second.date and overlaps(first.start, first.end, second.start, second.end):
                    self.messages.append(f"锁定班次 {first.id} 与 {second.id} 重叠")
        if self.messages:
            return None, [{"stage": "锁定校验", "status": "INFEASIBLE", "objective": None}]
        self.make_options()
        self.constraints()
        self.objectives()
        if self.messages:
            return None, [{"stage": "锁定校验", "status": "INFEASIBLE", "objective": None}]
        if self.supervisor_gaps:
            return None, [{"stage": "硬约束", "status": "INFEASIBLE", "objective": None}]
        timeout = max(2.0, min(60.0, float(self.req.get("timeoutMs", self.req.get("timeout_seconds", 45_000))) / 1000.0))
        expressions = {
            "fairness": self.fairness_expr,
            "target": self.coverage_target_expr,
            "hours": self.hours_expr,
            "excess": self.excess_expr,
            "templates": self.template_expr,
            "cost": self.cost_expr,
        }
        stages = [("最低需求", "max", self.coverage_min_expr, "minimum")]
        stages.extend((key, "max" if key in ("target", "templates") else "min", expressions[key], key)
                      for key in self.priority_order if key != "cost" or self.cost_optimization)
        freeze = []
        selected = None
        stage_rows = []
        for stage_name, direction, expression, key in stages:
            remaining = max(.25, timeout - (time.perf_counter() - self.started))
            remaining = min(remaining, timeout / len(stages))
            if remaining <= .25 and selected is not None:
                break
            self.emit(stage_name, seconds=round(remaining, 3))
            self.model.clear_objective()
            if direction == "max":
                self.model.maximize(expression)
            else:
                self.model.minimize(expression)
            solver = cp_model.CpSolver()
            solver.parameters.max_time_in_seconds = remaining
            solver.parameters.num_search_workers = int(self.req.get("workers", 8))
            solver.parameters.random_seed = 17
            status = solver.solve(self.model)
            status_name = solver.status_name(status)
            stage_rows.append({"stage": stage_name, "status": status_name, "objective": solver.objective_value if status in (cp_model.OPTIMAL, cp_model.FEASIBLE) else None, "elapsedMs": round((time.perf_counter()-self.started)*1000,2)})
            if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                break
            selected = {shift.id: bool(solver.value(var)) for pairs in self.options.values() for shift,var in pairs}
            value = int(round(solver.objective_value))
            if key == "minimum":
                self.model.add(self.coverage_min_expr >= value); freeze.append(("minimum", value))
            elif direction == "max":
                self.model.add(expression >= value); freeze.append((key, value))
            else:
                self.model.add(expression <= value); freeze.append((key, value))
        return selected, stage_rows

    def _selected_shifts(self, selected):
        result = list(self.locks)
        if selected is None:
            return result
        for pairs in self.options.values():
            for shift, var in pairs:
                if not shift.locked and selected.get(shift.id, False):
                    result.append(shift)
        return result

    def solve(self):
        """Compatibility entry point used by fixed Python scenario tests."""
        if self.req.get("cancelled") or self.req.get("cancel"):
            raise RuntimeError("生成已取消")
        selected, stage_rows = self.run()
        if selected is None:
            if stage_rows and stage_rows[-1]["status"] == "UNKNOWN":
                return self.result("failed", self.locks, stage_rows, "求解时限内未找到可用班表，已保留原班表")
            return self.result("infeasible", self.locks, stage_rows, "无法满足全部硬约束，请检查值班覆盖、锁定和工时限制")
        return self.result("generated", self._selected_shifts(selected), stage_rows)

    def result(self, status, shifts, stage_rows=None, message=None):
        stage_rows = stage_rows or []
        messages = list(self.messages)
        if message:
            messages.append(message)
        matched = sum(s.id in self.template_shift_ids and not s.locked for s in shifts)
        fallbacks = list(self.template_fallbacks)
        if status == "generated" and self.template_shift_ids and not matched:
            fallbacks.append("本周班表未采用模板，已根据可用性、覆盖要求和优化顺序选择内置班次")
        diagnostic_messages = messages + fallbacks
        gaps = list(self.supervisor_gaps)
        coverage = []
        if status == "cancelled":
            gaps = []
        for day in self.days:
            opening, closing = self.bounds[day]
            for point in range(opening, closing, QUARTER):
                if status == "cancelled":
                    continue
                for row in self.needs.get((day, point), []):
                    role = row.get("role", "all")
                    actual = sum(1 for shift in shifts if shift.date == day and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point) and (all_role(role) or shift.role == role_key(role)))
                    item = {"date": day, "start_time": day_time(day, point), "role": role, "minimum": int(row.get("minimum", 0)), "target": int(row.get("target", 0)), "maximum": int(row.get("maximum", 0)), "actual": actual}
                    coverage.append(item)
                    if actual < item["minimum"]:
                        gaps.append({**item, "gap": item["minimum"] - actual})
                if not any(shift.date == day and works_at(shift.start, shift.end, shift.break_start, shift.break_end, point) and shift.role in {"manager", "duty"} for shift in shifts):
                    if not any(g.get("date") == day and g.get("start_time") == day_time(day, point) and g.get("role") == "监管在店" for g in gaps):
                        gaps.append({"date": day, "start_time": day_time(day, point), "role": "监管在店", "minimum": 1, "target": 1, "maximum": 1, "actual": 0, "gap": 1})
        hours = {employee: round(sum(s.work_minutes for s in shifts if s.employee_id == employee) / 60, 2) for employee in self.people}
        return {
            "version": CONTRACT_VERSION,
            "rulesVersion": RULES_VERSION,
            "templateVersion": TEMPLATE_VERSION,
            "status": status,
            "generatedAtUtc": datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "shifts": [shift.as_json() for shift in shifts],
            "coverage": coverage,
            "gaps": gaps,
            "conflicts": [{"reason": item} for item in messages],
            "hardGaps": list(self.supervisor_gaps),
            "score": {"gapSlots": sum(int(item.get("gap", 0)) for item in gaps), "targetDeviation": sum(abs(int(item["actual"]) - int(item["target"])) for item in coverage), "excessSlots": sum(max(0, int(item["actual"]) - int(item["target"])) for item in coverage)},
            "metrics": {"scheduledHours": round(sum(s.work_minutes for s in shifts) / 60, 2), "employeeHours": hours},
            "diagnostics": {
                "status": "ok" if status == "generated" else status, "messages": diagnostic_messages,
                "stages": stage_rows, "priorityOrder": self.priority_order, "costOptimization": self.cost_optimization,
                "templateMatches": matched, "templateFallbacks": fallbacks, "rulesVersion": RULES_VERSION,
                "templateVersion": TEMPLATE_VERSION, "elapsedMs": round((time.perf_counter() - self.started) * 1000, 2),
                "inputSummary": {"employees": len(self.people), "demands": len(self.demands),
                                 "lockedShifts": len(self.locks), "adjacentShifts": len(self.adjacent)}
            },
        }


def main() -> int:
    try:
        request = json.load(sys.stdin)
        if int(request.get("version", CONTRACT_VERSION)) != CONTRACT_VERSION:
            raise ValueError(f"unsupported contract version {request.get('version')}")
        scheduler = Solver(request)
        if request.get("cancelled") or request.get("cancel"):
            result = scheduler.result("cancelled", scheduler.locks, message="生成已取消")
        else:
            result = scheduler.solve()
        json.dump(result, sys.stdout, ensure_ascii=False)
        return 0
    except Exception as error:
        json.dump({"version": CONTRACT_VERSION, "rulesVersion": RULES_VERSION, "templateVersion": TEMPLATE_VERSION,
                   "status": "failed", "shifts": [], "coverage": [], "gaps": [], "conflicts": [{"reason": str(error)}],
                   "diagnostics": {"status": "failed", "error": str(error), "rulesVersion": RULES_VERSION,
                                   "templateVersion": TEMPLATE_VERSION}}, sys.stdout, ensure_ascii=False)
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
