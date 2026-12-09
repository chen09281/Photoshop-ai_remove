//go:build windows

package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
	"unsafe"
)

const (
	createNoWindow = 0x08000000

	wsOverlapped  = 0x00000000
	wsCaption     = 0x00C00000
	wsSysMenu     = 0x00080000
	wsMinimizeBox = 0x00020000
	wsVisible     = 0x10000000
	wsChild       = 0x40000000
	wsVScroll     = 0x00200000
	wsBorder      = 0x00800000
	wsDisabled    = 0x08000000

	esMultiline   = 0x0004
	esAutoVScroll = 0x0040
	esReadOnly    = 0x0800

	bsOwnerDraw = 0x0000000B

	wmCreate         = 0x0001
	wmDestroy        = 0x0002
	wmPaint          = 0x000F
	wmClose          = 0x0010
	wmEraseBkgnd     = 0x0014
	wmSetFont        = 0x0030
	wmDrawItem      = 0x002B
	wmCommand       = 0x0111
	wmCtlColorEdit  = 0x0133
	wmCtlColorStatic = 0x0138
	wmAppUpdate     = 0x8000 + 1
	wmAppQuitSoon   = 0x8000 + 2

	emSetSel    = 0x00B1
	emReplaceSel = 0x00C2
	emScrollCaret = 0x00B7

	swShow       = 5
	idcArrow     = 32512
	dtCenter     = 0x00000001
	dtVCenter    = 0x00000004
	dtSingleLine = 0x00000020
	dtLeft       = 0x00000000
	dtWordBreak  = 0x00000010
	transparent  = 1

	fwNormal   = 400
	fwSemiBold = 600
	fwBold     = 700
	defaultCharset = 1
	cleartypeQuality = 5

	mbIconError = 0x00000010
	mbOk        = 0x00000000

	idBtnStart   = 1001
	idBtnRecheck = 1002
	idEditLog    = 1003
)

type rect struct {
	Left, Top, Right, Bottom int32
}

type point struct {
	X, Y int32
}

type msg struct {
	HWnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type wndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type paintStruct struct {
	HDC         uintptr
	FErase      int32
	RcPaint     rect
	FRestore    int32
	FIncUpdate  int32
	RgbReserved [32]byte
}

type drawItemStruct struct {
	CtlType    uint32
	CtlID      uint32
	ItemID     uint32
	ItemAction uint32
	ItemState  uint32
	HwndItem   uintptr
	HDC        uintptr
	RcItem     rect
	ItemData   uintptr
}

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	procGetModuleHandleW       = kernel32.NewProc("GetModuleHandleW")
	procMultiByteToWideChar    = kernel32.NewProc("MultiByteToWideChar")
	procRegisterClassExW       = user32.NewProc("RegisterClassExW")
	procCreateWindowExW        = user32.NewProc("CreateWindowExW")
	procDefWindowProcW         = user32.NewProc("DefWindowProcW")
	procShowWindow             = user32.NewProc("ShowWindow")
	procUpdateWindow           = user32.NewProc("UpdateWindow")
	procGetMessageW            = user32.NewProc("GetMessageW")
	procTranslateMessage       = user32.NewProc("TranslateMessage")
	procDispatchMessageW       = user32.NewProc("DispatchMessageW")
	procPostQuitMessage        = user32.NewProc("PostQuitMessage")
	procPostMessageW           = user32.NewProc("PostMessageW")
	procSendMessageW           = user32.NewProc("SendMessageW")
	procLoadCursorW            = user32.NewProc("LoadCursorW")
	procLoadIconW              = user32.NewProc("LoadIconW")
	procBeginPaint             = user32.NewProc("BeginPaint")
	procEndPaint               = user32.NewProc("EndPaint")
	procFillRect               = user32.NewProc("FillRect")
	procDrawTextW              = user32.NewProc("DrawTextW")
	procInvalidateRect         = user32.NewProc("InvalidateRect")
	procGetClientRect          = user32.NewProc("GetClientRect")
	procEnableWindow           = user32.NewProc("EnableWindow")
	procSetWindowTextW         = user32.NewProc("SetWindowTextW")
	procGetSystemMetrics       = user32.NewProc("GetSystemMetrics")
	procMessageBoxW            = user32.NewProc("MessageBoxW")
	procDestroyWindow          = user32.NewProc("DestroyWindow")
	procSetProcessDPIAware     = user32.NewProc("SetProcessDPIAware")
	procGetDpiForSystem        = user32.NewProc("GetDpiForSystem")
	procSetDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")

	procCreateSolidBrush = gdi32.NewProc("CreateSolidBrush")
	procCreatePen        = gdi32.NewProc("CreatePen")
	procSelectObject     = gdi32.NewProc("SelectObject")
	procDeleteObject     = gdi32.NewProc("DeleteObject")
	procRoundRect        = gdi32.NewProc("RoundRect")
	procSetBkMode        = gdi32.NewProc("SetBkMode")
	procSetTextColor     = gdi32.NewProc("SetTextColor")
	procSetBkColor       = gdi32.NewProc("SetBkColor")
	procCreateFontW      = gdi32.NewProc("CreateFontW")
	procEllipse          = gdi32.NewProc("Ellipse")

	procDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
)

func rgb(r, g, b uint32) uintptr {
	return uintptr(r | (g << 8) | (b << 16))
}

func decodeWindowsOutput(raw []byte) string {
	if utf8.Valid(raw) {
		return string(raw)
	}
	if len(raw) == 0 {
		return ""
	}
	// 非 UTF-8 时按 Windows 当前 ANSI 代码页 (CP_ACP = 0，简体中文下即 GBK) 转 UTF-16 -> UTF-8，彻底消除管道乱码
	n, _, _ := procMultiByteToWideChar.Call(
		0, 0,
		uintptr(unsafe.Pointer(&raw[0])),
		uintptr(len(raw)),
		0, 0,
	)
	if n == 0 {
		return string(raw)
	}
	buf := make([]uint16, n)
	_, _, _ = procMultiByteToWideChar.Call(
		0, 0,
		uintptr(unsafe.Pointer(&raw[0])),
		uintptr(len(raw)),
		uintptr(unsafe.Pointer(&buf[0])),
		n,
	)
	return syscall.UTF16ToString(buf)
}

func u16(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func showErrorBox(title, message string) {
	_, _, _ = procMessageBoxW.Call(
		0,
		uintptr(unsafe.Pointer(u16(message))),
		uintptr(unsafe.Pointer(u16(title))),
		uintptr(mbOk|mbIconError),
	)
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func buildUtf8Env() []string {
	env := os.Environ()
	return append(env, "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
}

func hasLightweightGuiDeps(pythonExe, workDir string) bool {
	cmd := exec.Command(
		pythonExe,
		"-c",
		"import PySide6, fastapi, uvicorn, python_multipart, PIL, numpy, psutil",
	)
	cmd.Dir = workDir
	cmd.Env = buildUtf8Env()
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	return cmd.Run() == nil
}

func launchDesktopApp(workDir string, extraArgs []string) (*exec.Cmd, error) {
	venvPy := filepath.Join(workDir, ".venv", "Scripts", "python.exe")
	venvPyW := filepath.Join(workDir, ".venv", "Scripts", "pythonw.exe")
	usePyW := fileExists(venvPyW)
	launcher := venvPyW
	if !usePyW {
		launcher = venvPy
	}
	if !fileExists(launcher) {
		return nil, fmt.Errorf("未找到虚拟环境 Python: %s", launcher)
	}
	args := append([]string{"-m", "localgen_studio"}, extraArgs...)
	cmd := exec.Command(launcher, args...)
	cmd.Dir = workDir
	cmd.Env = buildUtf8Env()
	// 关键修复：绝对不能设置 HideWindow: true（会向 STARTUPINFO 注入 SW_HIDE，导致 PySide6 主窗口被 Windows 隐藏看不见！）
	// pythonw.exe 本身无控制台黑框；回退 python.exe 时仅用 CREATE_NO_WINDOW 隐藏控制台而不影响 GUI 窗口显示
	if !usePyW {
		cmd.SysProcAttr = &syscall.SysProcAttr{
			CreationFlags: createNoWindow,
		}
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return cmd, nil
}

type checkItem struct {
	Label  string
	Detail string
	State  int // 0=检测中(蓝) 1=就绪(绿) 2=待配置(黄)
}

type setupApp struct {
	mu           sync.Mutex
	exeDir       string
	hwnd         uintptr
	btnStart     uintptr
	btnRecheck   uintptr
	editLog      uintptr
	activeCmd    *exec.Cmd
	scale        float64
	headline     string
	subline      string
	progress     int
	installing   bool
	readyToRun   bool
	items        []checkItem
	pendingLogs  []string
	btnStartText string

	fontTitle  uintptr
	fontSub    uintptr
	fontBody   uintptr
	fontBold   uintptr
	fontMono   uintptr
	brushBg    uintptr
	brushCard  uintptr
	brushLogBg uintptr
	brushBlue  uintptr
	brushGray  uintptr
}

var gApp *setupApp

func (a *setupApp) sc(v int) int32 {
	return int32(float64(v)*a.scale + 0.5)
}

func (a *setupApp) initDpi() {
	// 启用 Per-Monitor DPI V2，确保 2K/4K 屏清晰锐利
	if procSetDpiAwarenessContext.Find() == nil {
		const dpiAwareV2 = ^uintptr(3) // (DPI_AWARENESS_CONTEXT)-4
		_, _, _ = procSetDpiAwarenessContext.Call(dpiAwareV2)
	} else if procSetProcessDPIAware.Find() == nil {
		_, _, _ = procSetProcessDPIAware.Call()
	}
	dpi := 96.0
	if procGetDpiForSystem.Find() == nil {
		if r, _, _ := procGetDpiForSystem.Call(); r >= 96 {
			dpi = float64(r)
		}
	}
	a.scale = dpi / 96.0
}

func (a *setupApp) createFont(px int, weight int32, face string) uintptr {
	h, _, _ := procCreateFontW.Call(
		uintptr(uint32(-a.sc(px))),
		0, 0, 0,
		uintptr(weight),
		0, 0, 0,
		defaultCharset,
		0, 0,
		cleartypeQuality,
		0,
		uintptr(unsafe.Pointer(u16(face))),
	)
	return h
}

func (a *setupApp) initResources() {
	a.fontTitle = a.createFont(20, fwBold, "Microsoft YaHei UI")
	a.fontSub = a.createFont(13, fwNormal, "Microsoft YaHei UI")
	a.fontBody = a.createFont(13, fwNormal, "Microsoft YaHei UI")
	a.fontBold = a.createFont(13, fwSemiBold, "Microsoft YaHei UI")
	a.fontMono = a.createFont(12, fwNormal, "Consolas")

	a.brushBg, _, _ = procCreateSolidBrush.Call(rgb(22, 24, 29))      // #16181d
	a.brushCard, _, _ = procCreateSolidBrush.Call(rgb(30, 34, 43))    // #1e222b
	a.brushLogBg, _, _ = procCreateSolidBrush.Call(rgb(18, 21, 27))   // #12151b
	a.brushBlue, _, _ = procCreateSolidBrush.Call(rgb(20, 115, 230))  // #1473e6
	a.brushGray, _, _ = procCreateSolidBrush.Call(rgb(40, 45, 56))    // #282d38
}

func (a *setupApp) appendLog(line string) {
	a.mu.Lock()
	a.pendingLogs = append(a.pendingLogs, line)
	hwnd := a.hwnd
	a.mu.Unlock()
	if hwnd != 0 {
		_, _, _ = procPostMessageW.Call(hwnd, wmAppUpdate, 0, 0)
	}
}

func (a *setupApp) requestRefresh() {
	a.mu.Lock()
	hwnd := a.hwnd
	a.mu.Unlock()
	if hwnd != 0 {
		_, _, _ = procPostMessageW.Call(hwnd, wmAppUpdate, 0, 0)
	}
}

func (a *setupApp) flushLogsToEdit() {
	a.mu.Lock()
	if len(a.pendingLogs) == 0 || a.editLog == 0 {
		a.mu.Unlock()
		return
	}
	chunk := strings.Join(a.pendingLogs, "\r\n") + "\r\n"
	a.pendingLogs = nil
	edit := a.editLog
	a.mu.Unlock()

	_, _, _ = procSendMessageW.Call(edit, emSetSel, 0x7FFFFFFF, 0x7FFFFFFF)
	_, _, _ = procSendMessageW.Call(edit, emReplaceSel, 0, uintptr(unsafe.Pointer(u16(chunk))))
	_, _, _ = procSendMessageW.Call(edit, emScrollCaret, 0, 0)
}

func probeNvidiaGpu() string {
	cmd := exec.Command(
		"nvidia-smi",
		"--query-gpu=name,memory.total",
		"--format=csv,noheader,nounits",
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	parts := strings.Split(line, ",")
	if len(parts) >= 2 {
		return fmt.Sprintf("%s (%s MB VRAM)", strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]))
	}
	return line
}

func probePythonInstalled() string {
	localApp := os.Getenv("LOCALAPPDATA")
	progFiles := os.Getenv("ProgramFiles")
	candidates := []string{
		filepath.Join(localApp, "Programs", "Python", "Python312", "python.exe"),
		filepath.Join(localApp, "Programs", "Python", "Python311", "python.exe"),
		filepath.Join(localApp, "Programs", "Python", "Python310", "python.exe"),
		`C:\Python312\python.exe`,
		`C:\Python311\python.exe`,
		filepath.Join(progFiles, "Python312", "python.exe"),
	}
	if p, err := exec.LookPath("python"); err == nil && !strings.Contains(p, "WindowsApps") {
		candidates = append([]string{p}, candidates...)
	}
	for _, c := range candidates {
		if c == "" || strings.Contains(c, "WindowsApps") || !fileExists(c) {
			continue
		}
		cmd := exec.Command(c, "-c", "import sys, venv; print(f'{sys.version_info[0]}.{sys.version_info[1]}')")
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
		out, err := cmd.Output()
		if err == nil {
			ver := strings.TrimSpace(string(out))
			if ver == "3.10" || ver == "3.11" || ver == "3.12" {
				return fmt.Sprintf("Python %s (%s)", ver, c)
			}
		}
	}
	return ""
}

func (a *setupApp) runEnvironmentCheckAsync() {
	a.mu.Lock()
	if a.installing {
		a.mu.Unlock()
		return
	}
	a.headline = "欢迎使用 LocalGen Studio"
	a.subline = "正在检测本机硬件与运行环境，请稍候..."
	a.progress = 12
	a.items = []checkItem{
		{Label: "显卡与硬件加速", Detail: "检测中...", State: 0},
		{Label: "Python 3.10~3.12 运行时", Detail: "检测中...", State: 0},
		{Label: "桌面界面核心依赖 (.venv)", Detail: "检测中...", State: 0},
	}
	a.mu.Unlock()
	a.requestRefresh()

	go func() {
		gpu := probeNvidiaGpu()
		gpuItem := checkItem{Label: "显卡与硬件加速", Detail: "未检测到 NVIDIA 独显（将使用 CPU 模式）", State: 1}
		if gpu != "" {
			gpuItem = checkItem{Label: "显卡与硬件加速", Detail: "已识别 " + gpu, State: 1}
		}

		venvPy := filepath.Join(a.exeDir, ".venv", "Scripts", "python.exe")
		pyInfo := probePythonInstalled()
		pyItem := checkItem{Label: "Python 3.10~3.12 运行时", Detail: "未安装（点击下方按钮自动静默配置）", State: 2}
		if fileExists(venvPy) {
			pyItem = checkItem{Label: "Python 3.10~3.12 运行时", Detail: "已检测到独立虚拟环境 .venv", State: 1}
		} else if pyInfo != "" {
			pyItem = checkItem{Label: "Python 3.10~3.12 运行时", Detail: "已安装 " + pyInfo, State: 1}
		}

		guiReady := fileExists(venvPy) && hasLightweightGuiDeps(venvPy, a.exeDir)
		guiItem := checkItem{Label: "桌面界面核心依赖 (.venv)", Detail: "尚未配置（约 80 MB，自动测速国内源）", State: 2}
		if guiReady {
			guiItem = checkItem{Label: "桌面界面核心依赖 (.venv)", Detail: "已全部就绪，可直接启动！", State: 1}
		}

		a.mu.Lock()
		a.items = []checkItem{gpuItem, pyItem, guiItem}
		a.readyToRun = guiReady
		if guiReady {
			a.headline = "运行环境已就绪"
			a.subline = "所有基础界面依赖已齐全，点击下方按钮立即打开 LocalGen Studio。"
			a.progress = 100
			a.btnStartText = "立即打开 LocalGen Studio"
		} else {
			a.headline = "首次运行 · 需要自动配置运行环境"
			a.subline = "检测到当前电脑缺少基础运行环境。点击下方按钮全自动配置（零黑框、自动选最快国内源），完成后自动打开主界面。"
			a.progress = 0
			a.btnStartText = "一键自动配置并启动（推荐）"
		}
		a.mu.Unlock()
		a.appendLog(fmt.Sprintf("[检测完成] 显卡: %s | 界面依赖: %v", gpuItem.Detail, guiReady))
	}()
}

func (a *setupApp) startConfigureOrLaunch() {
	a.mu.Lock()
	if a.installing {
		a.mu.Unlock()
		return
	}
	if a.readyToRun {
		a.mu.Unlock()
		if _, err := launchDesktopApp(a.exeDir, nil); err != nil {
			showErrorBox("LocalGen Studio 启动失败", fmt.Sprintf("启动主界面失败：%v", err))
			return
		}
		_, _, _ = procPostMessageW.Call(a.hwnd, wmAppQuitSoon, 0, 0)
		return
	}
	a.installing = true
	a.headline = "正在自动配置运行环境..."
	a.subline = "全程后台静默安装并自动优选最快国内源，无需手动操作，完成后将自动弹出主界面。"
	a.progress = 10
	a.btnStartText = "正在自动配置中..."
	a.mu.Unlock()
	a.requestRefresh()

	go func() {
		psScript := filepath.Join(a.exeDir, "start-windows.ps1")
		if !fileExists(psScript) {
			a.finishInstallWithError("未找到 start-windows.ps1 引导脚本，请确保复制了完整的 win-app 目录。")
			return
		}

		a.appendLog("==================================================")
		a.appendLog("开始全自动环境检查与配置（优先选择最快国内镜像源）...")

		cmd := exec.Command(
			"powershell.exe",
			"-NoProfile",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			psScript,
			"-SetupOnly",
		)
		cmd.Dir = a.exeDir
		cmd.Env = buildUtf8Env()
		cmd.SysProcAttr = &syscall.SysProcAttr{
			HideWindow:    true,
			CreationFlags: createNoWindow,
		}

		stdout, err := cmd.StdoutPipe()
		if err != nil {
			a.finishInstallWithError(fmt.Sprintf("创建输出管道失败: %v", err))
			return
		}
		stderr, err := cmd.StderrPipe()
		if err != nil {
			a.finishInstallWithError(fmt.Sprintf("创建错误管道失败: %v", err))
			return
		}

		if err := cmd.Start(); err != nil {
			a.finishInstallWithError(fmt.Sprintf("拉起配置进程失败: %v", err))
			return
		}
		a.mu.Lock()
		a.activeCmd = cmd
		a.mu.Unlock()
		defer func() {
			a.mu.Lock()
			a.activeCmd = nil
			a.mu.Unlock()
		}()

		var wg sync.WaitGroup
		readPipe := func(r io.Reader) {
			defer wg.Done()
			sc := bufio.NewScanner(r)
			buf := make([]byte, 0, 64*1024)
			sc.Buffer(buf, 512*1024)
			for sc.Scan() {
				line := strings.TrimSpace(decodeWindowsOutput(sc.Bytes()))
				if line == "" {
					continue
				}
				a.updateProgressFromLine(line)
				a.appendLog(line)
			}
		}

		wg.Add(2)
		go readPipe(stdout)
		go readPipe(stderr)
		wg.Wait()

		waitErr := cmd.Wait()
		if waitErr != nil {
			a.finishInstallWithError(fmt.Sprintf("环境配置未完成（%v），请查看上方日志并检查网络后点击重试。", waitErr))
			return
		}

		a.mu.Lock()
		a.progress = 95
		a.headline = "基础环境配置完成，正在启动主界面..."
		a.subline = "进入主界面后会自动检测 AI 推理环境（PyTorch CUDA），可按需一键补全。"
		a.mu.Unlock()
		a.appendLog("[成功] 基础环境已就绪，正在打开 LocalGen Studio 桌面主窗口...")

		appCmd, err := launchDesktopApp(a.exeDir, nil)
		if err != nil {
			a.finishInstallWithError(fmt.Sprintf("环境已装好但拉起主界面失败: %v", err))
			return
		}

		// 短暂观察主界面进程是否在 1.2 秒内异常崩溃退出
		exitedCh := make(chan error, 1)
		go func() {
			exitedCh <- appCmd.Wait()
		}()
		select {
		case exitErr := <-exitedCh:
			a.finishInstallWithError(fmt.Sprintf("主界面启动后立即退出（%v），请查看 %%APPDATA%%\\LocalGenStudio\\crash.log 或 runtime.log。", exitErr))
			return
		case <-time.After(1200 * time.Millisecond):
		}

		a.mu.Lock()
		a.progress = 100
		a.installing = false
		a.readyToRun = true
		a.mu.Unlock()
		a.requestRefresh()

		time.Sleep(600 * time.Millisecond)
		_, _, _ = procPostMessageW.Call(a.hwnd, wmAppQuitSoon, 0, 0)
	}()
}

func (a *setupApp) updateProgressFromLine(line string) {
	p := -1
	switch {
	case strings.Contains(line, "[1/2]"):
		p = 20
	case strings.Contains(line, "自动安装 Python") || strings.Contains(line, "拉取独立 Python") || strings.Contains(line, "uv"):
		p = 35
	case strings.Contains(line, "正在静默安装 Python"):
		p = 48
	case strings.Contains(line, "[节点检测]") || strings.Contains(line, "已优选最快节点"):
		p = 60
	case strings.Contains(line, "[2/2]") || strings.Contains(line, "正在安装轻量桌面"):
		p = 72
	case strings.Contains(line, "桌面界面依赖就绪") || strings.Contains(line, "环境初始化已完成"):
		p = 92
	}
	if p > 0 {
		a.mu.Lock()
		if p > a.progress {
			a.progress = p
		}
		a.mu.Unlock()
	}
}

func (a *setupApp) finishInstallWithError(msgText string) {
	a.mu.Lock()
	a.installing = false
	a.headline = "环境配置遇到问题"
	a.subline = msgText
	a.btnStartText = "重试一键配置"
	a.mu.Unlock()
	a.appendLog("[错误] " + msgText)
}

func (a *setupApp) drawRoundRect(hdc uintptr, rc rect, radius int32, fillColor, borderColor uintptr) {
	brush, _, _ := procCreateSolidBrush.Call(fillColor)
	pen, _, _ := procCreatePen.Call(0, 1, borderColor)
	oldB, _, _ := procSelectObject.Call(hdc, brush)
	oldP, _, _ := procSelectObject.Call(hdc, pen)
	_, _, _ = procRoundRect.Call(
		hdc,
		uintptr(rc.Left), uintptr(rc.Top), uintptr(rc.Right), uintptr(rc.Bottom),
		uintptr(radius), uintptr(radius),
	)
	_, _, _ = procSelectObject.Call(hdc, oldB)
	_, _, _ = procSelectObject.Call(hdc, oldP)
	_, _, _ = procDeleteObject.Call(brush)
	_, _, _ = procDeleteObject.Call(pen)
}

func (a *setupApp) drawText(hdc uintptr, text string, rc rect, font uintptr, color uintptr, flags uintptr) {
	oldF, _, _ := procSelectObject.Call(hdc, font)
	_, _, _ = procSetBkMode.Call(hdc, transparent)
	_, _, _ = procSetTextColor.Call(hdc, color)
	_, _, _ = procDrawTextW.Call(
		hdc,
		uintptr(unsafe.Pointer(u16(text))),
		^uintptr(0), // -1
		uintptr(unsafe.Pointer(&rc)),
		flags,
	)
	_, _, _ = procSelectObject.Call(hdc, oldF)
}

func (a *setupApp) onPaint(hwnd uintptr) {
	var ps paintStruct
	hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	defer procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))

	var clientRc rect
	_, _, _ = procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&clientRc)))
	_, _, _ = procFillRect.Call(hdc, uintptr(unsafe.Pointer(&clientRc)), a.brushBg)

	a.mu.Lock()
	headline := a.headline
	subline := a.subline
	progress := a.progress
	items := append([]checkItem(nil), a.items...)
	a.mu.Unlock()

	// 顶部品牌徽章 LG
	badgeRc := rect{Left: a.sc(28), Top: a.sc(24), Right: a.sc(74), Bottom: a.sc(70)}
	a.drawRoundRect(hdc, badgeRc, a.sc(12), rgb(20, 115, 230), rgb(59, 130, 246))
	a.drawText(hdc, "LG", badgeRc, a.fontTitle, rgb(255, 255, 255), dtCenter|dtVCenter|dtSingleLine)

	// 标题与副标题
	a.drawText(
		hdc,
		headline,
		rect{Left: a.sc(88), Top: a.sc(22), Right: a.sc(690), Bottom: a.sc(52)},
		a.fontTitle, rgb(248, 250, 252), dtLeft|dtVCenter|dtSingleLine,
	)
	a.drawText(
		hdc,
		subline,
		rect{Left: a.sc(88), Top: a.sc(52), Right: a.sc(690), Bottom: a.sc(92)},
		a.fontSub, rgb(148, 163, 184), dtLeft|dtWordBreak,
	)

	// 环境体检卡片
	cardRc := rect{Left: a.sc(28), Top: a.sc(102), Right: a.sc(692), Bottom: a.sc(246)}
	a.drawRoundRect(hdc, cardRc, a.sc(12), rgb(30, 34, 43), rgb(46, 52, 66))

	a.drawText(
		hdc,
		"本机运行环境体检",
		rect{Left: a.sc(46), Top: a.sc(114), Right: a.sc(670), Bottom: a.sc(138)},
		a.fontBold, rgb(226, 232, 240), dtLeft|dtVCenter|dtSingleLine,
	)

	for i, item := range items {
		rowY := a.sc(146 + i*30)
		dotColor := rgb(59, 130, 246) // 蓝=检测中
		if item.State == 1 {
			dotColor = rgb(74, 222, 128) // 绿=就绪
		} else if item.State == 2 {
			dotColor = rgb(251, 191, 36) // 黄=待配置
		}
		brush, _, _ := procCreateSolidBrush.Call(dotColor)
		pen, _, _ := procCreatePen.Call(0, 1, dotColor)
		oldB, _, _ := procSelectObject.Call(hdc, brush)
		oldP, _, _ := procSelectObject.Call(hdc, pen)
		_, _, _ = procEllipse.Call(hdc, uintptr(a.sc(48)), uintptr(rowY+a.sc(6)), uintptr(a.sc(58)), uintptr(rowY+a.sc(16)))
		_, _, _ = procSelectObject.Call(hdc, oldB)
		_, _, _ = procSelectObject.Call(hdc, oldP)
		_, _, _ = procDeleteObject.Call(brush)
		_, _, _ = procDeleteObject.Call(pen)

		a.drawText(
			hdc,
			item.Label,
			rect{Left: a.sc(68), Top: rowY, Right: a.sc(260), Bottom: rowY + a.sc(24)},
			a.fontBold, rgb(226, 232, 240), dtLeft|dtVCenter|dtSingleLine,
		)
		a.drawText(
			hdc,
			item.Detail,
			rect{Left: a.sc(265), Top: rowY, Right: a.sc(676), Bottom: rowY + a.sc(24)},
			a.fontBody, rgb(148, 163, 184), dtLeft|dtVCenter|dtSingleLine,
		)
	}

	// 进度条
	barBg := rect{Left: a.sc(28), Top: a.sc(262), Right: a.sc(692), Bottom: a.sc(274)}
	a.drawRoundRect(hdc, barBg, a.sc(6), rgb(38, 43, 54), rgb(48, 54, 68))
	if progress > 0 {
		if progress > 100 {
			progress = 100
		}
		fillW := int32(int64(barBg.Right-barBg.Left) * int64(progress) / 100)
		if fillW < a.sc(12) {
			fillW = a.sc(12)
		}
		barFill := rect{Left: barBg.Left, Top: barBg.Top, Right: barBg.Left + fillW, Bottom: barBg.Bottom}
		a.drawRoundRect(hdc, barFill, a.sc(6), rgb(20, 115, 230), rgb(59, 130, 246))
	}

	// 日志标题
	a.drawText(
		hdc,
		"配置与检测日志",
		rect{Left: a.sc(28), Top: a.sc(344), Right: a.sc(300), Bottom: a.sc(366)},
		a.fontSub, rgb(148, 163, 184), dtLeft|dtVCenter|dtSingleLine,
	)
}

func (a *setupApp) onDrawButton(dis *drawItemStruct) {
	isPrimary := dis.CtlID == idBtnStart
	disabled := (dis.ItemState & 0x0004) != 0
	pressed := (dis.ItemState & 0x0001) != 0

	var bg, border, fg uintptr
	if isPrimary {
		if disabled {
			bg, border, fg = rgb(34, 52, 82), rgb(44, 68, 108), rgb(148, 163, 184)
		} else if pressed {
			bg, border, fg = rgb(16, 94, 190), rgb(31, 130, 248), rgb(255, 255, 255)
		} else {
			bg, border, fg = rgb(20, 115, 230), rgb(37, 136, 252), rgb(255, 255, 255)
		}
	} else {
		if disabled {
			bg, border, fg = rgb(30, 34, 43), rgb(42, 47, 58), rgb(100, 110, 128)
		} else if pressed {
			bg, border, fg = rgb(52, 58, 74), rgb(75, 85, 104), rgb(240, 244, 250)
		} else {
			bg, border, fg = rgb(40, 45, 56), rgb(58, 66, 82), rgb(226, 232, 240)
		}
	}

	_, _, _ = procFillRect.Call(dis.HDC, uintptr(unsafe.Pointer(&dis.RcItem)), a.brushBg)
	a.drawRoundRect(dis.HDC, dis.RcItem, a.sc(8), bg, border)

	text := "重新检测"
	if isPrimary {
		a.mu.Lock()
		text = a.btnStartText
		a.mu.Unlock()
	}
	a.drawText(dis.HDC, text, dis.RcItem, a.fontBold, fg, dtCenter|dtVCenter|dtSingleLine)
}

func wndProc(hwnd uintptr, uMsg uint32, wParam, lParam uintptr) uintptr {
	switch uMsg {
	case wmCreate:
		// 开启 Windows 10/11 深色标题栏
		dark := int32(1)
		if procDwmSetWindowAttribute.Find() == nil {
			_, _, _ = procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&dark)), 4)
			_, _, _ = procDwmSetWindowAttribute.Call(hwnd, 19, uintptr(unsafe.Pointer(&dark)), 4)
		}
		hInst, _, _ := procGetModuleHandleW.Call(0)
		gApp.btnStart, _, _ = procCreateWindowExW.Call(
			0, uintptr(unsafe.Pointer(u16("BUTTON"))), uintptr(unsafe.Pointer(u16("一键自动配置并启动（推荐）"))),
			wsChild|wsVisible|bsOwnerDraw,
			uintptr(gApp.sc(28)), uintptr(gApp.sc(290)), uintptr(gApp.sc(270)), uintptr(gApp.sc(40)),
			hwnd, idBtnStart, hInst, 0,
		)
		gApp.btnRecheck, _, _ = procCreateWindowExW.Call(
			0, uintptr(unsafe.Pointer(u16("BUTTON"))), uintptr(unsafe.Pointer(u16("重新检测"))),
			wsChild|wsVisible|bsOwnerDraw,
			uintptr(gApp.sc(312)), uintptr(gApp.sc(290)), uintptr(gApp.sc(110)), uintptr(gApp.sc(40)),
			hwnd, idBtnRecheck, hInst, 0,
		)
		gApp.editLog, _, _ = procCreateWindowExW.Call(
			0, uintptr(unsafe.Pointer(u16("EDIT"))), uintptr(unsafe.Pointer(u16(""))),
			wsChild|wsVisible|wsVScroll|wsBorder|esMultiline|esAutoVScroll|esReadOnly,
			uintptr(gApp.sc(28)), uintptr(gApp.sc(370)), uintptr(gApp.sc(664)), uintptr(gApp.sc(138)),
			hwnd, idEditLog, hInst, 0,
		)
		_, _, _ = procSendMessageW.Call(gApp.editLog, wmSetFont, gApp.fontMono, 1)
		return 0

	case wmEraseBkgnd:
		return 1

	case wmPaint:
		gApp.onPaint(hwnd)
		return 0

	case wmDrawItem:
		dis := (*drawItemStruct)(unsafe.Pointer(lParam))
		gApp.onDrawButton(dis)
		return 1

	case wmCtlColorEdit, wmCtlColorStatic:
		if lParam == gApp.editLog {
			_, _, _ = procSetTextColor.Call(wParam, rgb(203, 213, 225))
			_, _, _ = procSetBkColor.Call(wParam, rgb(18, 21, 27))
			return gApp.brushLogBg
		}

	case wmCommand:
		ctlID := uint32(wParam & 0xFFFF)
		if ctlID == idBtnStart {
			gApp.startConfigureOrLaunch()
			return 0
		}
		if ctlID == idBtnRecheck {
			gApp.runEnvironmentCheckAsync()
			return 0
		}

	case wmAppUpdate:
		gApp.flushLogsToEdit()
		gApp.mu.Lock()
		busy := gApp.installing
		startTxt := gApp.btnStartText
		gApp.mu.Unlock()
		if busy {
			_, _, _ = procEnableWindow.Call(gApp.btnStart, 0)
			_, _, _ = procEnableWindow.Call(gApp.btnRecheck, 0)
		} else {
			_, _, _ = procEnableWindow.Call(gApp.btnStart, 1)
			_, _, _ = procEnableWindow.Call(gApp.btnRecheck, 1)
		}
		_, _, _ = procSetWindowTextW.Call(gApp.btnStart, uintptr(unsafe.Pointer(u16(startTxt))))
		_, _, _ = procInvalidateRect.Call(gApp.btnStart, 0, 1)
		_, _, _ = procInvalidateRect.Call(gApp.btnRecheck, 0, 1)
		_, _, _ = procInvalidateRect.Call(hwnd, 0, 1)
		return 0

	case wmAppQuitSoon:
		_, _, _ = procDestroyWindow.Call(hwnd)
		return 0

	case wmClose:
		gApp.mu.Lock()
		if gApp.activeCmd != nil && gApp.activeCmd.Process != nil {
			_ = gApp.activeCmd.Process.Kill()
		}
		gApp.mu.Unlock()
		_, _, _ = procDestroyWindow.Call(hwnd)
		return 0

	case wmDestroy:
		_, _, _ = procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(uMsg), wParam, lParam)
	return ret
}

func init() {
	// 铁律：Win32 窗口创建与消息循环必须始终锁定在同一 OS 线程，防止 Go 调度迁移导致黑屏未响应
	runtime.LockOSThread()
}

func runSetupWindow(exeDir string) {
	runtime.LockOSThread()
	app := &setupApp{
		exeDir:       exeDir,
		headline:     "欢迎使用 LocalGen Studio",
		subline:      "正在检测本机硬件与运行环境...",
		btnStartText: "一键自动配置并启动（推荐）",
	}
	app.initDpi()
	app.initResources()
	gApp = app

	hInst, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	appIcon, _, _ := procLoadIconW.Call(hInst, 1) // ID=1 为 rsrc_windows_amd64.syso 内嵌的高清图标
	className := u16("LocalGenStudioSetupWindow")

	wc := wndClassExW{
		CbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		LpfnWndProc:   syscall.NewCallback(wndProc),
		HInstance:     hInst,
		HIcon:         appIcon,
		HCursor:       cursor,
		HbrBackground: app.brushBg,
		LpszClassName: className,
		HIconSm:       appIcon,
	}
	_, _, _ = procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	winW := app.sc(736)
	winH := app.sc(566)
	scrW, _, _ := procGetSystemMetrics.Call(0)
	scrH, _, _ := procGetSystemMetrics.Call(1)
	posX := (int32(scrW) - winW) / 2
	posY := (int32(scrH) - winH) / 2

	// 先隐藏创建，待 hwnd 赋值完成后再显式 ShowWindow + UpdateWindow 确保首帧完整绘制
	style := uintptr(wsOverlapped | wsCaption | wsSysMenu | wsMinimizeBox)
	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(u16("LocalGen Studio — 环境检测与配置引导"))),
		style,
		uintptr(posX), uintptr(posY), uintptr(winW), uintptr(winH),
		0, 0, hInst, 0,
	)
	if hwnd == 0 {
		showErrorBox("LocalGen Studio", "无法创建引导窗口。")
		os.Exit(1)
	}
	app.hwnd = hwnd
	_, _, _ = procShowWindow.Call(hwnd, swShow)
	_, _, _ = procUpdateWindow.Call(hwnd)

	app.runEnvironmentCheckAsync()

	var m msg
	for {
		r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			break
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func hasFlag(flag string) bool {
	for _, a := range os.Args[1:] {
		if strings.EqualFold(a, flag) {
			return true
		}
	}
	return false
}

func main() {
	exePath, err := os.Executable()
	if err != nil {
		showErrorBox("LocalGen Studio 启动失败", fmt.Sprintf("无法定位程序路径：%v", err))
		os.Exit(1)
	}
	exeDir := filepath.Dir(exePath)

	pkgDir := filepath.Join(exeDir, "localgen_studio")
	if !dirExists(pkgDir) {
		showErrorBox(
			"LocalGen Studio 目录不完整",
			"未在当前目录找到 localgen_studio 文件夹。\n\n"+
				"请保持 LocalGenStudio.exe 放在完整的 win-app 目录内运行；\n"+
				"如需放到桌面启动，请右键 LocalGenStudio.exe 选择「创建快捷方式」。",
		)
		os.Exit(1)
	}

	forceSetup := hasFlag("--setup")
	venvPy := filepath.Join(exeDir, ".venv", "Scripts", "python.exe")

	// 老用户快速通道：轻量桌面环境已齐全，直接 1 秒无黑框拉起主应用
	if !forceSetup && fileExists(venvPy) && hasLightweightGuiDeps(venvPy, exeDir) {
		if _, err := launchDesktopApp(exeDir, os.Args[1:]); err != nil {
			showErrorBox("LocalGen Studio 启动失败", fmt.Sprintf("启动桌面界面失败：%v", err))
			os.Exit(1)
		}
		return
	}

	// 新用户零环境通道：0.05 秒直接弹出原生深色图形界面，展示环境体检并支持界面内一键静默配置
	runSetupWindow(exeDir)
}
