# Hayya graphical mods (`.hymod`), format 3

A `.hymod` is a ZIP containing a root `mod.json` and local raster images. Open a local file through **Settings → Designs → Load .hymod…**, or choose **Unload mod** to restore the original appearance and settings. Archives contain no executable mod code. Builds bundle the core simulation without the sample mod archives.

The archive and the settings snapshot from before the first mod are kept in IndexedDB. Reload restores the mod without reapplying its defaults over subsequent user edits. Replacing one mod with another retains the original pre-mod snapshot; unloading restores that entire snapshot, including custom dark/light palettes. If device storage is unavailable, loading still works for the current session and the UI reports that limitation. Validation and image preparation finish before activation; an unsupported or invalid archive leaves the current mod and settings unchanged.

The current web source supports format 3: optional randomized terrain tile sheets and cell animation rows, alongside the existing graphical mods, playground effects, anatomical tails and per-design faction hue references. It continues to load formats 0, 1 and 2.

## Manifest

Use UTF-8 JSON with `format: "hayya-mod"` and `formatVersion: 3`. This complete example declares all ten designs using fixed body sprites; its referenced files must exist in the ZIP. The optional sheet examples below can replace individual entries:

```json
{
  "format": "hayya-mod",
  "formatVersion": 3,
  "id": "my-world",
  "version": "1.0.0",
  "name": "My world",
  "author": "Your name",
  "description": "A graphical world for Hayya.",
  "assets": {
    "terrain": {
      "filler": "assets/earth.png",
      "border": "assets/coast.png",
      "playground": "assets/grass.png"
    },
    "cells": [
      { "level": 1, "image": "assets/cells/01.png", "mask": "assets/cells/01-mask.png", "tail": "assets/tail.png", "factionBaseHue": 210 },
      { "level": 2, "image": "assets/cells/02.png" },
      { "level": 3, "image": "assets/cells/03.png" },
      { "level": 4, "image": "assets/cells/04.png" },
      { "level": 5, "image": "assets/cells/05.png" },
      { "level": 6, "image": "assets/cells/06.png" },
      { "level": 7, "image": "assets/cells/07.png" },
      { "level": 8, "image": "assets/cells/08.png" },
      { "level": 9, "image": "assets/cells/09.png" },
      { "level": 10, "image": "assets/cells/10.png" }
    ],
    "birth": { "image": "assets/birth.png", "frames": 6, "columns": 6, "rows": 1 },
    "death": { "image": "assets/death.png", "frames": 6, "columns": 6, "rows": 1 }
  },
  "options": {
    "tileSize": 128,
    "borderWidth": 24,
    "tailDirection": "top-bottom",
    "tailProfile": "trail",
    "orientation": "full",
    "explosion": true,
    "birthEcho": true,
    "factionBaseHue": 210
  },
  "settings": {
    "colorMode": "dark",
    "glowRadius": 0,
    "glowIntensity": 0,
    "showCellBlobs": false
  }
}
```

`id` is a simple identifier of 1–100 characters: letters/digits followed by letters, digits, `.`, `_` or `-`; it cannot contain paths or spaces. Display strings are trimmed and limited to 80 characters for name, 40 for version, 100 for author and 600 for description. Missing metadata receives safe defaults.

One to ten cell designs are required, with unique integer levels 1–10. A missing level uses the closest declared design at or below it; levels below the first declared design use that first design. One level-1 image therefore covers every level. Only the body `image` is required; `mask` and `tail` are optional per design. Terrain images, birth and death sheets are optional. Without `playground`, the app background remains; without `filler`, original terrain is drawn; without `border`, no textured coastline ribbon is added. A missing tail draws no mod tail.

For the simplest mod, `assets` can be just:

```json
{ "cells": [{ "level": 1, "image": "assets/cell.png" }] }
```

## Designer options and editable defaults

`options` are fixed for the loaded mod. They are shown as designer facts in Designs; ordinary settings remain editable.

| Option | Default | Accepted values and meaning |
| --- | --- | --- |
| `tileSize` | 128 | 16–512 scene pixels; displayed width of a repeating playground/filler tile |
| `borderWidth` | 24 | 0–96 scene pixels; coastline ribbon width, with 0 disabling the ribbon |
| `tailDirection` | `top-bottom` | `top-bottom` or `left-right`; source image root-to-tip axis |
| `tailProfile` | `trail` | `trail` bends/tapers a cached trail; `anatomical` attaches a stem and full-width fin using two image draws |
| `orientation` | `full` | `full` rotates with swimming heading; `left-right` keeps sprites upright and mirrors horizontally |
| `spriteFit` | `contain` | `contain` draws the prepared frame inside the physical diameter; `cover` uses one shared scale so every pose's shorter visible axis reaches that diameter, preserving proportions while tails, fins and larger poses can extend beyond it |
| `spriteAnchor` | `center` | For `cover`, `center` registers the union center at the cell center; `front` registers its right-facing visible leading edge at the physical front, allowing extra length behind the body |
| `explosion` | `true` | Allows the mod death sheet; `false` suppresses it even when life animations are enabled |
| `birthEcho` | `true` | Allows ordinary birth echoes; `false` keeps `showBirthEchoes` off while the mod is active |
| `factionBaseHue` | 210 | 0–360 degrees; reference hue of the source art for faction recoloring |

Finite numeric options are clamped to their ranges. Invalid numeric/boolean types use defaults; an unsupported orientation, tail direction, tail profile, sprite fit or sprite anchor rejects the manifest. Allowing an effect does not force it on: the app's life-animation and echo switches still apply. Omitting `tailProfile` preserves older mods' `trail` rendering. Omitting `spriteFit` preserves their existing `contain` framing. `spriteAnchor` defaults to `center` and does not change `contain` geometry.

The optional `settings` object is an **initial app-default patch**, applied when the mod is loaded. Only recognized app settings are retained. Users can subsequently edit these values, and reload preserves those edits. App settings can include scene/physics defaults such as starting population or radius; visual assets themselves do not replace movement, combat, reproduction or collision rules.

App-setting numbers use the normal ranges and integer rounding, booleans require booleans, colors use `#RRGGBB`, and selects require a known choice. Palette arrays pass through normal palette validation. Invalid types and unknown/removed keys are ignored rather than merged into live settings. Supported retired keys migrate: `glow` → `glowRadius` and `newbornKillDelay` → `newbornMaturityPeriod`, with a valid canonical value taking precedence. The normal one-time default migrations also apply: unversioned `birthChance: 0.8` becomes 0.5 and unversioned `wanderStrength: 0.65` becomes 0.15. To preserve those exact custom legacy values, supply `reproductionProbabilityVersion: 1` or `wanderingVersion: 1` respectively. Retired aliases are omitted from normalized settings.

### Global playground effects

These ordinary app settings apply to both built-in terrain and all loaded mod graphics. They remain editable while a mod is active; they are not fixed designer `options`.

| Setting | App default | Accepted values and meaning |
| --- | --- | --- |
| `walkableInnerShadow` | `0.2` | 0–0.6; maximum darkening toward the centers of walkable regions |
| `terrainInnerShadow` | `0.3` | 0–0.6; maximum darkening toward the centers of unwalkable terrain |
| `sceneGradient` | `0.15` | 0–1; opacity of the global diagonal soft-light exposure/color overlay |
| `sceneGradientLightColor` | `#fff1d6` | `#RRGGBB`; light endpoint tint |
| `sceneGradientDarkColor` | `#182743` | `#RRGGBB`; dark endpoint tint |

Interior shadows use distance from region boundaries, increasing toward the interior rather than forming an edge vignette. Each connected region normalizes its own depth so its center can reach the selected maximum; viewport edges also bound the shading. A cached mask with a maximum side of 512 pixels is baked into the scene background. The diagonal warm-to-cool overlay is also cached and applies to the scene, with the settings UI drawn separately. These settings change appearance only; collision bodies, walkable area and life rules are unchanged. Values and tints are shared across dark/light modes.

A mod can set only the controls it needs. For example, this `settings` patch disables walkable shading, keeps terrain darkening at 30%, and customizes the diagonal overlay:

```json
{
  "settings": {
    "walkableInnerShadow": 0,
    "terrainInnerShadow": 0.3,
    "sceneGradient": 0.12,
    "sceneGradientLightColor": "#fff3d6",
    "sceneGradientDarkColor": "#153d57"
  }
}
```

Explicit zero is retained and disables its effect; it is not replaced by the app default. Omitted keys inherit the user's current choices when a mod is loaded, while older saved app settings acquire the new defaults. Mod replacement retains the original pre-mod snapshot, and unloading restores it. The current loader recognizes these optional settings in v0 (`appSettings` or `settings`), v1, v2 and v3 archives; these app settings alone do not require a format bump. Older loaders ignore unfamiliar app-default keys rather than rejecting the archive, so these effects require a current app build to appear.


## Image conventions

PNG, JPEG (`.jpg`/`.jpeg`), WebP, GIF and BMP are accepted. Transparent or opaque images work; an opaque cell image retains its rectangular background. Prefer transparent PNG/WebP for bodies, masks and effects, and seamlessly repeating tiles for terrain. Animated GIF/WebP playback is not the animation format: use the explicit frame sheets below. Resource paths are case-sensitive local paths of at most 240 characters using `/`; URLs, absolute paths, `..`, empty path components, backslashes and link entries are rejected.

**Bodies:** center the art and draw it facing **right**. Full rotation treats right as zero heading; left/right mode mirrors that art when swimming left. Fixed bodies preserve aspect ratio inside a transparent 192 × 192 prepared square. Animated body/mask squares start at 192 pixels and may share a smaller planned size to fit the prepared-image budget, as described below. With the default `spriteFit: "contain"`, the complete prepared square draws in the physical body's diameter; transparent padding therefore reduces perceived size.

Use `options.spriteFit: "cover"` for tightly cropped complete creatures whose shorter visible axis should fill the contact diameter. The renderer computes one stable visible-alpha union across every movement/state frame of each level, with a maximum one-pixel antialias guard. Alpha above 8/255 defines the visible bounds; masks never define them. One uniform scale is chosen from the **smallest individual pose's shorter visible axis**, excluding the guard: that limiting pose reaches the physical diameter, and all other nonempty poses reach at least that diameter. The whole source image receives the same scale, so tails, fins and larger animation poses can extend beyond the circular contact body without being stretched or clipped. The same union transform applies to every frame, normal and faction colors, rotation and mirroring; frames never independently zoom to fit. Geometry is cached, and normal-only scans retain no extra RGBA copy. Empty transparent designs use their complete frame as a finite fallback.

With the default `spriteAnchor: "center"`, the union center coincides with the cell center. For complete right-facing animals, `spriteAnchor: "front"` places the union's visible right edge at one physical radius in front of the center, while keeping its vertical center registered. The leading edge excludes the antialias guard. This puts opposing noses at their physical head-on contact point and leaves long tails extending behind the body, rather than letting expanded heads overlap across that point. The anchor is shared by every pose, so a pose whose nose is behind the maximum shared leading edge can still have a smaller visible contact gap. Rotation and upright left/right mirroring carry the same front anchor. Source alpha beyond the measured edge is retained.

`cover` changes only displayed framing. Collision radius, movement, combat and reproduction remain unchanged, and irregular silhouettes can still have transparent recesses inside their visible bounds. Keep a common source registration and crop across all states, apply identical transforms to the masks, and remove unused outside margins during authoring. This optional field works with the current loader without a format-version change; older loaders ignore it and keep their previous framing. Static fallback archives using it also need this current rendering support for the larger display size.

**Faction masks:** supply a grayscale image aligned with the body. White permits full hue rotation, black preserves the original hue, and gray blends between them; mask alpha multiplies that weight. A missing mask recolors the entire body. Source alpha is retained. Faction level brightness still multiplies the whole resulting RGB image, including black-mask regions: 65% at level 1, rising by 3.5 percentage points per level to 96.5% at level 10. The hue shift is the active faction hue minus the design's reference hue. Each `assets.cells[]` row may supply a finite `factionBaseHue` from 0–360; an absent, invalid or out-of-range value inherits `options.factionBaseHue` (default 210). This applies to both its body and tail when cached faction variants are prepared, allowing differently colored level artwork to share a coherent faction hue. Normal mode uses the original level artwork without faction tinting. A mask does not paint a chosen color onto grayscale source art; retain color in the source areas intended to shift.

**Tails:** with `left-right`, put the root at the left and tip at the right. With `top-bottom`, put the root at the top and tip at the bottom. No tail asset means no tail for that design. App tail length/width/opacity still apply. Faction tint covers the full tail; there is no separate tail-mask field.

The default `trail` profile bends the image along sampled world-space tail history and tapers the width toward the tip. `anatomical` instead uses the first 25% of the source length as a stem from the body's displayed rear anchor (0.85 physical radii behind its center), with the remaining 75% forming a fin that follows traveled positions. Head-only rotation moves the rear attachment without rotating the terminal fin. The two spans retain constant width: source alpha defines the fin silhouette, without age fade or a collapsed tip. For a fin cut from right-facing whole-fish artwork, mirror it horizontally so the root-to-tip axis points right while retaining the original dorsal/ventral arrangement. The renderer preserves that arrangement and uses the displayed rear in left/right mode. New/blocked swimmers receive a render-only extension until enough movement history exists; no simulation state or randomness is changed. Anatomical tails share birth growth/jitter with their body, while trail tails retain their existing birth visibility behavior. Design a narrow stem in the source's first quarter and the complete fin in its last three quarters.

**Terrain:** `playground` tiles the scene behind the cells. `filler` tiles the unwalkable polygon interiors. `border` is a horizontal coastline strip bent around polygon edges: its left-to-right axis follows the coastline, the top faces land and the bottom faces walkable water. Its aspect ratio sets the repeat distance at `borderWidth`. Avoid a visible seam between the strip's left/right ends. These pictures change appearance, not terrain geometry or walkable-area limits. Terrain tiling and coastline ribbons are baked into the existing background cache after layout/appearance changes.

## Randomized terrain and playground tiles

`assets.terrain.filler` and `assets.terrain.playground` accept either the existing image path or an object with `image` and optional `columns`, `rows` and `weights`. A supplied grid divides the entire resource into equally sized tiles, read **left to right, then top to bottom**. Either axis can be supplied on its own; an omitted axis defaults to 1. The `border` resource keeps its existing coastline-strip format.

```json
{
  "terrain": {
    "filler": { "image": "assets/earth-tiles.png", "columns": 3, "weights": [0.7, 0.15, 0.15] },
    "playground": { "image": "assets/grass-tiles.png", "columns": 2, "rows": 2 },
    "border": "assets/coast.png"
  }
}
```

Place that object inside `assets`. The earth sheet contains three tiles in one row: the first is selected with a 70% probability and each of the others with 15%. The grass sheet contains four tiles with equal probability. These are probabilities for individual placements; a finite surface does not guarantee exact percentages.

| Parameter | Default | Accepted values and meaning |
| --- | --- | --- |
| `image` | Required in an object | Local raster resource path |
| `columns` | 1 | Integer 1–16; number of tile columns |
| `rows` | 1 | Integer 1–16; number of tile rows |
| `weights` | Equal probability | One finite, nonnegative number per tile, with a positive total; values are relative weights |

Weights need not add up to 1: `[70, 15, 15]` produces the same probabilities as `[0.7, 0.15, 0.15]`. A weight of 0 excludes that tile. A wrong-length array, negative/nonfinite weight, zero total or invalid grid rejects the archive before activation. The source image must provide at least one pixel per grid slot on each axis.

`options.tileSize` sets the displayed width of **one tile**, with its aspect ratio preserved. Placement is stable at each surface coordinate, including when the cached background is rebuilt, so tiles do not reshuffle during animation. Visual selection does not consume simulation randomness. A plain image path keeps the existing single-image repeat; omitting the grid parameters preserves a fixed tile. For extremely thin tiles or very large surfaces, both tile dimensions increase together if necessary to keep the viewport grid within 32,768 placements. This preserves coverage and aspect ratio; resizing a viewport that needs this limit can change its tile spacing.

## Cell movement and behavior sheets

Each `assets.cells[]` entry may supply `frames`, `columns` and `rows` alongside `image`. The image is divided into equal grid cells; the **first row (index 0)** supplies the movement loop. Each loop reads left to right from column 0, using its declared number of frames. Without sheet parameters, the complete image remains the existing fixed sprite.

```json
{
  "level": 1,
  "image": "assets/cells/swimmer-sheet.png",
  "mask": "assets/cells/swimmer-mask-sheet.png",
  "frames": 6,
  "columns": 6,
  "rows": 4,
  "chase_line": 1,
  "chase_frames": 6,
  "flee_line": 2,
  "flee_frames": 4,
  "attack_line": 3,
  "attack_frames": 5
}
```

| Parameter | Default | Accepted values and meaning |
| --- | --- | --- |
| `columns` | `frames`, or 1 when both are omitted | Integer 1–16; columns in the source sheet |
| `rows` | 1 | Integer 1–16; rows in the source sheet |
| `frames` | `columns` | Integer 1–`columns`; movement frames on row 0 |
| `chase_line`, `chase_frames` | Movement loop | Paired zero-based row index and frame count for chasing |
| `flee_line`, `flee_frames` | Movement loop | Paired zero-based row index and frame count for fleeing |
| `attack_line`, `attack_frames` | Movement loop | Paired zero-based row index and frame count for attacking |

Each behavior pair must provide both fields. A line must be an existing integer row index from 0 through `rows - 1`; its frame count must be an integer from 1 through `columns`. Unused columns and rows are ignored. For example, `frames: 4` alone describes four movement frames in a single row; `columns: 4` alone selects the same layout. Invalid grids, incomplete pairs and nonexistent lines reject the archive before activation.

Movement, chase and flee loops play at **8 frames per scene second**. Chasing selects the chase row, fleeing selects the flee row, and other movement uses row 0. An attack takes precedence and plays its row once per combat attempt; after its frames finish, the current movement behavior resumes. An absent behavior pair falls back to the movement loop. Pause freezes sheet playback, and playback speed follows scene time. The life-animation switch controls birth/death effects separately from these body loops.

Each frame retains the existing physical diameter, aspect fit, orientation, faction recoloring and birth growth/jitter. Keep artwork centered consistently across the sheet. An optional mask uses the same grid with corresponding frames aligned to the body. The optional tail remains a separate fixed image; these fields animate the body. Declare `formatVersion: 3` when using terrain or cell sheets so older loaders reject the archive cleanly.

## Birth and death frame sheets

Both `assets.birth` and `assets.death` accept an image path or an object with `image`, `frames`, `columns` and `rows`. Defaults are one frame, `columns = frames`, and `rows = ceil(frames / columns)`. Supply 1–16 frames; columns and rows must each be integers from 1–16 and provide at least that many grid slots. Frames are read **left to right, then top to bottom**, in equal-size cells. Any unused final slots are ignored.

Use centered, consistently sized frames. Each is aspect-fitted to a 128 × 128 prepared cell; playback selects a cached frame without decoding again. Birth sheets overlay the built-in growing/shaking mod body at 2.5 times its physical radius in width, and death sheets draw at 3 times the captured radius. Both follow the mod orientation and fade over the editable `birthAnimationDuration` / `deathAnimationDuration` in scene time. Sheets are shared by all levels/factions and keep their source colors. With no birth sheet the body still grows/shakes; with no death sheet there is no mod death burst. `showLifeAnimations: false` disables both animations, and `explosion: false` additionally prohibits the death sheet. Logical death, corpse memory, maturity and life timers keep the app's rules.

## Versions and compatibility

Current `formatVersion` is **3**. Format 3 adds randomized terrain/playground tile grids and cell movement/chase/flee/attack frame rows. Declare version 3 when relying on these features: format-2 loaders, including the currently delivered APK/SCR, reject the archive before activation. The source loader accepts versions 0, 1, 2 and 3; future, negative or noninteger versions fail before activation.

The current loader also plans animated body/mask resolution within the existing prepared-image budget. This is a loading policy, with no new manifest field or format version. Earlier format-3 loaders understand the sheet fields but can reject large masked sheets because they always prepare 192-pixel frames. Such archives, including Emberkin Caldera's animated pack, require the current loader; their format-2 static variants remain the compatibility fallback.

Format 2 added `options.tailProfile` and per-design `assets.cells[].factionBaseHue`; an older v35 loader rejects that version before activation. The preserved Coral Drift mod 1.0.0 archive uses format 2; Coral Drift mod 2.0.1 uses format 3. From Field to Crown remains format 1 with its original bytes/hash. Existing archives without the new sheet parameters keep their fixed sprites and repeating terrain images.

Unversioned/version-0 archives are normalized to the current format; `schemaVersion` is accepted as an older version field, and version 0 may use `format: "hymod"`. Supported v0 aliases are top-level assets, `cell` for a single design, a level-keyed `cells` object, body `body`/`path`, animation `path`, `modSettings` for designer options and `appSettings` for the app-default patch. Orientation aliases `horizontal` and `target` normalize to `left-right` and `full`. Version-1 archives retain trail tails and the global reference hue when the new fields are absent. New archives should use the current names above.

Unknown metadata/options do not create new capabilities and are dropped by normalization. Unknown app defaults are ignored. A declared newer format is rejected rather than guessed, keeping the prior scene/mod intact. No archive file is executed.

## Resource budgets

| Resource | Limit / preparation |
| --- | --- |
| Complete archive | 32 MiB compressed; 64 MiB total declared uncompressed data |
| ZIP entries | 128, including directory/ancillary entries; 16 MiB compressed or uncompressed per entry |
| Manifest | Root `mod.json`, at most 64 KiB |
| Source raster | At most 4096 pixels per side and 8,388,608 pixels total; header dimensions and decoded dimensions are checked |
| Prepared bodies/masks | Fixed sprites 192 × 192; animated frames use a shared 64–192 pixel square in steps of 16, with aligned masks |
| Prepared tails | At most 256 pixels on the longest side, without upscaling |
| Terrain/cell grids | Each axis 1–16; cell loops use at most 16 frames per row |
| Prepared terrain tiles | At most 512 pixels on the longest side per tile, without upscaling |
| Surface placement grid | At most 32,768 tiles per viewport grid; excessive counts uniformly enlarge the displayed tiles |
| Prepared effect sheets | Up to 16 frames, each 128 × 128 |
| All prepared graphics | 24 MiB RGBA budget; duplicate resources in the same role are reused |
| Derived faction variants | At most 6,291,456 pixels (24 MiB RGBA); animated frame resolution adapts to fit before falling back to prepared source images |
| Cached curved tails | At most 4,194,304 pixels (16 MiB RGBA), shared across cells; each surface longest side ≤1024 pixels |
| Anatomical body/fin atlases | At most 8,388,608 pixels (32 MiB RGBA) in shared pages, each side ≤2048 pixels |

Additional memory includes the saved archive, decoded/source pixel data used for tinting, the app's background and normal caches, and temporary load-time preparation; the 24 MiB prepared budget is not a total-process memory ceiling. Anatomical atlases retain original prepared assets but release copied owned faction canvases, avoiding duplicate persistent variant buffers. The ZIP reader accepts unencrypted stored/deflated entries with matching metadata and CRCs, including ancillary-file checks. ZIP64, split archives, duplicate/overlapping entries, links and special files are rejected. Validation checks resource budgets before/while decompressing and prepares all referenced images before committing a load.

Before image decoding, the loader estimates unique prepared allocations from image metadata and cache keys, including masks with their body letterboxing, referenced state frames, repeated terrain resources and shared birth/death sheets. It chooses the largest animated body/mask side from **192, 176, …, 64** that fits the 24 MiB budget. Under-budget mods keep 192-pixel frames; fixed bodies/masks stay at 192 and tails, terrain and effects retain their existing caps. If even 64-pixel animation frames cannot fit, preparation rejects the archive. Runtime allocation still enforces the same strict budget and releases prepared surfaces after a failed load.

Animated faction bodies separately share the derived-variant budget across all levels, state rows and active factions. Before recoloring, the renderer reserves the existing static-body and tail costs, counts shared animation frames once per level and chooses an animation-frame resolution that fits the remaining budget. This recoloring stage retains the normal-mode prepared artwork and fixed-body resolution; masks and source alpha still apply before downscaling. For example, 80 unique prepared 192-pixel frames with no tails fit at 192 pixels for two factions and 99 pixels for eight. Actual resolution depends on the mod's frame sizes and other resources. If the graphics still cannot fit, the existing source-image fallback applies.

Trail tails sample at most 7/5/4 points and refresh at most approximately 15/10/5 Hz for High/Medium/Low, with a small live connector between the body and cached tail root. Anatomical tails locate two arc-distance positions in bounded history and use two direct image draws, with no per-cell raster tail surface, mesh or live blur. Their bodies/fins share atlas pages with transparent gutters and source rectangles, transferring to immutable ImageBitmaps when supported and retaining a shared-canvas fallback. Atlas preparation keeps source resolution/detail unchanged; an ordinary fish still uses one body draw plus two tail draws. Visible death sheets remain capped at 48/32/20. Pixel reads, faction variants and coastline construction happen on preparation/invalidation, with prepared/cached images used during steady rendering. Custom tails and effects add work beyond the first tail-free example; benchmark the actual content you ship.

## Pack and rebuild

Use the [standalone mod editor](MOD-EDITOR.md) to edit a sample mod from this checkout, then select **Export .hymod**. To pack the same prepared images and manifest from the command line, run the packer from the repository root.

~~~sh
node scripts/pack-mod.mjs mods/coral-drift --out=release/mods/coral-drift.hymod
~~~

Open the output through **Settings → Designs → Load .hymod…**. The app validates the archive before activation. Each sample has its own instructions for rebuilding from the retained image sources.

- [From Field to Crown](../mods/field-to-crown/README.md) uses upright fantasy rank sprites and six-frame effects.
- [Coral Drift](../mods/coral-drift/README.md) uses animated fish and weighted terrain tile sheets.
- [Sugarwild](../mods/sugarwild/README.md) uses selective faction colors and separate movement and fleeing loops.
- [Emberkin Caldera](../mods/emberkin-caldera/README.md) uses selective faction colors and separate movement, chasing and attacking loops.
