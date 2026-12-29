// Gives Edge's sidebar the width it had last time.
//
// Edge always opens an extension's sidebar at its standard width and offers no
// way to change that from an extension. The "Sidebar Apps" extension therefore
// has Edge start this program, which then waits until the sidebar opens. It
// looks for the sidebar's resize handle in the Edge that started it, presses the
// arrow keys on it and gives the keyboard focus back. Usually one press makes the
// sidebar jump to its width (see Press). It stops as soon as the user clicks or
// types in Edge. It quits together with Edge, reads no web pages, stores nothing
// and uses no network.
//
// Since the end of 2026, Edge is moving to a new sidebar, the one from Chromium. It
// keeps its width by itself, so there this program sets the width only once.
//
// Messages from the extension, answered in order with
// { "ok": true or false, "note": "...", "slid": true or false, "seen": time, "keeps": true or false }:
//   { "width": current width, "height": current height, "target": wanted width }, all in screen pixels;
//       with "still": 1 if Edge doesn't slide the sidebar in. "slid" in the answer says whether it did,
//       and "seen" when this program first saw the sidebar (0 = never), in milliseconds since 1970.
//       With "look": 1 it changes nothing and only finds that out.
//       "keeps" says that this is the new sidebar, which keeps the width it has now.
//   { "stop": true } before the extension closes the sidebar

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Accessibility;

static class SidebarWidth
{
    const int RoleSeparator = 21, RoleSlider = 51, TakeFocus = 1, Focused = 4;
    const uint KeyDown = 0x100, KeyUp = 0x101, FocusEvent = 0x8005;

    /// <summary>Set when the extension is about to close the sidebar.</summary>
    static volatile bool stopAsked;

    /// <summary>Whether the sidebar slid in this time, and whether the extension expects it not to.</summary>
    static bool slid, expectStill;

    /// <summary>Whether this is the new sidebar, and it now has the width it should keep.</summary>
    static bool keeps;

    /// <summary>When the sidebar was first seen this time, in milliseconds since 1970.</summary>
    static long seen;

    static bool IsStop(string message)
    {
        return message.Contains("\"stop\"");
    }

    sealed class Panel
    {
        public IntPtr Window, Area;
        public Rect Place;
        public int GapStart; // where the page next to it ends
    }

    static void Main()
    {
        SetProcessDpiAwarenessContext((IntPtr)(-4)); // real screen pixels on every monitor
        uint edge = EdgeThatStartedThis();
        if (edge == 0) return;
        using (Stream input = Console.OpenStandardInput(), output = Console.OpenStandardOutput())
        {
            // A second thread reads, so that a request to stop arrives while a width is being set.
            var inbox = new Queue<string>();
            new Thread(() =>
            {
                for (string message; (message = Read(input)) != null;) // null once Edge is gone
                {
                    if (IsStop(message)) stopAsked = true;
                    lock (inbox) { inbox.Enqueue(message); Monitor.Pulse(inbox); }
                }
                lock (inbox) { inbox.Enqueue(null); Monitor.Pulse(inbox); }
            }) { IsBackground = true }.Start();

            while (true)
            {
                string message;
                lock (inbox) { while (inbox.Count == 0) Monitor.Wait(inbox); message = inbox.Dequeue(); }
                if (message == null) return;
                if (IsStop(message)) { stopAsked = false; Answer(output, true, "stopped"); continue; }
                string problem;
                slid = false;
                seen = 0;
                keeps = false;
                expectStill = Number(message, "still") == 1;
                try { problem = Resize(edge, Number(message, "width"), Number(message, "height"), Number(message, "target"), Number(message, "look") == 1); }
                catch (Exception error) { problem = error.GetType().Name; } // such as a window closing meanwhile
                Answer(output, problem == null, problem ?? "done");
            }
        }
    }

    /// <summary>
    /// Returns null if it worked, otherwise what was missing. With onlyLook, it just
    /// waits until the sidebar is in place, to see whether it slides.
    /// </summary>
    static string Resize(uint edge, int width, int height, int target, bool onlyLook)
    {
        if (width < 100 || height < 100 || target < 100 || target > 10000) return "unusable numbers";

        // The sidebar may still be sliding in, so try for a moment.
        Panel panel = null;
        IAccessible root = null, handle = null;
        for (var clock = Stopwatch.StartNew(); handle == null && !(onlyLook && panel != null); Thread.Sleep(15))
        {
            if (stopAsked) return "stopped";
            if (clock.ElapsedMilliseconds > 1500) return panel == null ? "sidebar not found" : "resize handle not found";
            panel = FindPanel(edge, width, height);
            if (panel != null && !onlyLook) handle = KnownHandle(panel, out root) ?? FindHandle(panel, out root);
        }

        object focused = null;
        string problem = Press(panel, root, handle, target, ref focused);
        var before = focused as IAccessible;
        if (before != null && HasFocus(handle)) before.accSelect(TakeFocus, 0);
        return problem;
    }

    /// <summary>
    /// Edge keeps a window's resize handle while the sidebar is closed. Looking for it
    /// again takes up to 0.3 s while Edge is busy sliding the sidebar in.
    /// </summary>
    static readonly Dictionary<IntPtr, IAccessible[]> handles = new Dictionary<IntPtr, IAccessible[]>();

    static IAccessible KnownHandle(Panel panel, out IAccessible root)
    {
        root = null;
        IAccessible[] known;
        if (!handles.TryGetValue(panel.Window, out known)) return null;
        try
        {
            if (IsHandle(known[1])) { root = known[0]; return known[1]; }
        }
        catch (Exception) { } // gone with its window
        handles.Remove(panel.Window);
        return null;
    }

    /// <summary>The resize handle is a separator in the old sidebar and a slider in the new one.</summary>
    static bool IsHandle(IAccessible part)
    {
        int role = Convert.ToInt32(part.get_accRole(0));
        return role == RoleSeparator || role == RoleSlider;
    }

    static object FocusOf(IAccessible root)
    {
        try { return root.accFocus; } catch (COMException) { return null; }
    }

    static bool HasFocus(IAccessible part)
    {
        return (Convert.ToInt32(part.get_accState(0)) & Focused) != 0;
    }

    /// <summary>The front-most window that shows web content of exactly the sidebar's size.</summary>
    static Panel FindPanel(uint edge, int width, int height)
    {
        Panel found = null;
        EnumWindows((window, _) =>
        {
            uint process;
            GetWindowThreadProcessId(window, out process);
            if (process != edge || !IsWindowVisible(window) || ClassOf(window) != "Chrome_WidgetWin_1") return true;
            var areas = new List<KeyValuePair<IntPtr, Rect>>();
            EnumChildWindows(window, (child, __) =>
            {
                Rect place;
                if (IsWindowVisible(child) && ClassOf(child) == "Chrome_RenderWidgetHostHWND" && GetWindowRect(child, out place))
                    areas.Add(new KeyValuePair<IntPtr, Rect>(child, place));
                return true;
            }, IntPtr.Zero);
            foreach (var area in areas)
            {
                Rect place = area.Value;
                if (Math.Abs(place.Right - place.Left - width) > 2 || Math.Abs(place.Bottom - place.Top - height) > 2) continue;
                bool sliding = place.Right > RightEdge(window);
                int gapStart = int.MinValue;
                foreach (var other in areas)
                    if (other.Key != area.Key && other.Value.Right <= place.Left) gapStart = Math.Max(gapStart, other.Value.Right);
                if (gapStart != int.MinValue || sliding)
                {
                    if (seen == 0) seen = (DateTime.UtcNow.Ticks - 621355968000000000) / 10000;
                    if (sliding) slid = true;
                }
                // Nothing to its left: this is not the sidebar, or it is the new one, still sliding over the page.
                if (gapStart == int.MinValue) continue;
                found = new Panel { Window = window, Area = area.Key, Place = place, GapStart = gapStart };
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    /// <summary>
    /// Looks only in the gap between page and sidebar. Asking about web content
    /// would make Edge prepare every page for screen readers, which slows it down.
    /// </summary>
    static IAccessible FindHandle(Panel panel, out IAccessible root)
    {
        var id = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71"); // IAccessible
        AccessibleObjectFromWindow(panel.Window, 0xFFFFFFFC, ref id, out root);
        if (root == null) return null;
        int middle = (panel.Place.Top + panel.Place.Bottom) / 2;
        for (int x = panel.Place.Left - 1; x >= Math.Max(panel.GapStart, panel.Place.Left - 30); x--)
        {
            IAccessible part = root;
            for (int depth = 0; depth < 30; depth++)
            {
                object hit = null;
                try { hit = part.accHitTest(x, middle); } catch (COMException) { }
                var next = hit as IAccessible;
                if (next == null || next == part) break;
                part = next;
            }
            if (part != root && IsHandle(part))
            {
                handles[panel.Window] = new[] { root, part };
                return part;
            }
        }
        return null;
    }

    /// <summary>
    /// Brings the sidebar to the wanted width once it has slid in.
    ///
    /// Edge keeps an unfinished keyboard resize (an arrow key pressed and never
    /// released) even while the sidebar is closed, and the next press continues it.
    /// So once the sidebar has the wanted width, this leaves such a resize open at
    /// that width ("armed"), and next time one press makes the sidebar jump straight
    /// there. Only when that doesn't give the wanted width, the first time in a window
    /// or after the user dragged, does it step there one pixel per press.
    ///
    /// In Edge's new sidebar, every press is a finished resize by 50 pixels, so there it
    /// presses once, waits for that step, and ends up at most 25 pixels off. Edge keeps
    /// that width. (It ignores mouse messages from other programs, so dragging won't do.)
    ///
    /// Only a few presses are on their way at a time, and it stops at once when the
    /// user clicks or types in Edge: Windows hands Edge the presses already sent
    /// before that click, so they still reach the handle and not a web page.
    /// </summary>
    static string Press(Panel panel, IAccessible root, IAccessible handle, int target, ref object focused)
    {
        const int Left = 0x25, Right = 0x27;
        const int Settling = 0, Jumping = 1, Stepping = 2, Arming = 3;
        bool isNew = handle != null && Convert.ToInt32(handle.get_accRole(0)) == RoleSlider;
        int onTheirWay = isNew ? 1 : 24;
        double step = (isNew ? 50 : 1) * GetDpiForWindow(panel.Window) / 96.0; // how far one press moves the handle
        int phase = Settling, start = 0, total = 0, sign = 0, sent = 0, last = -1, lastLeft = int.MinValue, taken = 0, jumps = 0;
        int down = 0; // the arrow key pressed last and not released yet
        bool paused = false, focusMoved = false, haveFocus = false, jumped = false, armed = false;

        uint process;
        GetWindowThreadProcessId(panel.Window, out process);
        WinEventHandler onFocus = (a, b, c, d, e, f, g) => focusMoved = true;
        IntPtr hook = SetWinEventHook(FocusEvent, FocusEvent, IntPtr.Zero, onFocus, process, 0, 0);
        var heldBefore = KeysDown(); // such as the mouse button that opened the sidebar
        var sinceCheck = new Stopwatch();
        var sinceTake = new Stopwatch();
        var draining = new Stopwatch();
        var moving = Stopwatch.StartNew(); // since the sidebar last moved sideways
        var inPhase = Stopwatch.StartNew();
        int windowRight = RightEdge(panel.Window);
        Action<int> press = key => { PostMessage(panel.Window, KeyDown, (IntPtr)key, KeyData(key)); down = key; };
        Action release = () => { if (down != 0) PostMessage(panel.Window, KeyUp, (IntPtr)down, (IntPtr)((long)KeyData(down) | unchecked((int)0xC0000000))); down = 0; };
        Action arm = () => { release(); press(Left); press(Right); phase = Arming; inPhase.Restart(); };
        timeBeginPeriod(1); // otherwise the shortest pause is about 15 ms
        try
        {
            for (var still = Stopwatch.StartNew(); still.ElapsedMilliseconds < 700; Thread.Sleep(1))
            {
                Message message;
                while (PeekMessage(out message, IntPtr.Zero, 0, 0, 1)) DispatchMessage(ref message); // delivers onFocus

                Rect place;
                if (!IsWindowVisible(panel.Area) || !GetWindowRect(panel.Area, out place)) return "sidebar closed";
                int width = place.Right - place.Left;
                if (width != last) { last = width; still.Restart(); }
                if (place.Left != lastLeft)
                {
                    if (phase == Settling && lastLeft != int.MinValue) slid = true;
                    lastLeft = place.Left;
                    moving.Restart();
                }
                if (UserActed(heldBefore, process)) return "stopped because you clicked or typed";
                if (stopAsked)
                {
                    // Give the presses on their way time to reach the handle before the sidebar closes.
                    if (!draining.IsRunning) draining.Start();
                    if (still.ElapsedMilliseconds >= 60 || draining.ElapsedMilliseconds >= 300) return "stopped";
                    continue;
                }

                if (phase == Settling)
                {
                    // While Edge slides the sidebar in from the right, its animation overrides
                    // any new width. It is done once the sidebar ends at the window's edge.
                    // With Edge's animations turned off, it is there from the start.
                    still.Restart();
                    bool inPlace = place.Right <= windowRight && moving.ElapsedMilliseconds >= (expectStill && !slid ? 0 : 40);
                    if (!inPlace && inPhase.ElapsedMilliseconds < 1500) continue;
                    if (handle == null) return null; // it was only about seeing it slide
                    phase = isNew ? Stepping : Jumping; inPhase.Restart();
                }

                // Edge focuses the sidebar when it opens, and so can a site that has just loaded.
                if (focusMoved || !sinceCheck.IsRunning || (!haveFocus && sinceCheck.ElapsedMilliseconds >= 15))
                {
                    focusMoved = false;
                    sinceCheck.Restart();
                    if (HasFocus(handle)) haveFocus = true;
                    else if (haveFocus || !sinceTake.IsRunning || sinceTake.ElapsedMilliseconds > 300)
                    {
                        if (++taken > 8) return "focus moved elsewhere";
                        if (!haveFocus || focused == null) focused = FocusOf(root);
                        haveFocus = false;
                        handle.accSelect(TakeFocus, 0);
                        sinceTake.Restart();
                        sent = Math.Min(sent, (int)Math.Round((width - start) * sign / step)); // what was on its way went elsewhere; should it arrive after all, the width jumps and it starts again from there
                    }
                }
                if (!haveFocus) continue; // presses sent now would reach whatever has the focus

                if (phase == Jumping)
                {
                    // Left then right: continues an armed resize, or else moves one pixel and back.
                    if (!jumped) { press(Left); press(Right); jumped = true; inPhase.Restart(); still.Restart(); continue; }
                    if (still.ElapsedMilliseconds < 60 && inPhase.ElapsedMilliseconds < 400) continue;
                    if (Math.Abs(width - target) < step) { armed = true; return null; }
                    release(); // ends that resize where it is; from here on one pixel per press
                    phase = Stepping;
                }
                if (phase == Arming)
                {
                    if (still.ElapsedMilliseconds < 60 && inPhase.ElapsedMilliseconds < 400) continue;
                    armed = true;
                    return null;
                }

                if (sign == 0 || paused)
                {
                    // Edge changed the width itself: when it brings back a width of its own,
                    // and briefly while closing. Wait until it is done, then start from there.
                    if (paused && still.ElapsedMilliseconds < 80) continue;
                    if (paused && ++jumps > 6) return "Edge kept changing the width";
                    paused = false;
                    int steps = (int)Math.Round((target - width) / step);
                    if (steps == 0) { if (isNew) { keeps = true; return null; } arm(); continue; }
                    if (sign != 0 && Math.Sign(steps) != sign) release();
                    sign = Math.Sign(steps); total = Math.Abs(steps); start = width; sent = 0;
                }

                int done = (int)Math.Round((width - start) * sign / step);
                if (done > sent + 1 || done < -1) { paused = true; continue; }
                if (done >= total) { if (isNew) { keeps = true; return null; } arm(); still.Restart(); continue; }
                if (sent > done && still.ElapsedMilliseconds > 250) { sent = done; still.Restart(); } // lost on the way
                for (; sent < Math.Min(total, done + onTheirWay); sent++) press(sign > 0 ? Left : Right); // left widens, right narrows
            }
            if (phase == Stepping && !isNew) { arm(); Thread.Sleep(100); armed = true; } // as wide as Edge allows: next time jump there at once
            return "no room for more";
        }
        finally
        {
            timeEndPeriod(1);
            UnhookWinEvent(hook);
            GC.KeepAlive(onFocus);
            if (!armed) release(); // left open, it would make a later drag with the mouse start from the wrong width
        }
    }

    /// <summary>Where the window's content ends on the right, one pixel spare.</summary>
    static int RightEdge(IntPtr window)
    {
        Rect inside;
        var corner = new Point();
        GetClientRect(window, out inside);
        ClientToScreen(window, ref corner);
        return corner.X + inside.Right + 1;
    }

    static IntPtr KeyData(int key)
    {
        return (IntPtr)(key == 0x25 ? 0x14B0001 : 0x14D0001); // scan code of the arrow key, extended key
    }

    /// <summary>Mouse buttons and keys held down right now.</summary>
    static bool[] KeysDown()
    {
        var down = new bool[256];
        for (int key = 1; key < 256; key++) down[key] = (GetAsyncKeyState(key) & 0x8000) != 0;
        return down;
    }

    /// <summary>Whether the user pressed a mouse button or key in Edge that was not already held at the start.</summary>
    static bool UserActed(bool[] heldBefore, uint edge)
    {
        uint process;
        GetWindowThreadProcessId(GetForegroundWindow(), out process);
        bool inEdge = process == edge;
        for (int key = 1; key < 256; key++)
        {
            bool down = (GetAsyncKeyState(key) & 0x8000) != 0;
            if (down && !heldBefore[key] && inEdge) return true;
            if (!down) heldBefore[key] = false; // let go, so pressing it again counts
        }
        return false;
    }

    // ---------- talking to the extension ----------

    static string Read(Stream input)
    {
        byte[] head = Read(input, 4);
        int length = head == null ? 0 : BitConverter.ToInt32(head, 0);
        byte[] text = length < 2 || length > 1000 ? null : Read(input, length);
        return text == null ? null : Encoding.UTF8.GetString(text);
    }

    static byte[] Read(Stream input, int count)
    {
        var bytes = new byte[count];
        for (int got = 0; got < count;)
        {
            int more = input.Read(bytes, got, count - got);
            if (more == 0) return null;
            got += more;
        }
        return bytes;
    }

    static int Number(string message, string name)
    {
        int at = message.IndexOf("\"" + name + "\":", StringComparison.Ordinal);
        if (at < 0) return 0;
        at += name.Length + 3;
        int end = at;
        while (end < message.Length && char.IsDigit(message[end])) end++;
        int value;
        return int.TryParse(message.Substring(at, end - at), out value) ? value : 0;
    }

    static void Answer(Stream output, bool ok, string note)
    {
        byte[] text = Encoding.UTF8.GetBytes("{\"ok\":" + (ok ? "true" : "false") + ",\"note\":\"" + note + "\",\"slid\":" + (slid ? "true" : "false") + ",\"keeps\":" + (keeps ? "true" : "false") + ",\"seen\":" + seen + "}");
        output.Write(BitConverter.GetBytes(text.Length), 0, 4);
        output.Write(text, 0, text.Length);
        output.Flush();
    }

    /// <summary>Edge starts this program directly or through cmd.exe.</summary>
    static uint EdgeThatStartedThis()
    {
        var parents = new Dictionary<uint, ProcessEntry>();
        IntPtr list = CreateToolhelp32Snapshot(2, 0);
        var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
        for (bool more = Process32First(list, ref entry); more; more = Process32Next(list, ref entry)) parents[entry.Id] = entry;
        CloseHandle(list);
        uint id = (uint)Process.GetCurrentProcess().Id;
        for (int i = 0; i < 4 && parents.ContainsKey(id); i++)
        {
            id = parents[id].Parent;
            if (parents.ContainsKey(id) && parents[id].File.Equals("msedge.exe", StringComparison.OrdinalIgnoreCase)) return id;
        }
        return 0;
    }

    static string ClassOf(IntPtr window)
    {
        var name = new StringBuilder(80);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    // ---------- Windows ----------

    struct Rect { public int Left, Top, Right, Bottom; }
    struct Point { public int X, Y; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry
    {
        public uint Size, Usage, Id;
        public IntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
    }

    struct Message { public IntPtr Window; public uint Id; public IntPtr A, B; public uint Time; public int X, Y, More; }

    delegate bool WindowVisitor(IntPtr window, IntPtr data);
    delegate void WinEventHandler(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventHandler handler, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint first, uint last, uint remove);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message message);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowVisitor visit, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, WindowVisitor visit, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect place);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect place);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr key, IntPtr data);
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint milliseconds);
    [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint milliseconds);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint what, uint process);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool Process32First(IntPtr list, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Process32Next(IntPtr list, ref ProcessEntry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr window, uint part, ref Guid type, [MarshalAs(UnmanagedType.Interface)] out IAccessible found);
}
