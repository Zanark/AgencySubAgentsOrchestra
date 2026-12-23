# Agency Subagents Orchestra

A local, read-only graph of Agency subagents and shell commands. It does not
replace Agency, Conductor, or `/tasks`.

## Try it

Requires Python 3.10+ and a browser. No packages to install.

```powershell
python .\orchestra.py --demo
```

Open [127.0.0.1:8766](http://127.0.0.1:8766/). The bundled synthetic example
shows two synthetic sessions sharing one canvas, with nested subagents and
PowerShell commands that completed, failed, or are waiting for an observed
exit. Use **Canvas** to isolate a session or an individual subagent's observed
branch. Drag a card or group header to move it;
pin it to lock its placement. Drag the canvas to pan, scroll to zoom, or use
Fit and the minimap. **Collapse all** and **Expand all** fold or restore
the groups without moving their nodes. The sunrise/sunset switch pairs
[DeepSeaFoam](https://github.com/Zanark/DeepSeaFoam/blob/main/docs/PALETTE.md)
with [Harbor Daylight](https://github.com/Zanark/DeepSeaFoam/blob/main/docs/HARBOR-DAYLIGHT.md).
Pause the glowing flow at any time; reduced-motion browsers start paused.

To opt into observing a local Agency session, copy its UUID from `/session id`:

```powershell
python .\orchestra.py --session <session-uuid> --port 8767
```

Repeat `--session` to put up to four explicitly selected Agency sessions on
the shared canvas. Agents appear through their existing events; no agents need
to create a canvas, write to the viewer, or coordinate with each other.

The viewer reads `$COPILOT_HOME\session-state\<session-uuid>\events.jsonl`
(`$HOME\.copilot` by default). Open the URL printed in the terminal. Stop the
viewer with Ctrl+C; Agency is unaffected by whether it connects or disconnects.

## Boundaries

The browser polls the viewer on loopback; **Agency never talks to it**. No
hooks, external requests, model calls, session modifications, or raw event
payloads are used. Visible tabs update roughly once per second; hidden tabs
stop polling. The tail reads at most 64 KiB per update, starts with at most
512 KiB of backlog, and may skip over older data. Subagent links require an
explicit, resolvable parent. Shell nodes belong to the agent identified on
the tool start, or to the session when no agent ID is present. A launch that
returns a background handle is not proof of process exit. The browser sees
local node numbers, fixed labels, timestamps, and exit codes, not shell
arguments, handles, output, or prompts. Arrows show ownership, not context
transfer; animation shows direction, not traffic.

Native session schemas can vary. This prototype does not guarantee parity with
`/tasks`, live nested coverage, or zero CPU overhead. See the [technical
book](docs/book/README.md), [development journal](docs/journal/README.md), and
[workstreams](TODO/00_INDEX.todo).

```powershell
python -m unittest discover -s tests -v
```
