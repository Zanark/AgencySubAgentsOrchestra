# 2. Watch an existing session

**Can you see work already underway without asking the agent to stop?**
Yes, for a local session whose event log you can read. You attach the viewer
to the existing log; the running agent does not attach to the viewer.

## Attach without restarting

1. In each Agency/Copilot CLI session you want to observe, run `/session id`.
   Copy the current session UUID. Existing subagents belong to that session;
   they do not need their own canvas or a separate setup step.
2. In a separate PowerShell terminal, run the viewer from the extracted
   release or checkout. Use the actual IDs in place of the sample values:

   ```powershell
   $sessionA = '00000000-0000-0000-0000-000000000001'
   $sessionB = '00000000-0000-0000-0000-000000000002'
   python .\orchestra.py --session $sessionA --session $sessionB --port 8769
   ```

3. Open the printed `127.0.0.1` address. Omit the second `--session` if you
   only want one; you can select up to four local sessions. **Shared canvas**
   shows them together. The **Canvas** menu isolates an entire conductor band.

Stop just the viewer with Ctrl+C in its PowerShell terminal. The agent
keeps running. Do not copy session logs to another machine or put the
viewer behind a public tunnel: the displayed titles and agent names can be
private even though prompts and command contents are not sent to the browser.

## Read the map

![Synthetic conductor bands with nested work on a dark shared canvas](../../media/shared-canvas-deepseafoam.png)

*v0.1.0 DeepSeaFoam demo: the first conductor's band includes a successful test,
a failed shell, and a console approval. The second band is independent.*

| What you see | What it means |
|---|---|
| Cyan pulse keeps moving | The latest supported event indicates running work. |
| Green pulse arrives and stars appear | The viewer has an observed successful outcome. The loop is a visual replay, not another completion. |
| Red pulse hits a stop sign and recoils | The viewer has an observed failure. It is not retrying the command. |
| Amber pulse parks at a pause gate | An explicit request is awaiting an answer or approval in the Agency console. |
| A quiet card or unlinked node | There is no supported active signal or no recorded link. Inspect the label rather than guessing. |

Select a card or arrow for evidence. Drag the divider to widen the Inspector.
For a busy canvas, collapse groups, choose a conductor, or pause animation.

The canvas grows down from the conductor. Siblings fan out on the same row
below their owner, with failed cards to the left, live and unconfirmed cards
in the middle, and successful cards to the right. The auto layout leaves at least half a shell card
of horizontal and vertical clearance along their respective axes; deeper
branches may need more room. There are no lane headings.
When an owner has several visible successful shells, one green connector
leaves the owner and the pulse splits at the branches. Each branch still
opens its own relationship in the Inspector.
Shell cards are compact, agents are larger, and the conductor has the
largest card. A pinned card stays put. Auto layout reserves that space rather
than drawing over it; unpinned drags can reset when the tree reflows.
Moving a section by its header is different: its placement persists within
that viewer across reflows and page reloads. Hover or hold the header to
highlight its bounds and member cards.

The footer counts down to the next data refresh. Turn off **Auto align on
refresh** in the footer or **Canvas settings** to keep existing cards where
they are while new events and cards still arrive. **Auto layout** arranges
the graph on demand, and turning automatic alignment back on resumes reflow.

![Harbor Daylight execution map with failed, active and successful lanes and a timeline with named tasks and outcomes](../../media/status-lanes-harbor-daylight.png)

*Earlier synthetic status-lane demo. Smaller PowerShell cards show the recorded task
descriptions, and active console requests rise to the top of Activity.*

In **Card groups**, turn on **Group shells by owner** or **Group failures by
owner**. Each conductor, agent, or subagent gets its own collapsed card
with a count and a single incoming summary arrow. Click the counted card
to open its contents. Unknown owners are never grouped together by guesswork.
If both groupings are on, failed shells go in their owner's failures card
so they never appear twice. Pins retain their coordinates. Turning off
**Show shell cards** hides shells and their connectors without removing
their events from Activity.

In **Card filters**, turn a whole category on or off, or pick statuses within
that category. **Agents** are linked directly to a conductor; **Subagents**
are nested or have an unconfirmed owner. Filtering an owner hides its
connector, not otherwise matching cards. The filter doesn't change Agency
or the activity feed.

Use **Motion settings** to disable just **Succeeded**, **Failed**, **Running**,
or **Console input / approval**. The static arrows and outcome markers remain.
Turning off success also disables its celebration. Both menus remember your
choices in that browser. **Pause motion** still stops all animation.

Activity consolidates a known start and result under the actor that started
the action. The console request remains distinct from the shell outcome:
a launch can return before the command exits, and a closed request does
not prove approval. Enable **Routine tools** to include low-level reads and
searches otherwise hidden from the normal view.

To see recorded tool descriptions instead of numbered shell placeholders,
start the local viewer with `--shell-labels`. The demo enables them for its
fictional records. Live descriptions can contain private text: only opt in
on a trusted screen. When the log has no description, the viewer says so;
it never substitutes raw command text or output.

![Synthetic approval selected with its console-only instruction and event list](../../media/approval-harbor-daylight.png)

*Harbor Daylight demo: the amber gate and the Inspector point you back to
the Agency console. Clicking the card does not answer the request.*

## Ask an agent for an update without coupling it to the viewer

No update prompt is needed for the graph. Use the following only if you
also want a one-time written update from the existing agent:

> Keep working normally. Send me one short update in this chat: what is
> running, what finished, and what needs me at the console. Don't restart,
> install a hook, or poll the dashboard.

If you want the agent to tell you its ID instead, ask: “Tell me the UUID of
this existing local session so I can attach Orchestra. Keep working
normally; don't restart, open a viewer, or add hooks.” If it cannot verify
its ID, use `/session id` in its console.

To attach another conductor, add its ID to the viewer command, then restart **the viewer
only**; do not restart either Agency session. For an agent-run local
attachment, identify the exact session and allow it to use the viewer on
this machine. Keep IDs in your local console, not in an issue or a release.

**Try a changed condition:** An older shell is missing, but new commands
appear. Does that prove the old shell never ran?

**Answer:** No. A long-running log may show **Partial history** because the
viewer reads a bounded backlog. It can also miss native events it does not
understand. Use the console for the authoritative action and check the
[observation chapter](../01-observation/README.md) for the read boundary.
