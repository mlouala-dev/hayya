# Coral Drift artwork

The retained generated source files are `fish-atlas-clean.png`, `water-atlas-refined.png`, `coral-atlas-refined.png`, and the optional `border-strip.png`. The [asset index](../asset-index.json) records the source pixel rectangles and tile choices for rebuilding.

The fish atlas contains thirty poses. The builder aligns each fish's nose and body center across three poses, preserves alpha, and writes ten three-column movement sheets. It also prepares four water and four coral tile variations. See the [mod guide](../../README.md) for building and loading the result.
