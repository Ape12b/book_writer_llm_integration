STORYSUTRA — FLOATING ISLAND HUB PROTOTYPE

OPEN
Double-click "Open Hub.cmd", or open index.html in Edge/Chrome.
Keep index.html, app.js, styles.css and the assets folder together.
No install, server, external fonts, account connection or network access is needed.

WHAT WORKS
- Approved Blender island, luminous monk and localized lower-hemisphere mist.
- Automatic 90-second turn; speed slider 0.25x–4x (360–22.5 seconds per turn).
- Pause/resume, reverse, reset, and horizontal drag-to-turn.
- With the island focused: arrows turn, Space pauses, Home resets, +/- changes speed.
- Speed and direction persist locally in this browser.
- Reduced-motion preferences start the island paused. Background tabs pause work.
- Four clickable menu placeholders: Write, Read, Analytics, LLM connections.
- Header navigation, bottom dock, help, notifications, profile and display preferences.
- Modal panels support Escape, close button, return button and backdrop dismissal.
- Responsive layout for desktop, tablet and phone.

PLACEHOLDERS
Workspace panels are intentionally previews; they do not save stories, import books,
track activity or connect providers. The analytics chart is illustrative. No account
or activity status is invented. The existing Electron/React app is unchanged.

HOW THE ISLAND WORKS
120 RGBA WebP images rendered in Blender 5.3, one every three degrees. The canvas
crossfades neighboring views. This is a pre-rendered interactive turntable, not a live
3D model. Water, mist and the windmill blades are a frozen snapshot; they rotate with
the island but do not independently animate. This avoids loading the source model's
millions of polygons or translating its Blender shaders into a browser renderer.

The browser keeps at most 18 frame-image references in its LRU cache, rather than
preloading all 120 decoded images. At 768 square RGBA this is approximately 40.5 MiB
of referenced bitmap pixels, plus browser/GPU/HTTP-cache overhead; it is not a measured
total RAM limit. Assets/manifest.json gives the actual compressed view-bank size.

APP INTEGRATION
The existing application is Electron/React. This is a separately reviewable visual
prototype in design/storysutra_hub. It can be bundled locally in Electron, or the
layout and turntable controller can be moved into a React hub component. Connect
the four data-panel actions to real routes only when the visual design is approved.
Do not put the high-detail .blend file in the browser bundle.

SOURCE AND REPRODUCTION
Approved source: ../academy_world/storysutra_gui_turntable/
StorySutra_GUI_Localized_Mist_v3_visible.blend (not modified by this prototype).
render_turntable.py produces authoring PNGs; convert_views.py compresses to WebP.
render_report.json records rendering resources. render_frames/ is an authoring
intermediate folder and is excluded from the portable hub ZIP.

VERIFICATION
test_hub.cjs runs the actual page in the repository's existing Electron runtime,
with an isolated workspace-local profile. verification/checks.json records checks;
desktop, phone and placeholder screenshots are in verification/. It checks loading,
menu panels, speed, reverse, pause, keyboard, dragging, reduced motion and overflow.
Run this from the repository root with node_modules/electron/dist/electron.exe.

No existing app files, Blender scenes or user data were overwritten.
