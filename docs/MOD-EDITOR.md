# Hayya Mod Editor

The mod editor is a separate desktop authoring workspace. It opens the mod folders in this checkout, provides readable controls for their manifests and artwork, and previews the draft with Hayya's renderer in a glass panel. It does not need the main web app to be running.

## Start the editor

From the Hayya folder, run the launcher or use `npm run editor`.

~~~powershell
pwsh -NoProfile -File .\hayya.ps1 -Action ModEditor
~~~

The command starts the local editor on port 5174 and opens its address in your browser. This separate port keeps the editor outside the main app's offline-cache origin. The default library is this checkout's mods folder. The same action is available as **Edit graphical mods (standalone editor)** in the launcher menu.

You can choose an existing library folder and set a different port when starting.

~~~powershell
pwsh -NoProfile -File .\hayya.ps1 -Action ModEditor -ModsFolder "./mods" -Port 5175
~~~

Use **Mods folder** in the editor to switch libraries without restarting. Each mod is a subfolder containing its own mod.json and resources. Use **Refresh folder** after making changes in a file manager.

For a browser you open yourself:

~~~powershell
pwsh -NoProfile -File .\hayya.ps1 -Action ModEditor -NoBrowser
~~~

Open the address printed in the terminal. The server listens on this computer's loopback interface; the launcher's LAN switch does not expose the file editor. Dev keeps its existing default port 5173; the editor uses 5174 unless you explicitly pass -Port. Choose an independent port when overriding it. Press **Ctrl+C** in its terminal when finished.

## Open a world and edit it

Select a mod in the left library, choose **Open .hymod**, or start with **New mod**. Opening an archive creates an unsaved draft; it does not extract files over an existing mod. A new mod starts with simple placeholder artwork that you can replace.

The sections separate the main authoring tasks:

- **Details** changes the display name, stable identifier, author and release version.
- **Creatures** manages level designs, body images, faction masks, separate tails and optional movement/state rows. A design can be copied to another level or removed; missing levels reuse the closest remaining design.
- **Landscape** assigns playground, obstacle and shore resources. Tile sheets expose columns, rows and individual probability weights.
- **Life effects** assigns birth and death sheets and their frame layouts.
- **Defaults** edits the app settings supplied by this mod. Search or filter the settings rather than searching through JSON. Removing an override lets Hayya keep its current setting.
- **Resources** adds, replaces, renames and removes artwork. Inspect an image at its original resolution, check its dimensions or download the original; small README and text resources can also be edited directly. Usage labels show which fields refer to each file. Renaming updates those assignments; deleting a used file clears them and may require a replacement.
- **Manifest** provides the complete JSON for advanced or future fields. Click **Apply JSON** before previewing or saving raw edits. Unknown author fields are retained.

The current editor works with format 3 and migrates supported older manifests into editable form. See the [format guide](HYMOD-FORMAT.md) for exact field rules.

## Preview and validate

The live glass preview uses the current working draft and the same rendering code as Hayya. It is independent of the app's active mod, saved settings and simulation. Use its creature/state and scene controls to inspect movement, faction recoloring, terrain and effects.

Optional fields can be added or removed. A body without sheet fields stays a fixed sprite. In the editor, rows start at 1; the manifest stores them from 0, so editor row 2 is manifest index 1. State row and frame-count fields belong together; the editor explains invalid combinations before export.

The validation banner reports missing artwork, invalid fields and image budgets. A draft may be saved while incomplete, but export requires a valid manifest and resources that pass the preview and archive checks. The server independently checks the exported archive's image headers and prepared-image allocation; the live preview also decodes the actual artwork.

Current limits include a 32 MiB archive, 128 entries, 16 MiB per resource, 64 KiB for the manifest, image sides no larger than 4096 pixels, at most 8 megapixels per source image, and a 24 MiB prepared-graphics budget. The preview's memory display is the prepared image budget, not the size of the downloaded archive.

## Save folders and export files

**Save folder** writes mod.json and the added, replaced or deleted resources into the selected mod folder. Changes stay in browser memory until saved. Valid JSON can be kept as an incomplete draft; repair any highlighted validation errors before exporting.

**Save a copy** creates a separate folder. It includes the artwork currently used by the mod, staged additions and known author notes. Unused source-authoring images and historical build records remain in the original folder rather than duplicating a large source kit. A folder that already exists is not overwritten by this action.

**Export .hymod** downloads a standalone file without requiring a folder save. It packages the referenced artwork and small known README, license, notice, credits and copying documents. Unassigned artwork stays in the editable project and is not packed into the mod. Each included author-note document is limited to 64 KiB.

Use the exported file through **Settings → Designs → Load .hymod…** in a current Hayya build. The editor, mod folders and exported mods are not included in APK, AAB or SCR packages.

Keyboard shortcuts include **Ctrl+S** to save, **Ctrl+Shift+S** to save a copy, **Ctrl+Z** to undo and **Ctrl+Y** to redo. Leaving a changed draft asks whether to keep or discard it.

## Recover changes

Before replacing or removing existing files, the editor moves only the changed files into a timestamped backup under the library's **.hayya-editor-backups** folder. Their paths match the original mod folder, so a previous manifest or resource can be restored with a file manager.

**Move mod to trash** moves the complete mod folder into **.hayya-editor-trash** within the selected library. To restore it, move that folder back under its original name and refresh the library.

If another program changes the mod after you opened it, saving stops instead of overwriting those changes. Reload the folder or use **Save a copy** to keep your current draft separately. Switching the library also invalidates pending writes from the previous library.

Resource operations stay within the selected mod folder. Linked files, linked folders, path traversal and ambiguous filename collisions are rejected. These checks protect the source artwork while still allowing ordinary editable project folders.
