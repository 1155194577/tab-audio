# Experimental Jev take and cut scoring

The web editor can ask Qwen-Audio-3.1-Jev-Tiny for a second opinion on a
suggestion. It never applies a cut or changes how Tab works.

1. Start the [optional CPU scorer](../scorer/README.md).
2. Set the Worker variable `JEV_SCORER_URL` to the **full** scorer endpoint,
   e.g. `http://127.0.0.1:8767/score` for a local Wrangler Worker. Non-loopback
   endpoints must use HTTPS. If the scorer requires `JEV_SCORER_TOKEN`, set
   it as a Worker secret too. Leave the URL unset when not running the
   prototype: `POST /api/score` then returns a configuration error (503).
3. In a signed-in web editor, focus a suggestion. Choose **Score takes** for
   a repeated phrase, or **Score cut join** for another cut with audio on both
   sides. Nothing is sent until you click. The Worker sends only the excerpts,
   not the whole recording or the user's account credentials.

Each excerpt submitted for scoring uses one unit of the same monthly account
allowance as the planner. **Score takes** can submit up to three excerpts: two
takes and a cut join. If the allowance can't cover all excerpts in the request,
the editor reports the limit and no units are charged.

Take ratings compare the original audio from the first to the last word of
each attempt using the same prompt. The detector proposes removing take 1.
Planner suggestions can also score both takes when a cut matches one of the
detected attempts. The UI warns if the cut would remove the higher-rated take.
Join ratings use a different prompt about continuity and a short excerpt
rendered with the normal crossfade for that cut in isolation. A join below
3/5 gets a review flag. It does not account for other edits or neural codec
rendering. No join score is shown for a cut without audio on both sides.

These ratings are advisory and uncalibrated for tab-audio. Listen to both takes
and the join before editing. The model's **CC BY-NC-SA 4.0** weights are for
noncommercial evaluation; do not enable the prototype on a commercial service
without separate permission.
