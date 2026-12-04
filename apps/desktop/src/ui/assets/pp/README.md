# Plunder & Prose artwork drop-in folder

Put finished art here at the exact paths listed in `design/plunder_and_prose/asset_requests.json` (the `outputPath` of each entry).
The app finds files by path without extension, so `bg/harbour_backdrop.png` or `.webp` both work. No component change is needed:
until a file exists, the UI shows a clearly marked temporary CSS/SVG fallback (`data-art="temporary"`).
Do not put text, buttons or manuscript surfaces into art. Do not commit raw stock references.
