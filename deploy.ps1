<#
.SYNOPSIS
    TrioDock 安全打包部署工具（先构建验证、运行中任务检查、平滑退出、保留回退版本）
#>
[CmdletBinding()]
param(
    [string]$TargetDir = "D:\TrioDock",
    [switch]$LaunchAfterDeploy,
    [switch]$Force,
    [switch]$Rollback
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$backupDir = "$TargetDir.bak"

function Get-TrioDockProcesses {
    param([string]$Dir)
    Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -like "$Dir*" -or ($_.ProcessName -match "electron|triodock" -and $_.Path -like "*TrioDock*")
    }
}

function Test-ActiveJobs {
    $dbPath = Join-Path $env:APPDATA "TrioDock\triodock.sqlite"
    if (-not (Test-Path $dbPath)) { return 0 }
    try {
        $js = @"
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[1], { readOnly: true });
const rows = db.prepare('SELECT id, body FROM jobs').all();
const active = rows.filter(r => {
  try { return ['queued','running','stopping','approval','permission','gate','manual'].includes(JSON.parse(r.body).state); }
  catch { return false; }
});
console.log(active.length);
"@
        $out = $js | node --input-type=module $dbPath 2>$null
        if ($LASTEXITCODE -eq 0 -and $out -match '^\d+$') {
            return [int]$out
        }
    } catch { }
    return 0
}

function Stop-TrioDockGracefully {
    param([string]$Dir)
    $procs = Get-TrioDockProcesses -Dir $Dir
    if (-not $procs) { return }
    Write-Host "检测到正在运行的 TrioDock (PID: $($procs.Id -join ', '))，尝试正常退出..." -ForegroundColor Yellow
    foreach ($p in $procs) {
        try { [void]$p.CloseMainWindow() } catch { }
    }
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 500
        if (-not (Get-TrioDockProcesses -Dir $Dir)) {
            Write-Host "旧进程已正常退出。" -ForegroundColor Gray
            return
        }
    }
    $remaining = Get-TrioDockProcesses -Dir $Dir
    if ($remaining) {
        Write-Warning "超时未退出，正在强制结束剩余进程 (PID: $($remaining.Id -join ', '))..."
        $remaining | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
    }
}

function Start-TrioDockDetached {
    param([string]$Dir)
    $exe = Join-Path $Dir "TrioDock.exe"
    if (Test-Path $exe) {
        $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "`"$exe`""
            CurrentDirectory = $Dir
        }
        Write-Host "已启动 TrioDock (PID: $($res.ProcessId))" -ForegroundColor Green
    } elseif (Test-Path (Join-Path $Dir "TrioDock.cmd")) {
        Start-Process -FilePath (Join-Path $Dir "TrioDock.cmd")
    }
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "   TrioDock 安全打包部署工具" -ForegroundColor Cyan
Write-Host "   源码根目录: $scriptDir" -ForegroundColor Gray
Write-Host "   目标部署目录: $TargetDir" -ForegroundColor Gray
Write-Host "   回退备份目录: $backupDir" -ForegroundColor Gray
Write-Host "========================================" -ForegroundColor Cyan

if ($Rollback) {
    if (-not (Test-Path $backupDir)) {
        Write-Error "未找到可回退的备份目录: $backupDir"
        exit 1
    }
    $activeCount = Test-ActiveJobs
    if ($activeCount -gt 0 -and -not $Force) {
        Write-Error "检测到 $activeCount 个活跃任务，已中止回退。请等待任务结束，或加 -Force 强制回退。"
        exit 1
    }
    Stop-TrioDockGracefully -Dir $TargetDir
    Write-Host "正在从 $backupDir 回退到 $TargetDir..." -ForegroundColor Yellow
    robocopy "$backupDir" "$TargetDir" /MIR /R:2 /W:2 /NP /NFL /NDL | Out-Null
    if ($LASTEXITCODE -gt 7) {
        Write-Error "回退失败，Robocopy 退出码: $LASTEXITCODE"
        exit $LASTEXITCODE
    }
    Write-Host "回退完成！" -ForegroundColor Green
    if ($LaunchAfterDeploy) { Start-TrioDockDetached -Dir $TargetDir }
    exit 0
}

# 1. 先构建并校验新包（失败时绝不中断正在运行的旧实例）
Set-Location -Path $scriptDir
Write-Host "[1/5] 开始构建前端与便携包 (npm run package:portable)..." -ForegroundColor Green
$packageProcess = Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run package:portable" -WorkingDirectory $scriptDir -Wait -PassThru -NoNewWindow
if ($packageProcess.ExitCode -ne 0) {
    Write-Error "打包失败，已保留当前运行中的 TrioDock 未做任何中断。退出码: $($packageProcess.ExitCode)"
    exit $packageProcess.ExitCode
}

$sourceBundle = Join-Path $scriptDir "release\TrioDock-portable"
if (-not (Test-Path (Join-Path $sourceBundle "TrioDock.cmd")) -or -not (Test-Path (Join-Path $sourceBundle "TrioDock.exe"))) {
    Write-Error "打包产物不完整（缺少 TrioDock.cmd 或 TrioDock.exe）: $sourceBundle"
    exit 1
}

# 2. 切换前检查活跃任务
Write-Host "[2/5] 检查运行中任务..." -ForegroundColor Green
$activeCount = Test-ActiveJobs
if ($activeCount -gt 0 -and -not $Force) {
    Write-Warning "检测到 $activeCount 个正在运行或排队的任务！"
    Write-Error "已中止切换以保护运行中的任务；请在任务完成后重试，或传 -Force 强制切换。"
    exit 1
}

# 3. 平滑关闭旧进程
Write-Host "[3/5] 准备切换版本..." -ForegroundColor Green
Stop-TrioDockGracefully -Dir $TargetDir

# 4. 备份上一个可运行版本供一键回退
if (Test-Path $TargetDir) {
    Write-Host "[4/5] 备份当前版本至 $backupDir（支持 -Rollback 一键回退）..." -ForegroundColor Green
    robocopy "$TargetDir" "$backupDir" /MIR /R:2 /W:2 /NP /NFL /NDL | Out-Null
    if ($LASTEXITCODE -gt 7) {
        Write-Error "备份旧版本失败，已中止覆盖。Robocopy 退出码: $LASTEXITCODE"
        exit $LASTEXITCODE
    }
}

# 5. 同步新包（失败时自动从备份回滚）
Write-Host "[5/5] 正在同步新版本至 $TargetDir..." -ForegroundColor Green
if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}
robocopy "$sourceBundle" "$TargetDir" /MIR /R:2 /W:2 /NP /NFL /NDL | Out-Null
if ($LASTEXITCODE -gt 7) {
    Write-Warning "同步失败 (Robocopy: $LASTEXITCODE)，正在自动回滚至 $backupDir..."
    if (Test-Path $backupDir) {
        robocopy "$backupDir" "$TargetDir" /MIR /R:2 /W:2 /NP /NFL /NDL | Out-Null
    }
    exit 1
}

Write-Host "部署成功！若需回退可执行: .\deploy.ps1 -Rollback" -ForegroundColor Cyan
if ($LaunchAfterDeploy) {
    Start-TrioDockDetached -Dir $TargetDir
}
