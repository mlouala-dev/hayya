# Emberkin Caldera

Ten obsidian salamanders cross quiet lava channels between basalt islands and charred, ember-lit rims. Their painted violet crystals and selected violet fissures change faction hue; molten orange and black obsidian retain their source hues. Every sprite includes the whole tail, facing head-right and tail-left in the source art.

The level progression is Cinderling, Coalstep, Scoria Runner, Glassback, Fissure Guard, Magmafin, Obsidian Warden, Crystalfault, Caldera Titan and Emberkin Sovereign.

## Choose an archive

| Archive | Loader | Salamander graphics |
| --- | --- | --- |
| emberkin-caldera.hymod | Current format-3 loader with budget-aware animation preparation | Four relaxed poses, four chase poses and four jaw-snap attack poses per level |
| emberkin-caldera-static.hymod | Format 2 | The first relaxed pose and its matching selective mask |

Import a file through **Settings → Designs → Load .hymod…**. Mod archives and their source art are excluded from APK/AAB/SCR packages. The static fallback keeps the same basalt, charred rim and four-frame birth/death effects, with the quiet first lava tile as its repeating background.

Version 1.0.1 crops the existing salamanders more tightly without redrawing them. Both manifests select `spriteFit: "cover"`: the current renderer chooses one shared scale from the smallest visible short axis across all twelve poses, so every pose spans at least the contact diameter. `spriteAnchor: "front"` places the registered visible front at the physical radius. This keeps approaching heads aligned with contact while preserving proportions and allowing long tails and larger poses to extend behind the collision circle. One shared vertical union center and scale preserve animation registration. This requires the updated loader/renderer; older format-2 loaders retain ordinary frame sizing. The simulation's cell radii and contact rules are unchanged.

The animated cell sheets are four columns by three rows. Row zero contains relaxed undulation (`frames: 4`); `chase_line: 1` / `chase_frames: 4` select row one, and `attack_line: 2` / `attack_frames: 4` select the jaw snaps in row two. No fleeing row is supplied, so fleeing uses relaxed movement. Each loop advances at eight frames per scene second. Full orientation follows the simulation heading; no separate tail asset is used.

The initial body radius is 24 pixels, growing by a factor of 1.1 per level. The ordinary simulation, contact and life rules continue to apply. The mod supplies visual materials and initial appearance defaults; it does not introduce heat damage or other new mechanics.

## Lava and faction color

The main lava sheet contains four 384 × 384 tiles in a two-by-two grid. Stable random placement uses weights `[0.60, 0.25, 0.10, 0.05]` in row-major order. Tiles display at a width of 512 scene pixels, with quiet compatible edges. Basalt covers unwalkable islands. The crop correction preserves each archive's existing coast-width preset: a 34-pixel charred ribbon in the main mod and 14 pixels in the static fallback.

Each body sheet has a matching opaque grayscale mask: white permits hue rotation, black protects hue, and gray blends between them. Body alpha retains the source silhouette. Hayya's existing level brightness adjustment still affects both tinted and protected materials.

Masks are derived from HSV color around violet at 280°. Hue distance up to 14° receives full weight, fading to zero at 28°. Saturation weight rises from zero at 0.25 to full at 0.55; value weight rises from zero at 0.10 to full at 0.24. Smooth transitions preserve antialiasing and glow edges. The builder derives only the mask; it does not paint or recolor the salamander artwork.

## Retained sources and rebuild

`source/asset-index.json` declares the generated inputs and any explicit crop overrides:

| Source | Layout | Prepared output |
| --- | --- | --- |
| `level-01-sheet.png` … `level-10-sheet.png` | Twelve transparent poses, four columns × three rows | Body and mask sheets 768 × 576; twelve 192 × 192 source frames |
| `lava-atlas.png` | Four mutually compatible tiles, two × two | `assets/terrain/lava-tiles.png`, 768 × 768 |
| `basalt.png` | Quiet repeating dark rock | 384 × 384 |
| `rim-strip.png` | Horizontal charred, ember-lit rim | 512 × 64 |
| `birth.png`, `death.png` | Four ember-crack/spark and ash-bloom frames | 512 × 128 strips; four 128 × 128 frames each |

The builder finds twelve principal solid-alpha components, groups them into three rows of four, and orders each row left to right. `frameBounds` can override the twelve `[left, top, right, bottom]` source-pixel rectangles; right and bottom are exclusive. Automatic crop bounds use owned visible pixels with alpha above 8 and a one-source-pixel antialias guard, excluding neighboring poses and nearly invisible fringe.

All twelve poses share one scale and a whole-sprite alpha² centroid registration. Only source alpha ≥128 contributes to the anchor, with squared weights reducing the influence of fine translucent details. Their registered visible union is cropped, centered geometrically and fitted to the longest frame axis with a one-pixel antialias guard. This removes the former ten-pixel reserve and asymmetric padding while preserving pose-to-pose registration, common scale and whole tails. The static body/mask are aligned crops of source frame zero; its lava tile is an exact crop of the prepared atlas's top-left tile. `frameCrop` and per-frame alpha bounds in the build receipt record the resulting geometry.

From the project root:

```powershell
node scripts/build-emberkin-mod.mjs
```

The local Playwright/Canvas build writes both standalone archives, `preview.png`, and `source/build-receipt.json`. The receipt records raw source hashes, component bounds, anchors, mask samples, prepared dimensions and archive hashes. Both archives are then decoded through Hayya's owning loader to verify frame layouts and actual graphics budgets. `--manifest-only` writes the two canonical manifests and an initial source index. During authoring, `--prepare-level=1` writes a separate first-level preview/receipt without packaging incomplete archives.

The current loader chooses 144 × 144 prepared animation frames for the complete 120-frame body/mask set. Those images use 18.984375 MiB; four lava tiles, basalt, the rim and both effect sheets bring the main archive to **22.421875 MiB**, within the 24 MiB prepared-image limit. The static fallback retains 192 × 192 bodies/masks and uses **4.5625 MiB**. Earlier format-3 loaders without adaptive preparation may reject the large animated set; the static fallback avoids that requirement. Raw art and source metadata remain outside the `.hymod` archives.
