# Cat transformation animation

Open `../index.html` in a desktop browser. The library cat changes between three forms, all with the same black-and-indigo fur and purple shading:

1. Witch cat: purple hat and crescent collar.
2. Ninja cat: indigo headband and scarf.
3. Halloween cat: wide surprised eyes and curled tail.

The cycle lasts 24 seconds. Each form rests for six seconds with a short alternate pose, followed by a two-second pink smoke explosion. The effect uses eight successive sprite frames. The form switches during the dense central smoke; the cat is not drawn during the three covering frames, preventing a visible costume pop. The Halloween form returns to the witch form under the same effect. Sprite cells share a foot anchor beside the library.

`cat-forms.png` is a 3-column, 2-row sprite sheet: forms left to right, primary poses in row one and blink/crouch poses in row two. `transformation-burst.png` is a 4-column, 2-row chronological effect sheet. Both have alpha transparency; some generated atmospheric edge glow remains around the cat sprites. No source stock clips or reference images are embedded in the preview or redistribution pack.

Use **Transform cat now** to begin the next transition, **Replay cat cycle** to restart, or the cat timeline to inspect a phase (scrubbing pauses the scene). Shared pause, speed and reduced-motion controls apply. Reduced motion holds the first form without smoke or idle movement. The owl and sky continue their independent loops; water and window lights remain pending.

`NocturneCat.sample(seconds)` returns a pure timeline state. `create()` returns the canvas, loading promise and draw function. All placement uses the shared 1672 × 941 scene coordinates. Assets are preloaded with the owl and sky before animation starts.

Built-in imagegen created both sheets using the supplied clips as form references and the explosion illustration as an effect reference. The ninja was corrected to match the other cats' coat color. Full prompt records are in `prompts.json`. Timeline checks verify form order, the hidden switch, effect-frame bounds and exact loop closure. Browser visual playback has not been verified by automation due to local-file restrictions.
