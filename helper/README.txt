Sidebar Apps width helper
=========================

Edge always opens an extension's sidebar at its standard width. This small
program lets the "Sidebar Apps" extension (folder edge-sidebar next to this
one) open the sidebar at the width you last dragged it to.

How it works
  Edge starts SidebarWidth.exe together with the extension and ends it when
  Edge closes. When the sidebar opens, the program presses the arrow keys on
  the sidebar's resize handle until the width matches, then gives the keyboard
  focus back. It reads no web pages, stores nothing and uses no network.
  The width itself is stored by the extension.

What you notice
  The sidebar slides in at the standard width and jumps to your width right
  after (about half a second after the click). Edge can't do better: it always
  slides in at the standard width and ignores width changes during the slide.
  The first time in each Edge window, and the first time after you drag the
  sidebar, it widens step by step instead, in about 1 to 2 seconds. Clicking
  or typing in Edge during that moment stops it where it is.

  If Edge is started with --animation-duration-scale=0, nothing slides: the
  sidebar appears in its place and jumps to your width about 0.1 seconds later.
  The program notices this and tells the extension, so the icons stay in place
  too. The option only counts for the first Edge that starts,
  so "Startup boost" (edge://settings/system) has to be off.

  The jump works because the program leaves a keyboard resize of the sidebar
  unfinished (an arrow key pressed, never released). Edge keeps that while the
  sidebar is closed, and one more key press makes it continue at your width.

Edge's new sidebar
  At the end of 2026, Edge began to replace its sidebar panel with the one from
  Chromium. That one keeps the width by itself. The program then only has to set
  it once. It can only do that in steps of 50 pixels there, so the width may be
  up to 25 pixels off; drag the sidebar once, and Edge keeps exactly that width.

Files
  SidebarWidth.exe   the program
  SidebarWidth.cs    its source code
  host.json          tells Edge which extension may start it
  setup.ps1          registers it with Edge for this Windows user

Set up or remove (in PowerShell, in this folder)
  powershell -ExecutionPolicy Bypass -File setup.ps1
  powershell -ExecutionPolicy Bypass -File setup.ps1 -Remove

  After removing, this folder can be deleted. The extension keeps working,
  just without restoring the width.

Rebuild from source (optional)
  C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe -nologo -optimize+ -platform:x64 -r:Accessibility.dll -out:SidebarWidth.exe SidebarWidth.cs
