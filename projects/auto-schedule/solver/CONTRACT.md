# Local CP-SAT solver JSON contract v1

`node server.mjs` can call `solver/schedule_solver.py` with a UTF-8 JSON
document on stdin. The process always emits one JSON document on stdout and
keeps the original rows untouched. The caller commits only `status=generated`
after its own database transaction and hard-rule validation.

## Input

```json
{
  "version": 1,
  "weekStart": "2026-12-21",
  "store": {
    "openingTime": "07:00",
    "closingByWeekday": {"0": "22:00", "1": "22:00", "2": "22:00", "3": "22:00", "4": "22:30", "5": "22:30", "6": "22:00"},
    "unavailableBufferMinutes": 30
  },
  "employees": [{"id": "m1", "role": "店经理", "target_hours": 40, "max_hours": 40}],
  "shifts": [],
  "constraints": [],
  "demands": [{"date": "2026-12-21", "start_time": "2026-12-21T07:00", "end_time": "2026-12-21T07:15", "role": "all", "minimum": 2, "target": 2, "maximum": 3}]
}
```

`shifts` with `locked=1` are protected inputs. `constraints` use
`employee_id`, `date`, `start_time`, and `end_time`. Demand intervals are
left-closed and right-open. All generated boundaries are 15-minute aligned.
`adjacentShifts` carries the surrounding six days for the continuous-six-day
rule and late-to-early preference. `employees[].min_hours` is the weekly lower
bound. `store.unavailableBufferMinutes` or `store.buffer_minutes` controls the
禁排前后缓冲.
If `cancelled` or `cancel` is true, the solver returns `status=cancelled` and
the service must retain the input roster.

The default store close is 22:00 Sunday through Thursday and 22:30 Friday and
Saturday when `closingByWeekday` is absent. The solver indexes Monday at 0. Opening and closing windows require
exactly two staff, with one supervisor. Supervisors hand over without overlap. Break time is excluded from `actual`, hours, and cost.

## Output

The OR-Tools CP-SAT result contains `version`, `rulesVersion`, `templateVersion`, `status`,
`shifts`, `coverage`, `gaps`, `conflicts`, `score`, `metrics`, and
`diagnostics`. A low-staffing input still returns the best roster and explicit
`gaps`. Ordinary demand gaps use `status=generated`. Missing required supervisor or opening/closing
coverage is a hard infeasibility and uses `status=infeasible`, so the
service must not commit it. The diagnostics include per-stage CP-SAT status,
elapsed time, rule/template versions, and lock count. Progress is emitted as
one JSON object per stage on stderr. stdout remains the final JSON document.
