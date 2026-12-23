# Development journal

## 2026-12-23 — The cards became the controls

The user clarified what grouping meant: replace work with one counted
card per recorded owner, not one large shell section for the band. Clicking
opens just that owner's work. Failed work gets the same treatment.
The user also wanted category filters with independent states, no headings
above the outcome lanes, and section drags that survive a reflow. Hovering
the section header now reveals which members it moves.

The README became a wordless gallery. Its banner echoes the graph, and its
GIFs capture working controls on fictional data rather than showing the
private session that prompted the improvements.

## 2026-12-23 — Every shell had a number, but none had a job

The real run filled the canvas with nearly identical PowerShell cards.
Numbers could identify a card, but not explain what it was doing. Successful
paths also kept replaying long after the user needed to watch them. The next
pass kept the shell's recorded description as an explicit local opt-in,
separated outcomes into lanes, and made it possible to mute success without
losing the animation on a failure or a console request.

Parallel agents helped test the live map and research the activity feed.
The feed now keeps a launch and its observed result together instead of
printing two generic entries. Shells can be hidden or collected behind
one conductor-to-group arrow; the individual owner remains in the Inspector.

## 2026-12-23 — The demo became something we could use here

The user approved the new motion and asked for an illustrated release. Before
writing the setup guide, we pointed a second viewer at the Agency session
doing the release work. It caught up to a bounded slice of the existing log
and showed shell cards while the session stayed open. No subagents appeared
in that slice; that was a live attach check, not a native compatibility test.
The images for the public release came from the fictional demo, not this run.

## 2026-12-23 — A red line still doesn't tell the story

The user could tell that a card was red or amber, but that did not explain
what had happened. A success sweep played only at the instant a state
changed, so opening the dashboard later made successful work look inert.
The next version made a recorded outcome readable any time: the failed
pulse approaches a stop sign and recoils, input stops at a pause gate with
a console instruction, and success reaches the card and throws off stars.
These loops tell the story of the last recorded state, not an ongoing retry.

## 2026-12-23 — The band needs a conductor

The user could see the brighter arrows, but brightness alone made all work
look alive. Now only running work has continuous forward motion. A terminal
outcome gets one sweep and settles. An explicit console prompt asks for
attention with a breathing border, not more forward motion.

The conductor also needed to be recognizable without opening an inspector.
Each band names its session, distinguishes the conductor from subagents and
shells, and gets one optional isolated view. Where Agency does not record a
display name, the dashboard admits that instead of guessing from the prompt.

## 2026-12-23 — Work belongs on one canvas

The arrows moved, but the user had to look hard to see them. Brighter,
longer pulses made the path visible at a glance. They also asked for
DeepSeaFoam and Harbor Daylight with a smooth sunrise/sunset switch,
and a way to fold or reopen the graph's groups together.

The bigger request was to stop treating the canvas as something each agent
would have to create. The shared view now places explicitly selected sessions
side by side, reading the same events they already write. An isolated
session or subagent view is there when the larger picture gets busy.
Nothing about choosing either view changes what the agents do.

## 2026-12-23 — The list wasn't the map

The first viewer could tell a parent from a child, but it read like an outline.
The user could not move a branch, pin it for comparison, or follow a real
arrow across a canvas. They also wanted shell commands in the same picture:
looking at an agent without the commands it launches only told half the story.

PowerShell added a wrinkle. A launch can hand back a shell handle before the
process has exited. The new canvas gives that command one card and leaves its
exit pending until later evidence says otherwise. It puts commands under the
observed owner and leaves unlinked subagents in their own area. Moving those
cards changes the view, not the run.

Edge exercised the interactive demo. Whether every native subagent relationship
is available in the log, and what the viewer costs under load, are still open.

## 2026-12-23 — The dashboard that the agents never notice

The first demo used Conductor to show a movie-night plan spreading across two
nodes, then taking a branch after a review. The dashboard made the handoff
visible. But it couldn't see the agents already running in Agency: those
agents weren't part of a Conductor run.

The new project's direction came from that gap. The viewer should get the
benefit of a diagram without putting another component in the agent's path.
Instead of wiring up a sender or a hook, the prototype reads the host's
existing log and drops everything the graph doesn't need. That puts the
burden of falling behind on the viewer, where it belongs.

The bundled example gives the graph a parent and two children without
borrowing a private transcript. The remaining question is what this build of
Agency actually records during a nested live run, and how much shared CPU and
I/O the viewer uses when the session is busy. Those remain qualification work,
not claims made by the demo.

Evidence: `examples/orchestra.jsonl`, `tests/test_orchestra.py`, and
`TODO/02_NATIVE_QUALIFICATION.todo`.
