<#
.SYNOPSIS
    一键安装 Photoshop UXP 插件（AI 创成式生成）到 Windows 用户目录（无需管理员权限）
#>
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
$DistDir = Join-Path $ProjectRoot "dist"
$PluginFolderName = "com.threepoint.ps.ai.genfill_1.0.0"
$TargetBase = Join-Path $env:APPDATA "Adobe\UXP\Plugins\External"
$TargetDir = Join-Path $TargetBase $PluginFolderName

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Photoshop AI 创成式生成插件 - Windows 一键安装" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

if (-not (Test-Path (Join-Path $DistDir "manifest.json"))) {
    Write-Host "[1/3] 未检测到 dist 构建产物，尝试自动构建..." -ForegroundColor Yellow
    Push-Location $ProjectRoot
    try {
        npm install
        npm run build
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $DistDir "manifest.json"))) {
    throw "未找到 $DistDir\manifest.json，请先安装 Node.js 并在项目根目录执行 npm run build。"
}

Write-Host "[2/3] 正在写入用户 UXP 插件目录: $TargetDir" -ForegroundColor Green
New-Item -ItemType Directory -Force -Path $TargetBase | Out-Null
if (Test-Path $TargetDir) {
    Remove-Item -Recurse -Force $TargetDir
}
Copy-Item -Recurse -Force $DistDir $TargetDir

Write-Host "[3/3] 安装完成！" -ForegroundColor Green
Write-Host ""
Write-Host "请完全退出并重新启动 Adobe Photoshop 2024/2025/2026，" -ForegroundColor White
Write-Host "然后在顶部菜单「增效工具 -> AI 创成式生成」中打开插件面板。" -ForegroundColor White
Write-Host ""
Write-Host "如需配合本地显卡免费修图，请启动 win-app\start-windows.bat（或 LocalGenStudio.exe）。" -ForegroundColor Cyan
