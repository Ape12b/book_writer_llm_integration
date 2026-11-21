# Owl journey, first animation pass

Open `../index.html` in Edge or Chrome. The animal layer now contains a static cat plus a separate animated owl canvas. CSS clips the old owl from the original combined animal image; the PNG source remains untouched.

The 20-second journey:

| Time | Action |
| --- | --- |
| 0–3 s | Perch on classroom roof |
| 3–3.8 s | Crouch and take off |
| 3.8–8.8 s | Flap along a curved flight path to the divination tower |
| 8.8–10 s | Brake, extend feet and land |
| 10–13.8 s | Rest on the tower |
| 13.8–15 s | Shrink and dissolve into violet/gold sparkles |
| 15–15.6 s | Move back to the classroom while fully invisible |
| 15.6–17 s | Materialize at the classroom |
| 17–20 s | Perch, then repeat |

The sprite sheet has eight poses in a 4-column, 2-row grid. Rendering uses fractional cell sizes because the generated sheet is 1774 × 887. Per-pose foot anchors reduce visible movement between sprite cells. Flight cycles wings-up, wings-out, wings-down, wings-out. Landing uses separate braking and folding poses. This is a stylized pose animation, not a full hand-drawn frame-by-frame film.

`NocturneOwl.sample(seconds)` is a pure timeline sampler. `NocturneOwl.create()` provides the canvas, asset loading promise, and renderer. Scene coordinates use 1672 × 941 reference units. HOME and DEST in `owl.js` define the two perch positions. Flight uses a cubic Bézier path, then a smooth landing approach. The reset happens only when opacity is zero.

Controls: Animate owl, Replay owl journey, the timeline scrubber (pauses the scene), and the shared pause, speed, and reduced-motion controls. Reduced motion shows the owl resting at home. Turning off owl animation also shows the home pose. Replay resumes playback, unless reduced motion is enabled.

Cat, water and window lights remain static for separate future steps. The sky animation is preserved. The existing `prototype/` is unchanged.

The supplied GIFs informed the requested flight and resting behavior; the generated owl retains the academy's own character design. Built-in imagegen generated `owl-sprites.png`; `prompts.json` records the prompt. The source GIFs are not embedded or redistributed.
