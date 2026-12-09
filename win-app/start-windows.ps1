<#
.SYNOPSIS
    LocalGen Studio for Windows 极速启动器（先开桌面应用，再按需在界面内补全 AI 环境）
    - 默认模式：仅检查/配置 Python 3.12 与轻量桌面依赖 (requirements-gui.txt)，秒开 LocalGen Studio 界面；
      进入应用后自动检测 PyTorch CUDA / Diffusers 等 AI 推理环境，如有缺失在界面内一键测速国内源补全。
    - -FullSetup 模式：一次性补齐完整 GUI + AI 推理环境（供 build-windows-exe.bat 打包独立 .exe 使用）。
#>
param(
    [switch]$SetupOnly,
    [switch]$FullSetup,
    [switch]$IncludeBuildTools
)

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
$env:PIP_DISABLE_PIP_VERSION_CHECK = "1"

$WinAppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $WinAppDir

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  LocalGen Studio for Windows (极速启动 · 应用内按需补全)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

$VenvDir = Join-Path $WinAppDir ".venv"
$VenvPy = Join-Path $VenvDir "Scripts\python.exe"
$VenvPyW = Join-Path $VenvDir "Scripts\pythonw.exe"
$LocalToolsDir = Join-Path $WinAppDir ".tools"

function Measure-MirrorLatency {
    param([string]$Url, [int]$TimeoutMs = 3500)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $req = [System.Net.HttpWebRequest]::Create($Url)
        $req.Method = "HEAD"
        $req.Timeout = $TimeoutMs
        $req.ReadWriteTimeout = $TimeoutMs
        $req.UserAgent = "LocalGenStudio-Probe/1.0"
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $resp.Close()
        $sw.Stop()
        if ($code -ge 200 -and $code -lt 400) {
            return [int]$sw.ElapsedMilliseconds
        }
    } catch {
        try {
            $sw.Restart()
            $req = [System.Net.HttpWebRequest]::Create($Url)
            $req.Method = "GET"
            $req.Timeout = $TimeoutMs
            $req.ReadWriteTimeout = $TimeoutMs
            $req.UserAgent = "LocalGenStudio-Probe/1.0"
            $resp = $req.GetResponse()
            $code = [int]$resp.StatusCode
            $resp.Close()
            $sw.Stop()
            if ($code -ge 200 -and $code -lt 400) {
                return [int]$sw.ElapsedMilliseconds
            }
        } catch {}
    }
    return 999999
}

function Rank-Mirrors {
    param([array]$MirrorList, [string]$Title)
    Write-Host "[节点检测] 正在测速 $Title 镜像节点，自动优先最快国内源..." -ForegroundColor Cyan
    $scored = @()
    foreach ($m in $MirrorList) {
        $probeUrl = if ($m.Probe) { $m.Probe } else { $m.Url }
        $ms = Measure-MirrorLatency -Url $probeUrl -TimeoutMs 3500
        if ($ms -lt 999999) {
            Write-Host ("      [可用] {0,-14} : {1,4} ms  ({2})" -f $m.Name, $ms, $m.Url) -ForegroundColor Gray
        } else {
            Write-Host ("      [较慢] {0,-14} : 超时/不可达 ({1})" -f $m.Name, $m.Url) -ForegroundColor DarkGray
        }
        $scored += [PSCustomObject]@{
            Name = $m.Name
            Url  = $m.Url
            Ms   = $ms
        }
    }
    $sorted = $scored | Sort-Object -Property Ms
    $best = $sorted | Select-Object -First 1
    if ($best.Ms -lt 999999) {
        Write-Host ("      ==> 已优选最快节点: {0} ({1} ms)" -f $best.Name, $best.Ms) -ForegroundColor Green
    } else {
        Write-Host "      ==> 测速全部超时，将按默认国内源顺序依次尝试。" -ForegroundColor Yellow
    }
    return $sorted
}

function Test-RealPython {
    param([string]$ExePath, [string[]]$ExtraArgs = @())
    if (-not $ExePath) { return $null }
    if ($ExePath -like "*WindowsApps*") { return $null }
    if (-not (Test-Path $ExePath) -and -not (Get-Command $ExePath -ErrorAction SilentlyContinue)) {
        return $null
    }
    try {
        $ver = & $ExePath @ExtraArgs -c "import sys, venv; print(f'{sys.version_info[0]}.{sys.version_info[1]}')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $ver) {
            $verStr = ($ver | Select-Object -First 1).Trim()
            if ($verStr -match '^3\.(10|11|12)$') {
                $realExe = & $ExePath @ExtraArgs -c "import sys; print(sys.executable)" 2>$null
                if ($LASTEXITCODE -eq 0 -and $realExe) {
                    return @{
                        Exe = ($realExe | Select-Object -First 1).Trim()
                        Version = $verStr
                    }
                }
            }
        }
    } catch {}
    return $null
}

function Find-SystemPython {
    $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($pyLauncher) {
        foreach ($v in @("-3.12", "-3.11", "-3.10")) {
            $found = Test-RealPython -ExePath $pyLauncher.Source -ExtraArgs @($v)
            if ($found) { return $found }
        }
    }

    $cmds = Get-Command python -All -ErrorAction SilentlyContinue
    foreach ($c in $cmds) {
        $found = Test-RealPython -ExePath $c.Source
        if ($found) { return $found }
    }

    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe",
        "C:\Python312\python.exe",
        "C:\Python311\python.exe",
        "C:\Python310\python.exe",
        "$env:ProgramFiles\Python312\python.exe",
        "$env:ProgramFiles\Python311\python.exe"
    )
    foreach ($p in $candidates) {
        $found = Test-RealPython -ExePath $p
        if ($found) { return $found }
    }
    return $null
}

function Find-UvExe {
    $candidates = @(
        (Join-Path $LocalToolsDir "uv\uv.exe"),
        "$env:USERPROFILE\.local\bin\uv.exe",
        "$env:USERPROFILE\.cargo\bin\uv.exe"
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    $cmd = Get-Command uv -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Ensure-UvInstalled {
    $existing = Find-UvExe
    if ($existing) { return $existing }

    Write-Host "[自动配置] 正在尝试获取轻量级高速环境工具 uv..." -ForegroundColor Yellow
    $uvDir = Join-Path $LocalToolsDir "uv"
    New-Item -ItemType Directory -Force -Path $uvDir | Out-Null

    try {
        $env:UV_INSTALL_DIR = $uvDir
        $env:UV_NO_MODIFY_PATH = "1"
        Invoke-RestMethod -Uri "https://astral.sh/uv/install.ps1" -TimeoutSec 15 -ErrorAction Stop | Invoke-Expression
        $found = Find-UvExe
        if ($found) { return $found }
    } catch {
        Write-Host "      uv 官方脚本下载受限，切换备用方式..." -ForegroundColor DarkYellow
    }

    if (Get-Command winget -ErrorAction SilentlyContinue) {
        try {
            & winget install -e --id astral-sh.uv --silent --accept-package-agreements --accept-source-agreements
            $found = Find-UvExe
            if ($found) { return $found }
        } catch {}
    }

    return $null
}

function Ensure-PythonInstalled {
    $pyInfo = Find-SystemPython
    if ($pyInfo) { return $pyInfo }

    Write-Host "[自动配置] 未检测到可用的 Python 3.10~3.12（已跳过 Windows 商店占位符），开始自动安装 Python 3.12..." -ForegroundColor Yellow

    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host "      正在通过 winget 自动安装 Python 3.12，请稍候..." -ForegroundColor Cyan
        try {
            & winget install -e --id Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
            Start-Sleep -Seconds 2
            $pyInfo = Find-SystemPython
            if ($pyInfo) { return $pyInfo }
        } catch {
            Write-Host "      winget 安装未成功，切换国内直连安装包..." -ForegroundColor DarkYellow
        }
    }

    $installerPath = Join-Path $env:TEMP "python-3.12.8-amd64.exe"
    $urls = @(
        "https://registry.npmmirror.com/-/binary/python/3.12.8/python-3.12.8-amd64.exe",
        "https://mirrors.huaweicloud.com/python/3.12.8/python-3.12.8-amd64.exe",
        "https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe"
    )
    $downloaded = $false
    foreach ($u in $urls) {
        try {
            Write-Host "      正在下载 Python 3.12.8 安装包: $u" -ForegroundColor Cyan
            Invoke-WebRequest -Uri $u -OutFile $installerPath -UseBasicParsing -TimeoutSec 60 -ErrorAction Stop
            if ((Test-Path $installerPath) -and ((Get-Item $installerPath).Length -gt 15MB)) {
                $downloaded = $true
                break
            }
        } catch {
            Write-Host "      当前镜像不可达，尝试下一个地址..." -ForegroundColor DarkYellow
        }
    }

    if (-not $downloaded) {
        throw "自动下载 Python 3.12 失败，请检查网络连接，或手动安装 Python 3.12 后重试。"
    }

    Write-Host "      正在静默安装 Python 3.12.8（免人工点击，约 20~60 秒）..." -ForegroundColor Cyan
    $proc = Start-Process -FilePath $installerPath -ArgumentList "/quiet", "InstallAllUsers=0", "PrependPath=1", "Include_test=0", "Include_pip=1" -Wait -PassThru
    if ($proc.ExitCode -ne 0) {
        throw "Python 3.12 自动安装器返回错误码 $($proc.ExitCode)。"
    }

    $pyInfo = Find-SystemPython
    if (-not $pyInfo) {
        throw "Python 3.12 安装完成后未在默认目录检测到，请关闭窗口后重新双击 start-windows.bat。"
    }
    return $pyInfo
}

function Get-RankedPyPiMirrors {
    $PyPiCandidates = @(
        @{ Name = "清华大学 TUNA"; Url = "https://pypi.tuna.tsinghua.edu.cn/simple";      Probe = "https://pypi.tuna.tsinghua.edu.cn/simple/pip/" },
        @{ Name = "阿里云镜像";    Url = "https://mirrors.aliyun.com/pypi/simple";       Probe = "https://mirrors.aliyun.com/pypi/simple/pip/" },
        @{ Name = "腾讯云镜像";    Url = "https://mirrors.cloud.tencent.com/pypi/simple"; Probe = "https://mirrors.cloud.tencent.com/pypi/simple/pip/" },
        @{ Name = "中科大 USTC";   Url = "https://pypi.mirrors.ustc.edu.cn/simple";      Probe = "https://pypi.mirrors.ustc.edu.cn/simple/pip/" },
        @{ Name = "PyPI 官方源";   Url = "https://pypi.org/simple";                      Probe = "https://pypi.org/simple/pip/" }
    )
    $RankedPyPi = Rank-Mirrors -MirrorList $PyPiCandidates -Title "PyPI 依赖"
    return @($RankedPyPi | ForEach-Object { $_.Url })
}

# ============================================================
# 步骤 1：检查/自动修复 .venv 基础 Python 3.12 环境
# ============================================================
$VenvHealthy = $false
if (Test-Path $VenvPy) {
    try {
        & $VenvPy -c "import sys; assert sys.version_info[:2] in [(3,10),(3,11),(3,12)]" 2>$null
        if ($LASTEXITCODE -eq 0) { $VenvHealthy = $true }
    } catch {}
}

$UvExe = Find-UvExe

if (-not $VenvHealthy) {
    if (Test-Path $VenvDir) {
        Write-Host "[1/2] 检测到残缺旧 .venv，正在自动清理重建..." -ForegroundColor Yellow
        Remove-Item -Recurse -Force $VenvDir
    } else {
        Write-Host "[1/2] 首次启动，正在自动准备基础 Python 3.12 环境..." -ForegroundColor Green
    }

    $pyInfo = Find-SystemPython
    if ($pyInfo) {
        Write-Host "      已检测到本机 Python $($pyInfo.Version): $($pyInfo.Exe)" -ForegroundColor Cyan
        & $pyInfo.Exe -m venv $VenvDir
    } else {
        $UvExe = Ensure-UvInstalled
        if ($UvExe) {
            Write-Host "      正在使用 uv 自动拉取独立 Python 3.12 并创建 .venv..." -ForegroundColor Cyan
            & $UvExe venv --python 3.12 --seed $VenvDir
        }
        if (-not (Test-Path $VenvPy)) {
            $pyInfo = Ensure-PythonInstalled
            Write-Host "      已自动安装 Python $($pyInfo.Version): $($pyInfo.Exe)" -ForegroundColor Green
            & $pyInfo.Exe -m venv $VenvDir
        }
    }

    if (-not (Test-Path $VenvPy)) {
        throw "自动创建虚拟环境失败，请截图上方输出反馈排查。"
    }
} else {
    Write-Host "[1/2] 基础虚拟环境 .venv 检查通过。" -ForegroundColor Green
}

# ============================================================
# 步骤 2：仅安装轻量桌面界面骨架 (requirements-gui.txt)，先秒开应用！
# ============================================================
$PipMirrors = $null
$NeedGuiDeps = $false
try {
    & $VenvPy -c "import PySide6, fastapi, uvicorn, python_multipart, PIL, numpy, psutil" 2>$null
    if ($LASTEXITCODE -ne 0) { $NeedGuiDeps = $true }
} catch {
    $NeedGuiDeps = $true
}

if ($NeedGuiDeps) {
    Write-Host "[2/2] 正在安装轻量桌面界面依赖（约 80 MB，完成后立刻打开应用）..." -ForegroundColor Green
    $PipMirrors = Get-RankedPyPiMirrors

    if (-not $UvExe) {
        & $VenvPy -m pip install --upgrade pip -i $PipMirrors[0] 2>$null
    }

    $GuiReqFile = Join-Path $WinAppDir "requirements-gui.txt"
    $GuiOk = $false
    foreach ($mirror in $PipMirrors) {
        if ($UvExe) {
            & $UvExe pip install --python $VenvPy -r $GuiReqFile --index-url $mirror
        } else {
            & $VenvPy -m pip install -r $GuiReqFile -i $mirror
        }
        if ($LASTEXITCODE -eq 0) { $GuiOk = $true; break }
        Write-Host "      镜像 $mirror 安装受阻，自动切换下一个国内源..." -ForegroundColor DarkYellow
    }
    if (-not $GuiOk) {
        throw "安装轻量界面依赖失败，请检查网络连接后重试。"
    }
    Write-Host "      桌面界面依赖就绪！（AI 推理依赖可在应用内按需一键补全）" -ForegroundColor Green
} else {
    Write-Host "[2/2] 桌面界面依赖已就绪，准备启动窗口..." -ForegroundColor Green
}

# ============================================================
# 可选：-FullSetup 模式（仅打包独立 .exe 时在启动前一次性补齐 AI 推理环境）
# ============================================================
if ($FullSetup) {
    $NeedAiDeps = $false
    try {
        & $VenvPy -c "import cv2, torch, torchvision, diffusers, transformers, accelerate, safetensors" 2>$null
        if ($LASTEXITCODE -ne 0) { $NeedAiDeps = $true }
    } catch {
        $NeedAiDeps = $true
    }

    if ($NeedAiDeps) {
        if (-not $PipMirrors) { $PipMirrors = Get-RankedPyPiMirrors }
        $HasNvidia = $null -ne (Get-Command nvidia-smi -ErrorAction SilentlyContinue)
        if ($HasNvidia) {
            $TorchCandidates = @(
                @{ Name = "南京大学 CUDA源";  Url = "https://mirror.nju.edu.cn/pytorch/whl/cu124";     Probe = "https://mirror.nju.edu.cn/pytorch/whl/cu124/torch/" },
                @{ Name = "阿里云 CUDA源";    Url = "https://mirrors.aliyun.com/pytorch-wheels/cu124"; Probe = "https://mirrors.aliyun.com/pytorch-wheels/cu124/" },
                @{ Name = "PyTorch 官方CUDA"; Url = "https://download.pytorch.org/whl/cu124";         Probe = "https://download.pytorch.org/whl/cu124/torch/" }
            )
            $RankedTorch = Rank-Mirrors -MirrorList $TorchCandidates -Title "PyTorch CUDA 12.4"
        } else {
            $TorchCandidates = @(
                @{ Name = "南京大学 CPU源";  Url = "https://mirror.nju.edu.cn/pytorch/whl/cpu";        Probe = "https://mirror.nju.edu.cn/pytorch/whl/cpu/torch/" },
                @{ Name = "PyTorch 官方CPU"; Url = "https://download.pytorch.org/whl/cpu";             Probe = "https://download.pytorch.org/whl/cpu/torch/" }
            )
            $RankedTorch = Rank-Mirrors -MirrorList $TorchCandidates -Title "PyTorch CPU"
        }
        $TorchMirrors = @($RankedTorch | ForEach-Object { $_.Url })
        $TorchIndex = $TorchMirrors[0]

        $HasTorch = $false
        try {
            if ($HasNvidia) {
                & $VenvPy -c "import torch, torchvision; assert '+cu' in torch.__version__ or torch.cuda.is_available()" 2>$null
            } else {
                & $VenvPy -c "import torch, torchvision" 2>$null
            }
            if ($LASTEXITCODE -eq 0) { $HasTorch = $true }
        } catch {}

        if (-not $HasTorch) {
            Write-Host "[全量配置] 正在安装 PyTorch + TorchVision..." -ForegroundColor Cyan
            $TorchOk = $false
            foreach ($tUrl in $TorchMirrors) {
                if ($UvExe) {
                    & $UvExe pip install --python $VenvPy torch torchvision --index-url $tUrl
                } else {
                    & $VenvPy -m pip install torch torchvision --index-url $tUrl
                }
                if ($LASTEXITCODE -eq 0) { $TorchOk = $true; $TorchIndex = $tUrl; break }
            }
            if (-not $TorchOk) { throw "安装 PyTorch 失败。" }
        }

        $ConstraintFile = Join-Path $env:TEMP "localgen_torch_constraints.txt"
        & $VenvPy -c "import torch, torchvision; print(f'torch=={torch.__version__}\ntorchvision=={torchvision.__version__}')" | Out-File -FilePath $ConstraintFile -Encoding ascii

        Write-Host "[全量配置] 正在安装 AI 推理依赖 (requirements-ai.txt)..." -ForegroundColor Cyan
        $AiReqFile = Join-Path $WinAppDir "requirements-ai.txt"
        $AiOk = $false
        foreach ($mirror in $PipMirrors) {
            if ($UvExe) {
                & $UvExe pip install --python $VenvPy -r $AiReqFile -c $ConstraintFile --index-url $mirror --extra-index-url $TorchIndex --index-strategy unsafe-best-match
            } else {
                & $VenvPy -m pip install -r $AiReqFile -c $ConstraintFile -i $mirror --extra-index-url $TorchIndex
            }
            if ($LASTEXITCODE -eq 0) { $AiOk = $true; break }
        }
        if (-not $AiOk) { throw "安装 AI 推理依赖失败。" }
    }
}

if ($IncludeBuildTools) {
    $HasPyInstaller = $false
    try {
        & $VenvPy -c "import PyInstaller" 2>$null
        if ($LASTEXITCODE -eq 0) { $HasPyInstaller = $true }
    } catch {}
    if (-not $HasPyInstaller) {
        if (-not $PipMirrors) { $PipMirrors = Get-RankedPyPiMirrors }
        Write-Host "[打包工具] 正在安装 PyInstaller..." -ForegroundColor Cyan
        $PiOk = $false
        foreach ($m in $PipMirrors) {
            if ($UvExe) {
                & $UvExe pip install --python $VenvPy pyinstaller --index-url $m
            } else {
                & $VenvPy -m pip install pyinstaller -i $m
            }
            if ($LASTEXITCODE -eq 0) { $PiOk = $true; break }
        }
        if (-not $PiOk) { throw "安装 PyInstaller 失败。" }
    }
}

if ($SetupOnly) {
    Write-Host "[完成] 环境初始化已完成（SetupOnly 模式）。" -ForegroundColor Green
    exit 0
}

Write-Host ""
Write-Host "正在打开 LocalGen Studio 桌面窗口（进入后自动检测并提示补全 AI 推理环境）..." -ForegroundColor Cyan
$Launcher = if (Test-Path $VenvPyW) { $VenvPyW } else { $VenvPy }
Start-Process -FilePath $Launcher -ArgumentList "-m", "localgen_studio" -WorkingDirectory $WinAppDir
