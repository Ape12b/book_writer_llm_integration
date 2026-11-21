# Gentle lake animation

Open `../index.html` in Edge or Chrome. The viewer now renders `03-water.png` through an independent Canvas 2D water layer. The original PNG remains untouched.

The lake texture, including its existing building reflections, is sampled in two-pixel horizontal bands. Two slow horizontal waves and one small vertical displacement bend the reflected windows and building shapes. Depth-dependent amplitude keeps distant water quieter. Soft turquoise ripple arcs and gold reflection streaks shimmer without random per-frame flicker.

The original image's alpha masks the final render, keeping the shoreline and all effects inside the lake silhouette. Terrain, buildings, creatures and sky are not distorted. This is an artistic texture animation, not a physical water simulation or dynamically generated scene reflection. The warm reflections already painted into the water are the ones being animated.

Controls: **Animate water**, **Water only**, and **Ripple strength** (0–1.5, default 0.8). Shared pause and speed controls apply. Reduced motion and disabling water animation show the original static image with no extra glints. Pausing freezes the current surface. Hidden tabs stop advancing time.

Wave and shimmer phases repeat every 32 seconds at normal speed. The renderer updates at about 30 frames per second; the rest of the scene retains its existing animation loop. No external dependencies, new generated images, or pixel-read APIs are required, so file-based previews work without canvas readback permissions.

`NocturneWater.displacement(y,seconds,strength)` is the pure wave sampler. `create()` returns the canvas, image loading promise, and `draw(seconds,strength,animated)` renderer. The shared 1672 × 941 coordinate system keeps the layer aligned with the academy artwork.

Validation: JavaScript syntax, bounded/finite displacement, exact periodicity, zero-strength behavior, source sampling bounds and final alpha-mask compositing were checked programmatically. Visual browser playback remains unverified because automation cannot access the local-file preview.
