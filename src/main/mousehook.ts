import { spawn, ChildProcess, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, screen } from 'electron'

/**
 * 全局鼠标监听（独立助手进程方案）。
 *
 * 历史（多次返工的教训，别再退回 koffi 主线程钩子）：
 * 1. koffi 在主线程装 WH_MOUSE_LL：钩子回调经由 koffi 跳板进入 JS。
 *    - JS 中途做窗口操作（show/hide/setBounds 会泵消息）时，硬件鼠标事件
 *      再次进入回调 → koffi 跳板重入 JS → 进程无声崩溃；
 *    - 主线程任何阻塞都会让每个鼠标事件等钩子超时（约 300ms/个）→ 整个
 *      系统鼠标冻结（用户表现为「点击侧键隐藏后，哪里都点不动」）。
 * 2. 回调内嵌套 koffi 调用（CallNextHookEx）→ 回调阻塞 → 硬件事件全部
 *    超时被跳过（注入事件反而正常）。
 *
 * 最终方案：把钩子放进一个独立的小助手进程（启动时用系统自带 csc 编译）。
 * 助手自己装钩子、自己泵消息，通过 stdout 管道上报 click（含物理坐标）/
 * 心跳 / 会话切换事件，通过 stdin 接收 quit 指令。这样：
 *    - 主线程永不执行钩子回调，主线程再忙也绝不拖慢系统鼠标；
 *    - 应用崩溃/冻结不再影响全局输入；
 *    - 助手进程若死，其钩子随进程自动消失，应用自动重启助手。
 * 窗口操作不再需要「摘钩/挂钩」（withHookSuspended 保留为直通实现，
 * 调用方无须改动）。
 *
 * 铁律（2026-11-13 实锤的第二次事故）：钩子回调里绝对不允许任何可能阻塞
 * 的调用 —— 包括 Console.WriteLine。实测证据：主进程事件循环一旦停滞不读
 * 管道，stdout 管道积压满（约 680 条），此后每个真实鼠标按键都阻塞在钩子
 * 回调的 WriteFile 上（注入计时 131~270ms，接近 LL 钩子 300ms 超时）→ 整个
 * 系统「鼠标不能使用」，只能锁屏/重启恢复；而注入的 WM_MOUSEMOVE 不经过
 * 回调里的 IO，所以注入测试永远复现不了。修复：回调只做内存入队（微秒级），
 * 独立写线程负责管道输出；管道破裂连续失败则自杀，让钩子随进程消失。
 */

const HELPER_SOURCE = String.raw`
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class WinApi {
  public delegate IntPtr HookProc(int nCode, UIntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr SetWindowsHookExW(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, UIntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public int ptX; public int ptY; }
  [DllImport("user32.dll")] public static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
  [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG lpMsg);
}

public static class Program {
  public static IntPtr hook = IntPtr.Zero;
  public static WinApi.HookProc procRef;   // 防 GC 回收委托
  // 事件队列：钩子回调只入队（微秒级），独立线程写管道。
  // 主进程若停滞不读管道，队列满即丢弃事件 —— 宁可丢事件，绝不阻塞系统鼠标。
  public static System.Collections.Generic.Queue<string> pending = new System.Collections.Generic.Queue<string>();
  public static int dropped = 0;
  public static long total = 0;   // 钩子回调累计触达次数（心跳里上报，用于诊断卡死时钩子是否还活着）

  public static void Out(string s) { Console.WriteLine(s); Console.Out.Flush(); }

  // 钩子回调里唯一的输出路径：内存入队。绝不 WriteFile。
  public static void Enqueue(string s) {
    try {
      lock (pending) {
        if (pending.Count >= 256) { dropped++; return; }
        pending.Enqueue(s);
      }
    } catch {}
  }

  public static IntPtr Cb(int nCode, UIntPtr wParam, IntPtr lParam) {
    try {
      System.Threading.Interlocked.Increment(ref total);
      if (nCode >= 0) {
        uint msg = (uint)wParam;
        if (msg == 0x0201 || msg == 0x0204 || msg == 0x0207) {
          // MSLLHOOKSTRUCT 首两个 int 就是 pt（物理像素坐标，全屏一致、无竞态）。
          // 多显示器缩放比例不同时，主进程事后读指针位置会错位，必须用事件自带坐标。
          // 只读内存 + 入队，绝无阻塞调用。
          int px = Marshal.ReadInt32(lParam, 0);
          int py = Marshal.ReadInt32(lParam, 4);
          Enqueue("click:" + px.ToString() + "," + py.ToString());   // 左/右/中键按下
        }
        // 侧键（XBUTTON1/2）不再拦截：完全交给系统与网页（前进/后退）
      }
      return WinApi.CallNextHookEx(hook, nCode, wParam, lParam);
    } catch {
      return WinApi.CallNextHookEx(hook, nCode, wParam, lParam);
    }
  }

  // 写线程：从队列取事件写管道。管道破裂时退避重试，连续失败则自杀 ——
  // 钩子随进程消失，系统输入绝不因本助手而卡死；主进程会自动重启新助手。
  public static void WriterLoop() {
    int failStreak = 0;
    int lastHb = Environment.TickCount;
    while (true) {
      string line = null;
      int overflow = 0;
      try {
        lock (pending) {
          if (pending.Count > 0) { line = pending.Dequeue(); overflow = dropped; dropped = 0; }
        }
      } catch {}
      if (line == null) {
        // 空闲期心跳：每 2 秒上报一次「钩子还活着 + 累计回调数」，主进程据此
        // 判断卡死瞬间钩子是否仍在接收真实硬件事件。
        try {
          if (Environment.TickCount - lastHb >= 2000) {
            lastHb = Environment.TickCount;
            Out("hb:" + System.Threading.Interlocked.Read(ref total) + ":" + lastHb);
          }
        } catch {}
        try { Thread.Sleep(8); } catch {}
        continue;
      }
      try {
        Console.WriteLine(line);
        Console.Out.Flush();
        if (overflow > 0) { Console.WriteLine("drop:" + overflow); Console.Out.Flush(); }
        failStreak = 0;
      } catch {
        failStreak++;
        if (failStreak >= 6) { try { Environment.Exit(1); } catch {} }
        try { Thread.Sleep(500); } catch {}
      }
    }
  }

  public static void StdinLoop() {
    try {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        if (line == "quit") { break; }
      }
    } catch {}
  }

  // 桌面监控线程：锁屏 / UAC 提权 / 待机唤醒都会切到安全桌面，此时 LL 钩子
  // 收不到任何事件（鼠标「卡死」的重要归因信号）。每秒探测一次输入桌面。
  public static void DesktopPollLoop() {
    bool secure = false;
    while (true) {
      try {
        IntPtr h = WinApi.OpenInputDesktop(0, false, 0x0080);
        bool nowSecure = (h == IntPtr.Zero);
        if (h != IntPtr.Zero) { try { WinApi.CloseDesktop(h); } catch {} }
        if (nowSecure != secure) {
          secure = nowSecure;
          Enqueue(nowSecure ? "desktop:secure" : "desktop:default");
        }
      } catch {}
      try { Thread.Sleep(1000); } catch {}
    }
  }

  public static int Main() {
    try { Console.OutputEncoding = System.Text.Encoding.UTF8; } catch {}
    var w = new Thread(WriterLoop);
    w.IsBackground = true;
    w.Start();
    var d = new Thread(DesktopPollLoop);
    d.IsBackground = true;
    d.Start();
    try {
      // 会话锁/解锁/待机唤醒事件（SystemEvents 经隐藏窗口接收，主线程有消息泵）
      Microsoft.Win32.SystemEvents.SessionSwitch += (s, e) => {
        Enqueue("session:" + e.Reason.ToString());
      };
    } catch {}
    procRef = Cb;
    hook = WinApi.SetWindowsHookExW(14, procRef, IntPtr.Zero, 0);  // WH_MOUSE_LL
    Out(hook != IntPtr.Zero ? "ready" : "fail");
    var t = new Thread(StdinLoop);
    t.IsBackground = true;
    t.Start();
    // 必须泵消息：低级钩子回调经由本线程的消息循环投递
    WinApi.MSG msg;
    while (WinApi.GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) {
      WinApi.TranslateMessage(ref msg);
      WinApi.DispatchMessage(ref msg);
    }
    if (hook != IntPtr.Zero) WinApi.UnhookWindowsHookEx(hook);
    return 0;
  }
}
`

let helperProc: ChildProcess | null = null
let quittingHelper = false
let respawnTimer: ReturnType<typeof setTimeout> | null = null
let stdoutBuf = ''
let lastHbAt = 0
let lastHbMissingLoggedAt = 0

/** 黑匣子日志：写入 userData/trace.log，用于事后分析「隐藏后点击卡死」这类
 *  瞬时故障（发生时用户无法操作，只能事后看日志）。超过 512KB 自动截断。 */
export function logTrace(line: string): void {
  try {
    const file = path.join(app.getPath('userData'), 'trace.log')
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.writeFileSync(file, '')
    } catch {
      /* 截断失败不影响 */
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    /* 日志失败不影响主流程 */
  }
}

let onClick: ((x: number, y: number) => void) | null = null
let unsubSettings: (() => void) | null = null
let hbWatchdog: ReturnType<typeof setInterval> | null = null

function helperSrcPath(): string {
  return path.join(app.getPath('userData'), 'mousehook-helper.cs')
}

function helperExePath(): string {
  return path.join(app.getPath('userData'), 'mousehook-helper.exe')
}

function compileHelper(): boolean {
  try {
    const src = helperSrcPath()
    const exe = helperExePath()
    fs.writeFileSync(src, HELPER_SOURCE, 'utf8')
    let needCompile = true
    try {
      needCompile =
        !fs.existsSync(exe) || fs.statSync(exe).mtimeMs < fs.statSync(src).mtimeMs
    } catch {
      needCompile = true
    }
    if (!needCompile) return true

    const winDir = process.env.SystemRoot || 'C:\\Windows'
    const candidates = [
      path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
    ]
    for (const csc of candidates) {
      if (!fs.existsSync(csc)) continue
      const result = spawnSync(
        csc,
        ['/nologo', '/target:exe', `/out:${exe}`, '/optimize+', src],
        { windowsHide: true, timeout: 30000 }
      )
      if (result.status === 0 && fs.existsSync(exe)) return true
      console.warn('[mousehook] 助手编译失败:', String(result.stderr || result.stdout || '').slice(0, 300))
      return false
    }
    console.warn('[mousehook] 未找到 csc.exe，无法编译鼠标监听助手')
    return false
  } catch (error) {
    console.warn('[mousehook] 编译助手异常:', error)
    return false
  }
}

function helperSend(line: string): void {
  try {
    helperProc?.stdin?.writable && helperProc.stdin.write(line + '\n')
  } catch {
    /* 助手已退出，忽略；退出处理会负责重启 */
  }
}

function startHelper(): void {
  if (helperProc || quittingHelper) return
  if (process.platform !== 'win32') return
  try {
    if (!compileHelper()) return
    const child = spawn(helperExePath(), [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    helperProc = child
    stdoutBuf = ''

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk
      let idx: number
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim()
        stdoutBuf = stdoutBuf.slice(idx + 1)
        if (line.startsWith('click:')) {
          // 助手上报的是钩子事件瞬间的物理像素坐标（无竞态）。窗口 bounds 是
          // DIP，必须按点击所在显示器的 DPI 换算：混缩放的多显示器下直接用
          // getCursorScreenPoint 会错位 —— 表现为副屏上点击别处不隐藏、点在
          // 窗口内反而被当成「点了外面」。
          const m = /^click:(-?\d+),(-?\d+)$/.exec(line)
          if (m) {
            try {
              const dip = screen.screenToDipPoint({ x: Number(m[1]), y: Number(m[2]) })
              if (process.env.WEBSETTING_CLICK_TRACE === '1') {
                console.log('[mousehook] click 物理', m[1] + ',' + m[2], '→ DIP', dip.x, dip.y)
              }
              // 铁律级防御：这次点击还在系统输入路由中（LL 钩子放行后才会送达
              // 目标窗口），此刻立刻 hide() 置顶透明窗口会打断路由，实测复现
              // 「隐藏后全系统点击无响应、只能锁屏恢复」。延迟几十毫秒等点击
              // 完全落地后再触发隐藏，体感无差别。
              logTrace(`[click] phys=${m[1]},${m[2]} dip=${dip.x},${dip.y}`)
              setTimeout(() => {
                try {
                  onClick?.(dip.x, dip.y)
                } catch {
                  /* ignore */
                }
              }, 45)
            } catch {
              /* 屏幕信息暂时不可用时忽略 */
            }
          }
        } else if (line === 'click') {
          // 兼容无坐标的旧事件：回退读当前指针位置（主屏上仍准确）
          try {
            const point = screen.getCursorScreenPoint()
            onClick?.(point.x, point.y)
          } catch {
            /* 屏幕信息暂时不可用时忽略 */
          }
        } else if (line.startsWith('hb:')) {
          // 助手心跳：hb:<累计回调数>:<tick>。缺失超过 8 秒说明助手卡死/管道
          // 阻塞 —— 卡死期间的关键诊断信号。
          lastHbAt = Date.now()
          logTrace(`[hook] hb ${line.slice(3)}`)
        } else if (line.startsWith('desktop:') || line.startsWith('session:')) {
          // 安全桌面切换 / 会话锁屏解锁 —— 卡死归因的关键时间线
          logTrace(`[session] ${line}`)
          console.log('[mousehook]', line)
        } else if (line.startsWith('drop:')) {
          // 助手队列溢出（主进程事件循环停滞期间被丢弃的按键数），仅记录
          console.warn('[mousehook] 事件队列溢出丢弃', line.slice(5), '条（主进程停滞期，鼠标输入未受影响）')
        }
      }
    })

    child.on('exit', () => {
      helperProc = null
      logTrace('[hook] helper exited')
      if (!quittingHelper && onClick) {
        // 助手意外退出（崩溃等）：2 秒后重启，恢复全局监听
        if (respawnTimer) clearTimeout(respawnTimer)
        respawnTimer = setTimeout(() => {
          respawnTimer = null
          if (onClick && !quittingHelper) startHelper()
        }, 2000)
      }
    })
    child.on('error', () => {
      helperProc = null
    })

    console.log('[mousehook] 鼠标监听助手已启动（独立进程，点击窗口外隐藏）')
    logTrace('[hook] helper started')
    lastHbAt = Date.now()
    if (!hbWatchdog) {
      hbWatchdog = setInterval(() => {
        if (!helperProc) return
        const gap = Date.now() - lastHbAt
        if (gap > 8000 && Date.now() - lastHbMissingLoggedAt > 5000) {
          lastHbMissingLoggedAt = Date.now()
          logTrace(`[hook] 心跳缺失 ${gap}ms —— 助手卡死或管道阻塞`)
          console.warn('[mousehook] 助手心跳缺失', gap, 'ms —— 助手卡死或管道阻塞')
        }
      }, 3000)
    }
  } catch (error) {
    console.warn('[mousehook] 启动助手失败，点击窗口外隐藏不可用:', error)
  }
}

export function isMouseHookActive(): boolean {
  return helperProc !== null
}

export function installMouseHook(handler: (x: number, y: number) => void): void {
  if (process.platform !== 'win32') return
  onClick = handler
  startHelper()
}

export function uninstallMouseHook(): void {
  quittingHelper = true
  helperSend('quit')
  const child = helperProc
  helperProc = null
  try {
    child?.kill()
  } catch {
    /* ignore */
  }
  onClick = null
}

/**
 * 兼容接口：钩子已移至独立助手进程，主线程的窗口操作不再需要摘钩。
 * 保留导出让既有调用方（windows.ts / ipc.ts）无须改动。
 */
export function withHookSuspended(fn: () => void): void {
  fn()
}
