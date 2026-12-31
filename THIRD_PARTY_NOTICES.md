# Third-party notices

## Kubai Icons

The static Outline, Solid, and UI control icons are exported from the MIT-licensed [line icon definitions](https://github.com/kubai087/kubai-icons/tree/29b163323bb8a6ec228776b122f7ca41800f8c1a/icons-line) (`outline` and `fill` variants at stroke width `1.75`).
The static Duotone project and UI control icons are from the MIT-licensed [duotone icon definitions](https://github.com/kubai087/kubai-icons/tree/ef31a206cc139fc83fec2ca9397749262f8c033e/icons-duotone).
The hover icon motion runtime in `src/content/ui/projectIconMotion.ts` is adapted from the MIT-licensed `packages/core` runtime (`duotone.js` and `line-motion.js`) in `kubai087/kubai-icons`.
The [original icon license](https://github.com/kubai087/kubai-icons/blob/29b163323bb8a6ec228776b122f7ca41800f8c1a/LICENSE-ICONS) follows.

~~~text
MIT License

Copyright (c) 2026 Kubai087 and the Kubai Icons contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~

## Liquid Glass (`bilalgursen/liquid-glass`)

The WebGL2 liquid-glass engine, GLSL refraction shaders, local DOM snapshot painter, surface material parameters, luminance adaptation, and imperative layer controller in `src/content/ui/liquidGlass/` (`engine.ts`, `domSnapshot.ts`, `surface.ts`, `layer.ts`) are adapted from the MIT-licensed [liquid-glass](https://github.com/bilalgursen/liquid-glass/tree/64e81488d06060c6e5d3a4625a25d8fcf31afc0b) (`src/components/liquid-glass/`) at commit `64e81488d06060c6e5d3a4625a25d8fcf31afc0b`.

~~~text
MIT License

Copyright (c) 2026 Bilal Abdullah Gürşen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~

Upstream `bilalgursen/liquid-glass` incorporates frosted/clear material optics, squircle corners, and luminance adaptation from [unzoid/liquid-glass](https://github.com/unzoid/liquid-glass) (`918891d`, MIT), press light and pull motion parameters from [Glass-HQ/liquid-glass](https://github.com/Glass-HQ/liquid-glass) (`0.0.2`, MIT), bezel refraction optics from [0kzh/glisse](https://github.com/0kzh/glisse) (MIT), and smooth-union SDF cohesion from [iyinchao/liquid-glass-studio](https://github.com/iyinchao/liquid-glass-studio) (MIT).

~~~text
MIT License

Copyright (c) 2026 Glass HQ
Copyright (c) 2026 unzoid
Copyright (c) 2026 ktiays (UiUi)
Copyright (c) 2025-2026 ktiays (IPR)
Copyright (c) 2024-Present ktiays (Respring)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software
and associated documentation files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
~~~
