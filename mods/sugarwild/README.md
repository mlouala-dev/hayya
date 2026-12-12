# Sugarwild

A confectionery world for Hayya: ten jelly-hearted candy creatures cross a quiet biscuit field between chocolate islands edged with ivory icing. Berry jelly cores and selected berry stripes change faction hue; ivory, mint, teal, yellow, caramel and chocolate materials keep their source hues.

## Choose an archive

| Archive | Loader | Creature graphics |
| --- | --- | --- |
| sugarwild.hymod | Format 3 | Four movement poses and four fleeing poses per level |
| sugarwild-static.hymod | Format 2 | The first movement pose, with the same selective mask |

Import the chosen file through **Settings → Designs → Load .hymod…**. Neither archive nor its source art is bundled in APK/AAB/SCR packages. The static fallback keeps the same biscuit/chocolate landscape, icing and short birth/death effects; its creature bodies remain fixed.

The animated sheets are exactly four columns by two rows. Row zero contains the four movement frames; `flee_line: 1` and `flee_frames: 4` select row one while fleeing. Chase and attack rows are omitted, so those states use the movement loop. Each loop advances at eight frames per scene second. The source poses share a three-quarter right-facing view with consistent anatomy and scale. Left-right orientation keeps land creatures upright and mirrors their graphics when heading left; simulation angles and behavior stay unchanged. There are no separate tail assets.

The starting collision radius is 24 pixels and grows by a factor of 1.1 per level. Existing life, movement, combat, reproduction and collision rules continue to apply. Terrain image width is 512 scene pixels; icing follows chocolate edges at a 12-pixel ribbon width. The ordinary appearance defaults reduce glow, grid and shading so the materials remain readable.

## Selective faction masks

Every body sheet has a matching grayscale mask with exactly the same grid. White permits hue rotation, black protects source hue and gray blends between them. The mask's alpha is opaque; transparent body pixels remain transparent through the body's own alpha. Hayya's ordinary level brightness adjustment still affects the complete sprite, including protected materials.

Masks are derived from the prepared source artwork using HSV thresholds around berry magenta at 330°. Hue distance up to 14° receives full weight, fading to zero at 28°. Saturation weight rises from zero at 0.25 to full at 0.55; value weight rises from zero at 0.10 to full at 0.24. Both transitions use a smooth curve. Other source colors are retained. The builder never paints or recolors body pixels while preparing a mask.

## Retained sources and rebuild

`source/asset-index.json` records these generated inputs:

| Source | Layout | Prepared output |
| --- | --- | --- |
| `level-01-sheet.png` … `level-10-sheet.png` | Eight transparent poses, four columns × two rows | Body and mask sheets, each 768 × 384; 192 × 192 per frame |
| `biscuit.png`, `chocolate.png` | Quiet seamless material tiles | 320 × 320 each |
| `icing-strip.png` | Simple ivory icing ribbon, horizontal repeat | 512 × 64 |
| `birth.png`, `death.png` | Four effect frames each | 512 × 128 strips, 128 × 128 per frame |

The builder finds the eight principal alpha components in each creature source, groups the top four as movement and the bottom four as fleeing, and orders each row left to right. Source metadata can instead provide eight explicit pixel `frameBounds` rectangles `[left, top, right, bottom]`, with exclusive right/bottom edges. Component ownership retains each creature's complete antialiased silhouette while excluding neighboring poses from overlapping rectangular crops.

Across all eight poses, the builder registers each sprite by its solid-alpha centroid and crops one tight union of the registered silhouettes. Visible crop bounds use alpha above 8/255, with one source-pixel antialias guard; imperceptible fringe outside that guard is trimmed. That union is centered geometrically and uses one common uniform scale. This removes the former ten-pixel reserve and the additional blank margins caused by an asymmetric centroid. Pixels with alpha below 128 do not influence registration; source proportions, relative animation motion and transparency inside the crop are preserved. The static images use prepared frame zero and its matching mask.

Both manifests use `spriteFit: "cover"` and `spriteAnchor: "front"` with Hayya's current renderer. One stable fit covers the level's movement and fleeing poses without stretching the artwork. The smallest pose's shorter visible dimension spans the existing contact diameter; the registered leading edge stays at the front contact radius, while larger poses or longer decorations may extend behind it. This avoids frame-by-frame size pumping and head-to-head overlap caused by centering a long silhouette. Collision radii and simulation rules remain unchanged. Version 1.0.1 crops and repacks the retained artwork; it does not redraw any source PNG or change terrain and effects.

The level progression is Mallowdrop, Jellybud, Waferpip, Licorice Scout, Shellbun, Sugarbell, Licorice Loper, Waferdrake, Sugar Regent and Candy Sovereign.

From the repository root:

```powershell
node scripts/build-sugarwild-mod.mjs
```

The build uses the project's local Playwright/Canvas runtime, writes both standalone archives, and records source hashes, component bounds, anchors, mask samples, dimensions and archive hashes in `source/build-receipt.json`. Both finished archives are decoded through Hayya's owning loader to check their actual prepared image budgets and frame layouts. `preview.png` shows all eighty poses and the material tiles. `--manifest-only` writes the two canonical manifests and creates an initial source index without processing images. During authoring, `--prepare-level=1` prepares one level and any landscape inputs already present, writing a separate `source/prepare-level-01.json` receipt and `source/previews/level-01.png` without packaging incomplete archives.

The animated archive prepares 80 bodies and 80 masks at 192 × 192: 22.5 MiB. Two material tiles add 0.78125 MiB, icing adds 0.125 MiB, and both effect sheets add 0.5 MiB, for a total of **23.90625 MiB**, within the 24 MiB prepared-image limit. The static fallback prepares **4.21875 MiB**. Runtime tint, pixel-source and background caches have their own bounds. Both archives contain only their referenced prepared images, a root manifest and this README; raw generated art and preparation metadata stay outside the archives.
