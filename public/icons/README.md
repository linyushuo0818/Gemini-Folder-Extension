# Extension icons

Design: Prism Index — Cotton Candy Sky (V3, soft-tipped pastel iridescent 4-point star over three stepped Liquid Glass index cards), rendered with Apple Icon Composer (`ictool --platform macOS --design-generation 27`) and exported as metadata-stripped PNGs at `16`, `32`, `48`, and `128` px.

`manifest.json` uses these PNGs for both `icons` and `action.default_icon`. Vite copies this directory from `public` into builds.
