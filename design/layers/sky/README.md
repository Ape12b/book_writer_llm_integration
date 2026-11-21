# Animated sky

Open `../index.html` to preview the sky on the academy. Select **Sky only** for an unobstructed view. This works directly from disk, with no server, dependencies or API keys.

## Assets and rendering

- `sky-base.png`: fixed opaque gradient and star field.
- `aurora-01.png` through `aurora-04.png`: four transparent aurora phases, all 1672 × 941.
- `clouds.png`: transparent cloud strip, also full canvas size.

The default aurora loop is 24 seconds: six seconds per transition, including frame 4 to frame 1. Smoothstep interpolation blends adjacent frame opacity weights, whose sum is always one. The aurora container uses isolation and plus-lighter blending to avoid the brightness dip of ordinary overlapping opacity layers. All frames are preloaded before motion starts. Stars never crossfade because they exist only in the fixed base image.

The cloud texture repeats horizontally over 100 seconds. Its generated image has transparent margins; background-position advances one texture width and wraps. Cloud opacity is deliberately subdued for this scene. Speed choices scale both animations, preserving elapsed phase. Reduced motion shows phase one with clouds held still; pause freezes the current phase. Hidden tabs stop advancing elapsed time.

The original full sky layer remains available as `../01-sky.png`; the layer inspector now renders the separated sky stack in its place. Other scene layers remain static. This does not modify the older `prototype/` scene.

These are generated keyframes, not an optical-flow animation: the ribbons gently dissolve between slightly different shapes rather than physically morphing. A seamless timeline wrap is implemented; the visual quality remains a concept-art preview and may benefit from hand cleanup.

The built-in imagegen tool generated the assets. `prompts.json` contains the complete prompts. Checked that every image is 1672 × 941 and that aurora and cloud files have real alpha transparency.
