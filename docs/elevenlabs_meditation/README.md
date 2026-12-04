# ElevenLabs narration handoff

Use `VOICE_PROMPT.txt` in **Voice Design** to create or choose the voice. Do not paste that style description into the spoken Text to Speech input. Use the same saved voice and model for every clip. Generate the five numbered `.txt` files individually as narration only, and export audio with the matching base filenames, preferably WAV. MP3 is also usable. Keep the recordings dry: no music, ocean, gong or artificial reverb.

| Clip | Used for | Target duration | Maximum for current timing |
|---|---|---|---|
| 01_short_opening | 1-minute opening | 22–25 seconds | 26 seconds |
| 02_short_return | 1-minute closing | 12–14 seconds | 15 seconds |
| 03_standard_opening | Shared by 5 and 15 minutes | 60–70 seconds | 71 seconds |
| 04_standard_return | Shared by 5 and 15 minutes | 35–39 seconds | 40 seconds |
| 05_timeless_opening | Timeless opening only | 75–85 seconds | 86 seconds |

These are production targets, not a claim that a TTS prompt guarantees an exact length. Listen for natural delivery first. If an export exceeds the maximum, supply it unchanged so its timing can be reviewed; do not accelerate it just to hit a number.

For consistent long-form delivery, Eleven Multilingual v2 is an option. With that model, short SSML breaks can be used where necessary, for example `<break time="1s" />`. Do not paste `[pause 180 seconds]`, `[gong]` or minutes of silence into the narrator input. The app's audio assembler handles those exact intervals. Eleven v3/v4 use their own audio-tag and punctuation controls instead of the v2 SSML approach; use the controls for the model actually selected.

Current assembly targets: one minute = 30-second opening + 10-second middle + 20-second closing. Five/fifteen minutes = 75-second opening + 180/780-second middle + 45-second closing. Timeless = opening only, followed by an unlimited timer and optional ocean ambience. The opening gong precedes narration by four seconds; the closing has a two-second pause followed by a three-second gong. Timeless has no closing cue or gong.

The user approved the generated voice with “Good. Use this.” All four app sessions now use those ElevenLabs recordings. On 30 November 2026, five clips were generated through the user's signed-in ElevenLabs website using **Brian - Deep, Resonant and Comforting**, **Eleven Multilingual v2**, speed **0.85**, stability **70%**, similarity **75%**, style exaggeration **0%**, and speaker boost enabled. This consumed **1,942 existing credits** (10,000 before, 8,058 after); no subscription purchase, API credential or voice cloning was used.

The separate review pack is at `release/elevenlabs_meditation_brian/`, with a matching ZIP alongside it. It contains untouched original MP3 exports, exact generation inputs, paced narration, and assembled 1/5/15-minute Ogg sessions plus a 90-second Timeless opening. Only detected quiet gaps were lengthened; speech samples were preserved in order without time stretching, and all decoded session durations were verified. `manifest.json` records source hashes, original and prepared durations, settings, and each inserted pause. The generation inputs in that pack supersede these earlier draft scripts for the review audio.

The ElevenLabs voice was first delivered in `release/storysutra-meditation-v5-elevenlabs`. The latest root `Open StorySutra.cmd` now launches `release/storysutra-whale-game-v9`, which retains those exact approved audio tracks and adds the 60-second whale swimming game. The preceding interaction is saved as Version 2 in `release/storysutra-version-2`. `public/meditation/voice_provenance.json` records their origin; no account connection or API key is needed for playback. Earlier Windows versions and the approved review pack remain intact, and the previous source audio was saved under `release/storysutra-voice-before-elevenlabs`. Preparation and installation scripts are `design/storysutra_hub/prepare_elevenlabs_meditation.py` and `design/storysutra_hub/install_elevenlabs_meditation.py`.

Official references: [Voice Design](https://elevenlabs.io/docs/eleven-creative/voices/voice-design), [TTS best practices](https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices), [pause support](https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-can-i-add-pauses).
