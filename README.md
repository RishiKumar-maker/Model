# Character Playground

Static Three.js app, no build step (Three.js loads from jsDelivr, pinned to 0.170.0).

## Run locally
    python3 -m http.server 8000   # then open http://localhost:8000
(Opening index.html via file:// will not load the models.)

## Deploy to GitHub Pages
Push this folder to a repo, then Settings > Pages > Deploy from branch > `main` / `(root)`.

## Controls
- Tap: react by zone (head = pat, body = poke, tail/hair/hem = flick)
- Drag on character: pet | Hold: lift, release to drop | Double-tap: special
- Drag background: orbit, pinch: zoom, double-tap background: reset camera
- Idle ~6s: idle variants, ~30s: falls asleep (any touch wakes)

## Tuning
Everything per character lives in `CHARS` at the top of `main.js`:
sway region (`weight`), tap zones (`zone`), reactions (`react`), pivot, float, breathing, look-at.
To add a character: drop a .glb in `models/` and add an entry.
