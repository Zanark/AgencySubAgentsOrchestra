# Get started with Orchestra

Orchestra is a local, read-only execution map for Agency sessions. It watches
the event logs already on disk; agents never wait for it.

## Run the fictional demo

Download and extract the [latest tagged release](https://github.com/Zanark/AgencySubAgentsOrchestra/releases/latest)
or use the current `main` checkout for the newest canvas controls. In PowerShell
from the folder containing `orchestra.py`, run:

```powershell
python .\orchestra.py --demo
```

Requires Python 3.10+ and a browser; there are no Python dependencies. Open
[127.0.0.1:8766](http://127.0.0.1:8766/) unless you set a different `--port`.

## Explore

Use the [operating guide](book/02-operations/README.md) to watch real work,
understand state animations, resize the Inspector, and filter or group cards.
For an existing session, use `/session id` in its console and pass the copied
UUID via `--session` from a separate terminal. Repeat `--session` for up to
four local sessions. Use `--shell-labels` on current builds to show recorded
shell descriptions if your screen is trusted.

The viewer cannot approve requests, send commands, or act on alerts.
Stopping it with Ctrl+C does not stop Agency. Never publish live screenshots
without reviewing them: recorded session names and optional descriptions can
contain private text. See the [observation chapter](book/01-observation/README.md)
for log limits and uncertainty. This is not a guarantee of native `/tasks`
parity or zero overhead.

## Develop

```powershell
python -m unittest discover -s tests -v
```

See the [technical book](book/README.md), [development journal](journal/README.md),
and [tracked workstreams](../TODO/00_INDEX.todo).
