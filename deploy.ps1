<#
.SYNOPSIS
    TrioDock 一键打包并部署至 D:\TrioDock
#>
[CmdletBinding()]
param(
    [string]$TargetDir = "D:\TrioDock",
    [switch]$LaunchAfterDeploy
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "   TrioDock 一键打包部署工具" -ForegroundColor Cyan
Write-Host "   源码根目录: $scriptDir" -ForegroundColor Gray
Write-Host "   目标部署目录: $TargetDir" -ForegroundColor Gray
Write-Host "========================================" -ForegroundColor Cyan

# 1. 检查是否存在正在运行的实例占用
$runningProcesses = Get-Process -ErrorAction SilentlyContinue | Where-Object { 
    $_.Path -like "$TargetDir*" -or ($_.ProcessName -match "electron|triodock" -and $_.Path -like "*TrioDock*")
}
if ($runningProcesses) {
    Write-Warning "检测到目标目录有正在运行的 TrioDock 进程 (PID: $($runningProcesses.Id -join ', '))。"
    Write-Host "正在关闭旧进程以释放文件锁..." -ForegroundColor Yellow
    $runningProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

# 2. 执行打包命令
Set-Location -Path $scriptDir
Write-Host "[1/3] 开始构建前端与便携包 (npm run package:portable)..." -ForegroundColor Green
$packageProcess = Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run package:portable" -WorkingDirectory $scriptDir -Wait -PassThru -NoNewWindow
if ($packageProcess.ExitCode -ne 0) {
    Write-Error "打包失败，npm run package:portable 退出码: $($packageProcess.ExitCode)"
    exit $packageProcess.ExitCode
}

# 3. 验证打包产物
$sourceBundle = Join-Path $scriptDir "release\TrioDock-portable"
if (-not (Test-Path (Join-Path $sourceBundle "TrioDock.cmd"))) {
    Write-Error "未找到打包产物: $sourceBundle"
    exit 1
}

# 4. 同步至目标目录 D:\TrioDock
Write-Host "[2/3] 正在同步产物至 $TargetDir..." -ForegroundColor Green
if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

$roboOutput = robocopy "$sourceBundle" "$TargetDir" /MIR /R:2 /W:2 /NP /NFL /NDL
if ($LASTEXITCODE -gt 7) {
    Write-Error "同步至目标目录失败，Robocopy 退出码: $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "[3/3] 部署成功！" -ForegroundColor Cyan
Write-Host "----------------------------------------" -ForegroundColor Cyan
Write-Host "启动方式: 双击运行 $TargetDir\TrioDock.cmd" -ForegroundColor Yellow

if ($LaunchAfterDeploy) {
    Write-Host "正在启动 TrioDock..." -ForegroundColor Green
    Start-Process -FilePath "$TargetDir\TrioDock.cmd"
}
