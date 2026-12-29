# Sidebar Apps for Microsoft Edge

Edge removed its sidebar with app icons. This extension brings it back: a strip of
icons on the right edge of every page. One click opens a site docked next to the page,
a second click on the same icon closes it, and another icon switches to that site.

- The icons stay visible on every web page, but not in pop-up or app windows.
- Right-click an icon to move or remove it, or to switch between mobile and desktop view.
  Drag icons to reorder them. **+** adds a site.
- **Alt+Shift+S** opens or closes the sidebar.

| Folder | What it is |
| --- | --- |
| `extension/` | The Edge extension (Manifest V3, no build step) |
| `helper/` | Optional Windows program that reopens the sidebar at the width you last dragged it to |

## Install the extension

1. Open `edge://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder.

After changing files, click **Reload** on the extension.

## Install the width helper (optional)

Edge 159 always opens the sidebar at its standard width, and an extension can't change that.
The helper moves Edge's own resize handle instead. More in `helper/README.txt`.

1. Build it in the `helper` folder, with the compiler that comes with Windows:

   ```powershell
   & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" -nologo -optimize+ -platform:x64 -r:Accessibility.dll -out:SidebarWidth.exe SidebarWidth.cs
   ```

2. Copy the extension's ID from `edge://extensions` into `allowed_origins` in `host.json`.
   The ID depends on where the `extension` folder is, so it differs on every PC.
3. Run `setup.ps1`, then reload the extension. `setup.ps1 -Remove` undoes it.

## Open the sidebar without the slide-in (optional)

Edge slides the sidebar in, and an extension can't turn that off. An option for Edge can:

1. Turn off **Startup boost** in `edge://settings/system`. Otherwise Edge is already running
   in the background and ignores the option.
2. Add `--animation-duration-scale=0` to the *Target* of the shortcut you start Edge with.
3. Close all Edge windows and start Edge with that shortcut.

This turns off Edge's other interface animations too. With the width helper installed, the
extension notices that nothing slides and keeps its icons in place.

## Known limits

- Edge's own pages, such as the new tab page and settings, don't show the icons.
- The sidebar slides in at the standard width and jumps to your width right after.
- At the end of 2026, Edge began to switch to a new sidebar panel that keeps its width by
  itself. Both work. On the change, the helper sets your width once, to within 25 pixels.
- Tested with Edge 159 on Windows 11. A later Edge version may change the resize handle.
