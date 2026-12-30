# Temporary: what Windows does with a covering window, before the feature is built on it.
$ErrorActionPreference = 'Continue'
New-Item smoke-out -ItemType Directory -Force | Out-Null
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @'
using System; using System.Text; using System.Drawing; using System.Threading; using System.Runtime.InteropServices; using System.Windows.Forms;
public class Cover : Form {
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x8 | 0x80000 | 0x20 | 0x80 | 0x08000000; return p; } }
  protected override bool ShowWithoutActivation { get { return true; } }
  public Cover() { FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; Bounds = SystemInformation.VirtualScreen; BackColor = Color.Black; Opacity = 1; TopMost = true; ShowInTaskbar = false; }
}
public static class P {
  [DllImport("user32")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
  [DllImport("user32")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint k, byte a, uint f);
  [DllImport("user32")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
  [DllImport("user32")] public static extern bool GetWindowBand(IntPtr h, out uint b);
  [DllImport("dwmapi")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [DllImport("Magnification")] public static extern bool MagInitialize();
  [DllImport("Magnification")] public static extern bool MagSetFullscreenColorEffect(float[] m);
  [DllImport("Magnification")] public static extern bool MagGetFullscreenColorEffect(float[] m);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l, t, r, b; }
  [DllImport("gdi32")] static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int a, int b, uint op);
  [DllImport("user32")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32")] static extern int ReleaseDC(IntPtr h, IntPtr d);
  static void Pump(int ms) { var end = Environment.TickCount + ms; while (Environment.TickCount < end) { Application.DoEvents(); Thread.Sleep(10); } }
  static double Shot(string name) {
    var v = SystemInformation.VirtualScreen; var bmp = new Bitmap(v.Width, v.Height);
    using (var g = Graphics.FromImage(bmp)) { var to = g.GetHdc(); var from = GetDC(IntPtr.Zero); BitBlt(to, 0, 0, v.Width, v.Height, from, v.X, v.Y, 0x40CC0020); ReleaseDC(IntPtr.Zero, from); g.ReleaseHdc(to); }
    bmp.Save("smoke-out/" + name + ".png"); using (var small = new Bitmap(bmp, 512, 384)) using (var m = new System.IO.MemoryStream()) { small.Save(m, System.Drawing.Imaging.ImageFormat.Jpeg); Console.WriteLine("PICTURE " + name + ".jpg " + Convert.ToBase64String(m.ToArray())); } double sum = 0; int n = 0, lit = 0;
    for (int y = 5; y < v.Height; y += 11) for (int x = 5; x < v.Width; x += 11) { var c = bmp.GetPixel(x, y); sum += c.GetBrightness(); if (c.GetBrightness() > .02) lit++; n++; }
    Console.WriteLine("SHOT " + name + " brightness=" + (sum / n).ToString("0.000") + " lit=" + (100 * lit / n) + "%"); return sum / n;
  }
  static void Above(IntPtr me) {
    int i = 0; for (var h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero && i < 3000; h = GetWindow(h, 2), i++) {
      if (h == me) { Console.WriteLine("  (own window at " + i + ")"); return; }
      if (!IsWindowVisible(h)) continue; int cloak; DwmGetWindowAttribute(h, 14, out cloak, 4); RECT r; GetWindowRect(h, out r); uint band = 0; try { GetWindowBand(h, out band); } catch {}
      var s = new StringBuilder(200); GetClassName(h, s, 200); Console.WriteLine("  above: " + s + " cloak=" + cloak + " band=" + band + " " + r.l + "," + r.t + "," + r.r + "," + r.b);
    }
    Console.WriteLine("  own window never reached, " + i);
  }
  static void Win() { keybd_event(0x5B, 0, 0, IntPtr.Zero); keybd_event(0x5B, 0, 2, IntPtr.Zero); }
  static void Chord(byte k) { keybd_event(0x5B, 0, 0, IntPtr.Zero); keybd_event(k, 0, 0, IntPtr.Zero); keybd_event(k, 0, 2, IntPtr.Zero); keybd_event(0x5B, 0, 2, IntPtr.Zero); }
  [STAThread] public static void Run() {
    Console.WriteLine(Environment.OSVersion.Version + " " + SystemInformation.VirtualScreen);
    Shot("1-plain");
    var f = new Cover(); f.Show(); Console.WriteLine("alpha " + SetLayeredWindowAttributes(f.Handle, 0, 255, 2)); uint a; Pump(500); Shot("2-cover-visible");
    Win(); Pump(2500); Shot("3-start-over-cover"); Above(f.Handle); Win(); Pump(1500);
    Chord(0x4E); Pump(2500); Shot("4-notifications-over-cover"); Above(f.Handle); Chord(0x4E); Pump(1500);
    Chord(0x09); Pump(2500); Shot("5-taskview-over-cover"); Above(f.Handle); Chord(0x09); Pump(1500);
    Console.WriteLine("affinity set " + SetWindowDisplayAffinity(f.Handle, 0x11)); GetWindowDisplayAffinity(f.Handle, out a); Console.WriteLine("affinity " + a); Pump(500); Shot("6-cover-excluded");
    Console.WriteLine("mag init " + MagInitialize());
    var black = new float[25]; black[24] = 1; Console.WriteLine("mag set " + MagSetFullscreenColorEffect(black)); Pump(800);
    var now = new float[25]; Console.WriteLine("mag get " + MagGetFullscreenColorEffect(now) + " " + string.Join(",", now)); Shot("7-colour-effect-black");
    f.Close();
  }
}
'@
Start-Process notepad; Start-Sleep 3
[P]::Run()
