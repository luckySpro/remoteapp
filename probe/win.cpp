#include <windows.h>
#include <magnification.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <cstdio>
#include <string>
#pragma comment(lib,"user32") 
#pragma comment(lib,"magnification")
#pragma comment(lib,"d3d11")
#pragma comment(lib,"dxgi")
#pragma comment(lib,"gdi32")
IDXGIOutputDuplication* dup;
void look(const char* name) {
  int visible = -1; UINT shape = 0;
  for (int i = 0; i < 12; ++i) {
    mouse_event(MOUSEEVENTF_MOVE, i % 2 ? 9 : -9, 0, 0, 0);
    Sleep(30);
    DXGI_OUTDUPL_FRAME_INFO f{}; IDXGIResource* r = nullptr;
    if (dup && SUCCEEDED(dup->AcquireNextFrame(100, &f, &r))) {
      if (f.LastMouseUpdateTime.QuadPart) visible = f.PointerPosition.Visible;
      if (f.PointerShapeBufferSize) shape = f.PointerShapeBufferSize;
      if (r) r->Release(); dup->ReleaseFrame();
    }
  }
  CURSORINFO c{sizeof(c)}; BOOL ok = GetCursorInfo(&c);
  printf("%-28s dxgiVisible=%d shapeBytes=%u info=%d flags=%lu cursor=%p arrow=%p ibeam=%p pos=%ld,%ld\n", name, visible, shape, ok, c.flags, (void*)c.hCursor,
    (void*)LoadCursor(0, IDC_ARROW), (void*)LoadCursor(0, IDC_IBEAM), c.ptScreenPos.x, c.ptScreenPos.y); fflush(stdout);
}
int main(int n, char** v) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (n > 1) { BOOL a = MagInitialize(), b = MagShowSystemCursor(FALSE); printf("child init=%d hide=%d err=%lu\n", a, b, GetLastError()); fflush(stdout);
    if (v[1][0] == 's') { Sleep(4000); printf("child show=%d\n", MagShowSystemCursor(TRUE)); MagUninitialize(); fflush(stdout); Sleep(3000); return 0; }
    Sleep(60000); return 0; }
  ID3D11Device* d = nullptr; IDXGIFactory1* fac = nullptr; CreateDXGIFactory1(IID_PPV_ARGS(&fac));
  IDXGIAdapter1* a = nullptr;
  for (UINT i = 0; !dup && fac->EnumAdapters1(i, &a) == S_OK; ++i) { IDXGIOutput* o = nullptr;
    for (UINT j = 0; !dup && a->EnumOutputs(j, &o) == S_OK; ++j) { d = nullptr; D3D11CreateDevice(a, D3D_DRIVER_TYPE_UNKNOWN, 0, 0, 0, 0, D3D11_SDK_VERSION, &d, 0, 0);
      IDXGIOutput1* o1 = nullptr; o->QueryInterface(&o1); HRESULT h = d && o1 ? o1->DuplicateOutput(d, &dup) : E_FAIL; printf("dup %u %u %lx\n", i, j, h); } }
  SetCursorPos(300, 300); look("before");
  wchar_t self[MAX_PATH]; GetModuleFileNameW(0, self, MAX_PATH);
  auto start = [&](const wchar_t* m) { std::wstring c = L"\"" + std::wstring(self) + L"\" " + m; STARTUPINFOW s{sizeof(s)}; PROCESS_INFORMATION p{};
    s.dwFlags = STARTF_USESTDHANDLES; s.hStdOutput = s.hStdError = GetStdHandle(STD_OUTPUT_HANDLE); SetHandleInformation(s.hStdOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    CreateProcessW(0, c.data(), 0, 0, TRUE, 0, 0, 0, &s, &p); return p.hProcess; };
  HANDLE p = start(L"show"); Sleep(1500); look("hidden"); look("hidden again"); Sleep(3500); look("shown by child"); WaitForSingleObject(p, 9000);
  p = start(L"hold"); Sleep(1500); look("hidden 2");
  STARTUPINFOW s{sizeof(s)}; PROCESS_INFORMATION q{}; wchar_t np[] = L"notepad.exe"; CreateProcessW(0, np, 0, 0, 0, 0, 0, 0, &s, &q); Sleep(3000);
  HWND w = FindWindowW(L"Notepad", 0); RECT r{}; if (w) { SetForegroundWindow(w); GetWindowRect(w, &r); SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2); }
  Sleep(500); look("hidden over notepad"); mouse_event(MOUSEEVENTF_LEFTDOWN,0,0,0,0); mouse_event(MOUSEEVENTF_LEFTUP,0,0,0,0); Sleep(300); look("hidden after click");
  TerminateProcess(p, 1); Sleep(1000); look("child killed"); if (q.hProcess) TerminateProcess(q.hProcess, 0);
}
