# 1. Watch without joining the run

How can a dashboard draw what an agent is doing without becoming something the
agent has to keep alive? By reading evidence the agent host already writes,
instead of asking the host to send another message.

```mermaid
flowchart TD
    A[Agency session] -->|existing log write| B[Local events.jsonl]
    B -->|bounded read only| C[Viewer tail and event reducer]
    C -->|allowlisted loopback snapshot| D[Browser graph and timeline]
```

The arrows carry data, not commands. There is no arrow back to Agency.
The browser may use HTTP over TCP, but reliability or backpressure on that link
never reaches the producer.

## Follow an event

The demo's parent agent starts, then a child starts with an explicit
`parentAgentId`. `EventView` maps them to viewer-local numbers. The browser
connects the cards using those numbers, and a later child completion updates
the child's status. Native `parentId` alone is not used: it can identify a
previous event, not the agent that spawned this one.

A PowerShell start creates a terminal card beneath its recorded owner. The
tool call ID joins the start and return; a background shell handle can join
a later read or stop to the same card. These identifiers stay in the local
reducer. A launch may return while the command is still running, so an
observed handle without an exit is **Exit pending**, not **Completed**.
If the start is outside the tail window, an unmatched end does not invent a
command card. The bounded command inventory prioritizes keeping active work.

The browser lays out the graph top-to-bottom. Group borders surround linked
subagents and their observed work. A task recovered by an exact dispatch match
uses the recorded caller, even if the dispatch is outside the live window.
Unlinked roots get a separate area, not a made-up arrow from the session.
Status updates reuse existing cards; drag and
pin changes are local to the browser. The lines show recorded ownership even
when the motion cue is paused. They never claim a context transfer.

Several explicitly selected session logs can feed one canvas. Each keeps its
own tail, cache, event reducer, and local identifiers. The browser prefixes
identifiers by source before joining the pictures, so two shell calls with
the same local key remain different cards. An isolated canvas is for a
conductor and its entire session, not a standalone subagent.

Motion explains the recorded state even when the viewer opens after the run:
success reaches its destination and celebrates; failure approaches a stop
sign and recoils; a console request advances to a pause gate and holds.
These are illustrations, not simulated retries or evidence of fresh activity.
An explicit console request creates an attention
state until its matching completion (or the enclosing turn ends); a
background launch with no exit observation is not evidence of input or of a
currently live process. The viewer cannot respond to a prompt or approval.

## The reader's invariant

The live reader keeps a byte offset and one bounded unfinished line. It advances
by at most 64 KiB per poll and parses only through the last newline, so a
partial write cannot become a fake event. Missing data can make the picture
incomplete; it cannot slow Agency by forcing it to retry. The process still
shares CPU and disk with Agency, so measuring overhead remains necessary.

The card prefers a recorded task title when the `subagent.started`
description exactly matches the `task` tool's recorded description on the
same tool call. It does not derive titles from prompts or agent names.

On late attachment, if the live window observes any agents, the viewer scans
at most another 192 MiB per session, newest first, up to 8 MiB per poll. It can
recover recorded names by exact agent ID and titles by the same tool-call
match. An older matched start from the same recorded interaction as an observed
task may appear as **Historical**, without a live activity entry or inferred
parent. Its outcome is unknown unless a terminal lifecycle event matches both
the tool call and agent. Older records never change an observed agent's status.
Data outside the bound is not reconstructed. Shell descriptions are separate:
`--shell-labels` opts in to recorded descriptions on observed shell starts;
raw command text is never used as a fallback.

**Try a changed condition:** Imagine the viewer opens after more than 512 KiB
of events have accumulated. Can it confidently place a child whose parent's
start is outside that window?

**Answer:** No. It skips the partial record at the new starting offset, marks
the history partial, and leaves an agent unlinked if its parent is absent.
That is more useful than an apparently complete but invented graph.

Next: [attach to a live session and read its status cues](../02-operations/README.md).
