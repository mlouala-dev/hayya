# From Field to Crown

Ten upright fantasy sprites progress from a peasant to a crowned champion. The design includes grass, earthy terrain, cliff shores, and six-frame birth and death effects. Its manifest lists the artwork and appearance defaults.

## Pack and load

From the repository root, package the prepared assets.

~~~sh
node scripts/pack-mod.mjs mods/field-to-crown --out=release/mods/field-to-crown.hymod
~~~

Open the output through **Settings → Designs → Load .hymod…**. The design uses format 1.

Run `node scripts/build-example-mod.mjs` with Playwright and Chromium installed to rebuild from the generated artwork in [the source directory](source/). The [asset index](source/asset-index.json) records the source files and animation layouts.
