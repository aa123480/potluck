'use strict';

// Is the Claude desktop app running? Used to show the widget when you open Claude.
//
// Windows: walks the process list with the Win32 API (through koffi)
// and checks each claude.exe's full path. That tells the desktop app apart from the
// Claude Code command-line tool, which is also called claude.exe.
// macOS: looks for /Claude.app/Contents/MacOS/Claude in `ps`.

const { execFile } = require('child_process');

let win32 = null;

function loadWin32() {
  if (win32 !== null) return win32;
  try {
    const koffi = require('koffi');
    const k32 = koffi.load('kernel32.dll');
    const PROCESSENTRY32W = koffi.struct('PROCESSENTRY32W', {
      dwSize: 'uint32',
      cntUsage: 'uint32',
      th32ProcessID: 'uint32',
      th32DefaultHeapID: 'uintptr_t',
      th32ModuleID: 'uint32',
      cntThreads: 'uint32',
      th32ParentProcessID: 'uint32',
      pcPriClassBase: 'int32',
      dwFlags: 'uint32',
      szExeFile: koffi.array('char16_t', 260, 'String'),
    });
    win32 = {
      koffi,
      PROCESSENTRY32W,
      snapshot: k32.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32 flags, uint32 pid)'),
      first: k32.func('bool __stdcall Process32FirstW(intptr_t snap, _Inout_ PROCESSENTRY32W *entry)'),
      next: k32.func('bool __stdcall Process32NextW(intptr_t snap, _Inout_ PROCESSENTRY32W *entry)'),
      open: k32.func('intptr_t __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      imageName: k32.func(
        'bool __stdcall QueryFullProcessImageNameW(intptr_t proc, uint32 flags, _Out_ char16_t *buf, _Inout_ uint32 *size)',
      ),
      close: k32.func('bool __stdcall CloseHandle(intptr_t h)'),
    };
  } catch (e) {
    console.warn('Claude app detection unavailable:', e.message);
    win32 = false;
  }
  return win32;
}

// The desktop app: Microsoft Store/MSIX (…\WindowsApps\AnthropicPBC.Claude_…\app\Claude.exe)
// or the classic installer (…\AnthropicClaude\app-x.y.z\claude.exe).
function isDesktopAppPath(p) {
  const s = p.toLowerCase();
  if (s.includes('claude-code') || s.includes('\\.local\\bin\\')) return false;
  return s.includes('anthropicpbc.claude') || s.includes('\\anthropicclaude\\');
}

function isRunningWin32() {
  const w = loadWin32();
  if (!w) return null;
  const TH32CS_SNAPPROCESS = 0x2;
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const snap = w.snapshot(TH32CS_SNAPPROCESS, 0);
  if (!snap || snap === -1) return null;
  try {
    const entry = { dwSize: w.koffi.sizeof(w.PROCESSENTRY32W) };
    let ok = w.first(snap, entry);
    while (ok) {
      if (String(entry.szExeFile).toLowerCase() === 'claude.exe') {
        const h = w.open(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID);
        if (h) {
          const buf = Buffer.alloc(1024 * 2);
          const size = [1024];
          const got = w.imageName(h, 0, buf, size);
          w.close(h);
          if (got && isDesktopAppPath(buf.toString('utf16le', 0, size[0] * 2))) return true;
        }
      }
      entry.dwSize = w.koffi.sizeof(w.PROCESSENTRY32W);
      ok = w.next(snap, entry);
    }
    return false;
  } finally {
    w.close(snap);
  }
}

function isRunningMac() {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axo', 'comm='], { timeout: 3000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(out.split('\n').some((l) => /\/Claude\.app\/Contents\/MacOS\/Claude$/.test(l.trim())));
    });
  });
}

/** true / false, or null if it can't be determined on this system. */
async function isClaudeAppRunning() {
  try {
    if (process.platform === 'win32') return isRunningWin32();
    if (process.platform === 'darwin') return await isRunningMac();
  } catch (e) {
    console.warn('Claude app check failed:', e.message);
  }
  return null;
}

/**
 * Calls onChange(running) whenever the Claude desktop app opens or closes.
 * Returns a function that stops watching.
 */
function watchClaudeApp(onChange, intervalMs = 3000) {
  let last = null;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    const now = await isClaudeAppRunning();
    busy = false;
    if (now === null || now === last) return;
    const first = last === null;
    last = now;
    onChange(now, { first });
  };
  tick();
  const id = setInterval(tick, intervalMs);
  return () => clearInterval(id);
}

module.exports = { watchClaudeApp, isClaudeAppRunning };
