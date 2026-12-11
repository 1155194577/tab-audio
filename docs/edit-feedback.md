# Tab edit dataset

Each line is a standalone JSON object. Desktop appends to `tab-audio-feedback.jsonl` (or the path in `TAB_AUDIO_FEEDBACK`). The browser stores events in this site's local storage and **Export edit dataset** downloads those events in JSONL format. Export before clearing site data; blocked storage or a full quota can prevent logging, and the editor shows a warning if a write fails. Nothing in this dataset is uploaded by the editor.

## Schema 2

| Field | Meaning |
| --- | --- |
| `schema` | Version number. Old desktop logs may also contain schema 1 rows; new rows don't replace them. |
| `session_id`, `event_id`, `timestamp_ms` | Editor instance ID, increasing event number within that instance, and Unix milliseconds. |
| `action` | `suggest` when a detector or agent edit enters the review queue, `accept` for Tab/Apply, `skip` for Esc/Skip, `manual` for a word or token cut, or `undo` for a reverted action. Redo re-records the original action and context with a new event ID. |
| `proposal_id` | Event ID of the `suggest` row within the same session, or null for manual cuts. An agent proposal that reuses a detector slot gets its own ID. |
| `undoes_event_id` | For Undo, event ID of the particular accept, skip, or manual action it reverses in the same session. Null otherwise. Undo copies that action's edit and context, rather than sampling new context. |
| `source`, `kind` | Source is `detector`, `agent`, `manual_transcript`, or `manual_token`. Kind is `filler`, `pause`, `breath`, `retake`, `agent`, or null for manual cuts. |
| `planner`, `seam_warning` | For agent rows, the planner label (`Offline planner` or `AI planner`) and whether a seam warning was shown. Null otherwise. |
| `requested_cut`, `effective_cut`, `codec` | Cut boundaries (`start` and `end` in original recording seconds), before and after snapping to codec frames when available, plus the active engine. Crossfade doesn't snap to codec frames; its rendered fades are not reflected in these boundaries. |
| `context` | Recording duration and playhead (source seconds), count of previously applied cuts, number of overlapping transcript words plus timings for up to three words on either side, and the codec frame range (`start` inclusive, `end` exclusive; null if no track is available). |

The dataset does not include filenames, prompts, agent free text, transcript text, token IDs, or raw audio. It does contain edit timings and behavior, so inspect it before sharing.

## Read and label examples

```python
import json

with open("tab-audio-feedback.jsonl", encoding="utf-8") as log:
    events = [event for line in log if line.strip()
              if (event := json.loads(line)).get("schema") == 2]
```

Use `(session_id, event_id)` to join records. Treat unreverted accepts and manual cuts as positives and explicit, unreverted skips as negatives. An Undo invalidates the action it points to; it isn't itself a negative label. A proposal with no decision is unlabeled, including proposals superseded by a replan or engine change. There is no in-place edit of a proposed cut: if a user skips a cut and makes a different cut manually, those are separate events, not a presumed modification.
