using System;
using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Text;

internal static class RecordingZoomHotkey
{
    private const int KeyboardHook = 13;
    private const int CapsLock = 0x14;
    private const int LeftAlt = 0xA4;
    private const int RightAlt = 0xA5;
    private const byte MenuMaskKey = 0xE8;
    private const int KeyInjected = 0x10;
    private const int KeyDown = 0x0100;
    private const int KeyUp = 0x0101;
    private const int SystemKeyDown = 0x0104;
    private const int SystemKeyUp = 0x0105;
    private const uint Quit = 0x0012;
    private const uint TimerMessage = 0x0113;
    private const uint ReportZoom = 0x8001;
    private const uint PointerHoldDelayMs = 140;

    private static readonly KeyboardCallback Callback = OnKey;
    private static readonly ConcurrentQueue<string> Markers = new ConcurrentQueue<string>();
    private static uint messageThread;
    private static bool capsDown, capsIntercepted, leftAltDown;
    private static UIntPtr pointerTimer;
    private static long pointerHold;
    private static long caretHold;
    private static long lastTypingAt;
    private static int typed;
    private static volatile bool running = true;

    private static int Main()
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        messageThread = GetCurrentThreadId();
        Message message;
        PeekMessage(out message, IntPtr.Zero, 0, 0, 0);
        capsDown = GetAsyncKeyState(CapsLock) < 0;
        leftAltDown = GetAsyncKeyState(LeftAlt) < 0;
        IntPtr hook = SetWindowsHookEx(KeyboardHook, Callback, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) return 1;

        try
        {
            // The pipe closes on Stop, app exit, or a crash in the parent process.
            Thread monitor = new Thread(delegate()
            {
                Console.In.ReadLine();
                PostThreadMessage(messageThread, Quit, IntPtr.Zero, IntPtr.Zero);
            });
            monitor.IsBackground = true;
            monitor.Start();
            // Accessibility providers run in other applications. Query them off the keyboard hook thread.
            Thread caret = new Thread(TrackCaret);
            caret.IsBackground = true;
            caret.Start();

            Console.WriteLine("ready");
            while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0)
            {
                string marker;
                if (message.Id == ReportZoom && Markers.TryDequeue(out marker))
                    Console.WriteLine(marker);
                else if (message.Id == TimerMessage && pointerTimer != UIntPtr.Zero &&
                    message.WParam == pointerTimer)
                    StartPointerZoom();
            }
            return 0;
        }
        finally
        {
            running = false;
            CancelPointerTimer();
            UnhookWindowsHookEx(hook);
        }
    }

    private static IntPtr OnKey(int code, IntPtr action, IntPtr data)
    {
        if (code < 0) return CallNextHookEx(IntPtr.Zero, code, action, data);
        int message = action.ToInt32();
        int key = Marshal.ReadInt32(data);
        bool down = message == KeyDown || message == SystemKeyDown;
        bool up = message == KeyUp || message == SystemKeyUp;

        if (key == LeftAlt)
        {
            if (down && !leftAltDown)
            {
                leftAltDown = true;
                if (Interlocked.Read(ref caretHold) == 0 && !HasOtherKeyboardModifier())
                    pointerTimer = SetTimer(IntPtr.Zero, UIntPtr.Zero, PointerHoldDelayMs, IntPtr.Zero);
            }
            if (up)
            {
                leftAltDown = false;
                EndPointerZoom();
            }
            return CallNextHookEx(IntPtr.Zero, code, action, data);
        }

        // Keep Alt combinations working and leave the stationary menu key out of zoom tracking.
        if (key == MenuMaskKey && (Marshal.ReadInt32(data, 8) & KeyInjected) != 0)
            return CallNextHookEx(IntPtr.Zero, code, action, data);
        if (down) EndPointerZoom();

        if (key == CapsLock)
        {
            if (down)
            {
                if (!capsDown)
                {
                    capsIntercepted = true;
                    Point cursor;
                    if (GetPhysicalCursorPos(out cursor))
                    {
                        long started = Now();
                        Volatile.Write(ref typed, 0);
                        Publish("start {0} {1} {2}", started, cursor.X, cursor.Y);
                        Interlocked.Exchange(ref caretHold, started);
                    }
                }
                capsDown = true;
                if (capsIntercepted) return new IntPtr(1);
            }
            if (up)
            {
                capsDown = false;
                if (capsIntercepted)
                {
                    capsIntercepted = false;
                    long started = Interlocked.Exchange(ref caretHold, 0);
                    if (started != 0) Publish("end {0} {1}", started, Now());
                    return new IntPtr(1);
                }
            }
        }
        else if (down && Interlocked.Read(ref caretHold) != 0 &&
            key != 0x10 && key != 0x11 && key != 0x12 && (key < 0xA0 || key > 0xA5))
        {
            Volatile.Write(ref typed, 1);
        }
        else if (down && !leftAltDown && (Marshal.ReadInt32(data, 8) & KeyInjected) == 0 &&
            IsTextEntryKey(key) && GetAsyncKeyState(0x11) >= 0 && GetAsyncKeyState(RightAlt) >= 0 &&
            GetAsyncKeyState(0x5B) >= 0 && GetAsyncKeyState(0x5C) >= 0)
        {
            Interlocked.Exchange(ref lastTypingAt, Now());
        }
        return CallNextHookEx(IntPtr.Zero, code, action, data);
    }

    private static bool IsTextEntryKey(int key)
    {
        return key == 0x08 || key == 0x0D || key == 0x20 ||
            (key >= 0x30 && key <= 0x39) || (key >= 0x41 && key <= 0x5A) ||
            (key >= 0x60 && key <= 0x6F) || (key >= 0xBA && key <= 0xE2);
    }

    private static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

    private static bool HasOtherKeyboardModifier()
    {
        return GetAsyncKeyState(0x10) < 0 || GetAsyncKeyState(0x11) < 0 ||
            GetAsyncKeyState(RightAlt) < 0 || GetAsyncKeyState(0x5B) < 0 || GetAsyncKeyState(0x5C) < 0;
    }

    private static void StartPointerZoom()
    {
        CancelPointerTimer();
        Point cursor;
        if (!leftAltDown || !GetPhysicalCursorPos(out cursor)) return;
        pointerHold = Now();
        Publish("start {0} {1} {2} pointer", pointerHold, cursor.X, cursor.Y);

        // A bare Alt release normally focuses the application's menu. An unused
        // virtual key marks this hold as used, while real Alt shortcuts still pass through.
        keybd_event(MenuMaskKey, 0, 0, UIntPtr.Zero);
        keybd_event(MenuMaskKey, 0, 2, UIntPtr.Zero);
    }

    private static void EndPointerZoom()
    {
        CancelPointerTimer();
        if (pointerHold == 0) return;
        Publish("end {0} {1}", pointerHold, Now());
        pointerHold = 0;
    }

    private static void CancelPointerTimer()
    {
        if (pointerTimer == UIntPtr.Zero) return;
        KillTimer(IntPtr.Zero, pointerTimer);
        pointerTimer = UIntPtr.Zero;
    }

    private static void Publish(string format, params object[] values)
    {
        Markers.Enqueue(string.Format(CultureInfo.InvariantCulture, format, values));
        PostThreadMessage(messageThread, ReportZoom, IntPtr.Zero, IntPtr.Zero);
    }

    private static void TrackCaret()
    {
        long lastHold = 0;
        long sampledTypingAt = 0;
        Point last = new Point();
        while (running)
        {
            long started = Interlocked.Read(ref caretHold);
            Point position;
            if (started != 0 && Volatile.Read(ref typed) == 1 &&
                (TryNativeCaret(out position) || TryAccessibleCaret(out position)) &&
                Interlocked.Read(ref caretHold) == started &&
                (lastHold != started || position.X != last.X || position.Y != last.Y))
            {
                Publish("focus {0} {1} {2} {3}", started, Now(), position.X, position.Y);
                lastHold = started;
                last = position;
            }
            long typingAt = Interlocked.Read(ref lastTypingAt);
            if (started == 0 && typingAt > sampledTypingAt)
            {
                sampledTypingAt = typingAt;
                if (Now() - typingAt <= 250 && TryTypingCaret(out position) &&
                    Interlocked.Read(ref caretHold) == 0)
                    Publish("typing {0} {1} {2}", typingAt, position.X, position.Y);
            }
            Thread.Sleep(70);
        }
    }

    private static bool TryTypingCaret(out Point position)
    {
        position = new Point();
        try
        {
            AutomationElement focused = AutomationElement.FocusedElement;
            return focused != null && !focused.Current.IsPassword &&
                (TryNativeCaret(out position) || TryAccessibleCaret(out position));
        }
        catch (ElementNotAvailableException) { return false; }
        catch (COMException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    private static bool TryNativeCaret(out Point position)
    {
        position = new Point();
        GuiThreadInfo info = new GuiThreadInfo();
        info.Size = Marshal.SizeOf(typeof(GuiThreadInfo));
        if (!GetGUIThreadInfo(0, ref info) || info.Caret == IntPtr.Zero ||
            info.CaretRect.Bottom <= info.CaretRect.Top) return false;
        position.X = info.CaretRect.Left;
        position.Y = (info.CaretRect.Top + info.CaretRect.Bottom) / 2;
        return ClientToScreen(info.Caret, ref position);
    }

    private static bool TryAccessibleCaret(out Point position)
    {
        position = new Point();
        try
        {
            AutomationElement focused = AutomationElement.FocusedElement;
            object value;
            if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out value)) return false;
            TextPatternRange[] selection = ((TextPattern)value).GetSelection();
            if (selection.Length != 1) return false;
            TextPatternRange caret = selection[0];
            caret.MoveEndpointByRange(TextPatternRangeEndpoint.Start, caret, TextPatternRangeEndpoint.End);
            if (TryCaretBounds(caret, false, out position)) return true;

            // Some providers give no rectangle to zero-length ranges. Use the adjacent glyph edge.
            TextPatternRange next = caret.Clone();
            if (next.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1) > 0 &&
                TryCaretBounds(next, false, out position)) return true;
            return caret.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1) < 0 &&
                TryCaretBounds(caret, true, out position);
        }
        catch (ElementNotAvailableException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (COMException) { return false; }
    }

    private static bool TryCaretBounds(TextPatternRange range, bool rightEdge, out Point position)
    {
        position = new Point();
        foreach (Rect bounds in range.GetBoundingRectangles())
        {
            if (bounds.IsEmpty || bounds.Height <= 0 || bounds.Height > 500) continue;
            position.X = (int)Math.Round(rightEdge ? bounds.Right : bounds.Left);
            position.Y = (int)Math.Round(bounds.Top + bounds.Height / 2);
            return true;
        }
        return false;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size;
        public uint Flags;
        public IntPtr Active, Focus, Capture, Menu, MoveSize, Caret;
        public NativeRect CaretRect;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Message
    {
        public IntPtr Window;
        public uint Id;
        public UIntPtr WParam;
        public IntPtr LParam;
        public uint Time;
        public Point Cursor;
        public uint Private;
    }

    private delegate IntPtr KeyboardCallback(int code, IntPtr action, IntPtr data);

    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandle(string moduleName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SetWindowsHookEx(int kind, KeyboardCallback callback, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr action, IntPtr data);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern UIntPtr SetTimer(IntPtr window, UIntPtr id, uint ms, IntPtr callback);
    [DllImport("user32.dll")] private static extern bool KillTimer(IntPtr window, UIntPtr id);
    [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] private static extern bool GetPhysicalCursorPos(out Point position);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point position);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetMessage(out Message message, IntPtr window, uint first, uint last);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PeekMessage(out Message message, IntPtr window, uint first, uint last, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostThreadMessage(uint thread, uint message, IntPtr wParam, IntPtr lParam);
}
