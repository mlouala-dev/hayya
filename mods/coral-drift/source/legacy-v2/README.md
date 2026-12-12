# Coral Drift format 2

The [legacy manifest](mod.json) is an input to the optional format-2 rebuild. Its fish use a separate body and tail image. The builder reads the original artwork listed in the [asset index](../asset-index.json).

With Playwright and Chromium installed, run `node scripts/build-reef-mod.mjs --legacy-assets` in a disposable checkout. Legacy mode replaces the working manifest and prepared assets before it packages the result. The ordinary build command restores the current format-3 version.
