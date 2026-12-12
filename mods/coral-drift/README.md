# Coral Drift

Ten painted fish have three swimming poses each. Four water tiles and four reef tiles vary the terrain, and faction mode changes the fish colors. See the [desktop scene](scene-preview.png), [mobile scene](scene-preview-mobile.png), and [swimming loop](preview-swim.gif).

## Pack and load

From the repository root, package the prepared assets.

~~~sh
node scripts/pack-mod.mjs mods/coral-drift --out=release/mods/coral-drift.hymod
~~~

Open the output through **Settings → Designs → Load .hymod…**. The current design requires a format-3 loader. The fish use the same proportional scale across poses. The nose aligns with the leading edge of the contact radius.

Run `node scripts/build-reef-mod.mjs` with Playwright and Chromium installed to rebuild the archive from [the retained artwork](source/v3/README.md). The [legacy manifest](source/legacy-v2/mod.json) accompanies the older format-2 design, which used separate body and tail assets.
