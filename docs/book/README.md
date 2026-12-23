# Technical book: An orchestra with no conductor wire

**Reader:** someone who can run Python but has not built a live event viewer.
**Scope:** the first local prototype; supplied examples are fictional.

1. [Watch without joining the run](01-observation/README.md) — follow one event
   from disk to a graph and see how the reader bounds its work.

Evidence: `orchestra.py` (`Tail`, `EventView`, `handler`), `web/app.js`
(`update`, `renderGraph`), and `tests/test_orchestra.py`. The native event
storage path comes from the Copilot CLI sessions guide for build 1.0.129. Tests
establish fixture behavior, not exhaustive native event coverage.
