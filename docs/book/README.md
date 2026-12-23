# Technical book: An orchestra with no conductor wire

**Reader:** someone who can run Python but has not built a live event viewer.
**Scope:** the local viewer through the current media gallery. Supplied examples
and captures are fictional; the v0.1.0 archive is unchanged.

Start with the [quick start](../quick-start.md) to launch the viewer.

1. [Watch without joining the run](01-observation/README.md) — follow one event
   from disk to a graph and see how the reader bounds its work.
2. [Watch an existing session](02-operations/README.md) — attach to running
   sessions, read the status cues, and request a one-time update.

| Evidence | Source and scope |
|---|---|
| OBS-01 | [`orchestra.py`](../../orchestra.py) (`Tail`, `EventView`, `Canvas`, `handler`) and [`tests/test_orchestra.py`](../../tests/test_orchestra.py): bounded reads, source isolation, event correlation, and payload filtering. |
| VIEW-01 | [`web/app.js`](../../web/app.js) (`mergeSessions`, `buildModel`, `draw`, `update`) and [`web/style.css`](../../web/style.css): view behavior, route geometry, and motion; not process telemetry. |
| OPS-01 | Copilot CLI 1.0.129 `/session` and session-storage documentation, plus the 2026-12-23 local attach smoke check: a running session's existing shell events were visible. No complete native `/tasks` parity or overhead benchmark. |
