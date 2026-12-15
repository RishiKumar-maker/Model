# Axolotl (living desk pet)

Static Three.js app, no build step. Models/agent are configured in `voice.json`; Three.js and the ElevenLabs SDK load from jsDelivr (pinned).

## Run / deploy
    python3 -m http.server 8000   # http://localhost:8000  (file:// will not load the model)
Push to GitHub, then Settings > Pages > Deploy from branch > `main` / root. Mic needs HTTPS (GitHub Pages is) or localhost.

## Using it
- Swipe: turn the axolotl around (it spins with inertia, then turns back to face you; spin it fast for a "whee").
- Tap: head = pat, belly = poke, tail = flick. Double-tap = spin-hop. Hold = pick it up. Poke it too much and it gets grumpy.
- 🎙: talk with it. 🎚: voice, speed, steadiness. 🔊: mute. 🖼: backgrounds from `backgrounds/`.

## The mind (main.js, class Mind)
Energy and social needs drift over time; moods (happy, excited, curious, shy, sad, sleepy, surprised, grumpy, proud) change the body
(breathing, sway, posture, eyelids). It glances around, hops, wags, yawns, gets lonely and calls out, falls asleep (faster at night),
and wakes when touched. It remembers visits and time away (localStorage) and greets you accordingly.
When you chat, the agent receives its mood, energy, time of day, visits and touches as context, and drives the body through the
`express` tool (emotion + action). Mouth opens with the agent's voice loudness; eyes blink; it nods while you talk.

## Customise
- Ambient thought bubbles: `dialogue/axolotl.json` (read via the GitHub API, edit on GitHub).
- Personality/brain: the agent's prompt on elevenlabs.io (Agents). Voices: add `{name,id}` to `voices` in `voice.json`.
- Emotion table `EMO`, reactions `REACT`, mouth/eye shapes (`CX`, `EYES`, jaw constants in `Pet`) are at the top of `main.js`.
- The agent id is public. Limits set: 5 min/chat, 3 at once, 200 chats/day, voice not recorded. In ElevenLabs > Agent > Security,
  add your github.io hostname to the allowlist.
