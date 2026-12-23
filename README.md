# Agency Subagents Orchestra

A live execution map for local Agency sessions. See conductors, subagents,
and shell commands on one canvas. **No agent restart or setup is needed, and
agents never wait for the viewer.**

[Download the latest release](https://github.com/Zanark/AgencySubAgentsOrchestra/releases/latest) ·
[Watch an existing session](docs/book/02-operations/README.md)

![DeepSeaFoam shared canvas with two conductor bands, a failed shell, a paused approval, and successful work](docs/media/shared-canvas-deepseafoam.png)

*Synthetic demo in DeepSeaFoam. Follow the cyan running pulse, the red stop
sign, the amber console gate, or the green check and stars. No real session
data appears in this v0.1.0 release image. The current canvas is shown in
the [operating guide](docs/book/02-operations/README.md#read-the-map).*

## Try it

Requires Python 3.10+ and a browser. No packages to install.

```powershell
python .\orchestra.py --demo
```

Open [127.0.0.1:8766](http://127.0.0.1:8766/). The bundled synthetic example
shows two synthetic conductor bands sharing one canvas, with nested subagents
and PowerShell commands in different states. Use **Canvas** to isolate a
conductor's entire band; subagents do not get standalone canvases.
Drag a card or group header to move it;
pin it to lock its placement. Drag the canvas to pan, scroll to zoom, or use
Fit and the minimap. **Collapse all** and **Expand all** fold or restore
the groups without moving their nodes. The sunrise/sunset switch pairs
[DeepSeaFoam](https://github.com/Zanark/DeepSeaFoam/blob/main/docs/PALETTE.md)
with [Harbor Daylight](https://github.com/Zanark/DeepSeaFoam/blob/main/docs/HARBOR-DAYLIGHT.md).
Running work has a continuous cyan pulse. Success sends a green pulse all
the way into the card and sets off a brief burst of stars. A failed pulse
recoils from a stop sign; an approval or input pulse parks at a pause gate
and tells you to use the Agency console. These loops illustrate the last
observed state, not actual retries or new completions. Idle, stopped and unconfirmed states stay quiet. Pause
motion at any time; reduced-motion browsers start paused. **Motion settings**
turn each state off independently. Turning off **Succeeded** also stops the
stars while keeping the static green checks and arrows.

Work sorts into Failed, In progress / other, and Succeeded. Agent cards take
about twice the area of shell cards. Pins override the layout. Under
**Shell view**, hide the shell cards and connectors, or put shells in one
collapsible section with a single summary arrow per conductor. The Inspector
still identifies a shell's observed owner.

Drag the inspector divider left or right to resize the sidebar. Focus the
divider to use the arrow keys, or double-click it to restore the default.

To opt into observing a local Agency session, copy its UUID from `/session id`:

```powershell
$sessionId = '00000000-0000-0000-0000-000000000001' # Replace with your UUID
python .\orchestra.py --session $sessionId --port 8767
```

Repeat `--session` to put up to four explicitly selected Agency sessions on
the shared canvas. Agents appear through their existing events; no agents need
to create a canvas, write to the viewer, or coordinate with each other.

The viewer reads `$COPILOT_HOME\session-state\<session-uuid>\events.jsonl`
(`$HOME\.copilot` by default). Open the URL printed in the terminal. Stop the
viewer with Ctrl+C; Agency is unaffected by whether it connects or disconnects.

![Harbor Daylight canvas with a waiting subagent selected and the Inspector directing the operator to the Agency console](docs/media/approval-harbor-daylight.png)

*The same fictional run in Harbor Daylight. Selecting the paused subagent
reveals the approval event in the Inspector; the actual approval stays in
the Agency console.*

## Boundaries

The browser polls the viewer on loopback; **Agency never talks to it**. No
hooks, external requests, model calls, session modifications, or raw event
payloads are used. Visible tabs update roughly once per second; hidden tabs
stop polling. The tail reads at most 64 KiB per update, starts with at most
512 KiB of backlog, and may skip over older data. Subagent links require an
explicit, resolvable parent or an exact join to a recorded task dispatch.
Shell nodes belong to the agent identified on
the tool start, or to the session when no agent ID is present. A launch that
returns a background handle is not proof of process exit. The browser sees
local node numbers, recorded session titles and agent display names,
timestamps, and exit codes, not shell arguments, handles, output, or prompts.
With `--shell-labels`, the local viewer also displays the shell tool's
recorded description, which can be sensitive. Unnamed entries are labeled
as such. Console input is never accepted by the
viewer. Arrows show ownership and destination state, not context transfer or
observed network traffic.

Native session schemas can vary. Orchestra does not replace Conductor or guarantee parity with
`/tasks`, live nested coverage, or zero CPU overhead. See the [technical
book](docs/book/README.md), [development journal](docs/journal/README.md), and
[workstreams](TODO/00_INDEX.todo).

```powershell
python -m unittest discover -s tests -v
```
