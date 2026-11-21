# Nocturne animated academy prototype

Open `index.html` directly in a modern desktop browser. No installation, account, API key, or network connection is needed. Alternatively run `node server.cjs` here and visit http://127.0.0.1:4173.

Includes lake distortion and reflection glints, drifting cloud layers, a flying owl, a wandering cat and fireflies. Pause and reduced-motion controls stop movement. System reduced-motion preferences are respected. Building hotspots and navigation open explanatory room previews. Assistant availability is simulated with a checkbox.

The background is the approved generated mockup, including its baked-in labels. This is an atmosphere prototype, not a production editor. For Kiro implementation, separate illustration layers from live UI, replace the baked-in labels with semantic controls, and connect real room screens and assistant health. The hidden chamber currently obscures its label when unavailable; replacing its illustrated doorway requires a clean background layer.

Rendering uses dependency-free HTML/CSS and Canvas 2D; portable to a desktop webview. Animation pauses time advancement when the document is hidden.
