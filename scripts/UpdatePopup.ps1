#Requires -Version 5.1
<#
.SYNOPSIS
  Native dark-slate desktop toast notification popup for AgentLingua GitHub updates.
.DESCRIPTION
  Displays a non-focus-stealing bottom-right notification card matching AgentLingua's
  dark-slate & teal visual palette when a new release or commit is available on GitHub.
  Supports:
    - Simple one-click Update button (runs safe fast-forward `node src/cli.mjs update` asynchronously,
      or opens GitHub Releases for non-git installs)
    - What's new button (opens strictly validated https://github.com/<owner>/<repo>/... URL)
    - Skip button (persists skippedId via running daemon or update-state.json)
    - Auto-dismiss with hover-pause progress bar & single-instance mutex
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$PayloadFile,
    [int]$TimeoutSeconds = 22
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $PayloadFile)) {
    exit 0
}

$rawJson = [System.IO.File]::ReadAllText($PayloadFile, [System.Text.Encoding]::UTF8)
if ([string]::IsNullOrWhiteSpace($rawJson)) {
    exit 0
}
$payload = $rawJson | ConvertFrom-Json

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\AgentLingua_UpdatePopup_v1', [ref]$createdNew)
if (-not $createdNew) {
    try { $mutex.Dispose() } catch {}
    exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

$nativeCode = @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class AgentLinguaUpdatePopupNative {
    public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    public const int DWMWCP_ROUND = 2;

    [DllImport("dwmapi.dll", PreserveSig = true)]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();
}

public class AgentLinguaToastForm : Form {
    protected override bool ShowWithoutActivation {
        get { return true; }
    }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            cp.ExStyle |= 0x00000008; // WS_EX_TOPMOST
            cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW
            return cp;
        }
    }
}
"@

if (-not ('AgentLinguaToastForm' -as [type])) {
    Add-Type -TypeDefinition $nativeCode -ReferencedAssemblies System.Windows.Forms
}

try { [void][AgentLinguaUpdatePopupNative]::SetProcessDPIAware() } catch {}

function Test-SafeGithubUrl {
    param([string]$Url)
    if ([string]::IsNullOrWhiteSpace($Url)) { return $false }
    return ($Url -match '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(/[A-Za-z0-9_./~:@!$&''()*+,;=%#?-]*)?$')
}

function Invoke-PersistSkip {
    param(
        [string]$DataDir,
        [string]$UpdateId,
        [bool]$IsPreview
    )
    if ($IsPreview -or [string]::IsNullOrWhiteSpace($DataDir) -or [string]::IsNullOrWhiteSpace($UpdateId)) {
        return
    }

    $notifiedDaemon = $false
    try {
        $gwPath = Join-Path $DataDir 'gateway.json'
        if (Test-Path -LiteralPath $gwPath) {
            $gw = ([System.IO.File]::ReadAllText($gwPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
            if ($gw.port -and $gw.adminToken) {
                $http = New-Object System.Net.Http.HttpClient
                $http.Timeout = [TimeSpan]::FromSeconds(2)
                try {
                    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, "http://127.0.0.1:$($gw.port)/api/bridge/action")
                    $req.Headers.TryAddWithoutValidation('x-tra-bridge-token', [string]$gw.adminToken) | Out-Null
                    $bodyJson = @{ action = 'dismissUpdate'; payload = @{ updateId = $UpdateId; permanent = $true } } | ConvertTo-Json -Compress
                    $req.Content = New-Object System.Net.Http.StringContent($bodyJson, [System.Text.Encoding]::UTF8, 'application/json')
                    $resp = $http.SendAsync($req).GetAwaiter().GetResult()
                    if ($resp.IsSuccessStatusCode) { $notifiedDaemon = $true }
                } finally {
                    $http.Dispose()
                }
            }
        }
    } catch {}

    if (-not $notifiedDaemon) {
        try {
            $statePath = Join-Path $DataDir 'update-state.json'
            $obj = @{}
            if (Test-Path -LiteralPath $statePath) {
                $raw = [System.IO.File]::ReadAllText($statePath, [System.Text.Encoding]::UTF8)
                $parsed = $raw | ConvertFrom-Json
                foreach ($prop in $parsed.PSObject.Properties) {
                    $obj[$prop.Name] = $prop.Value
                }
            }
            $obj['skippedId'] = $UpdateId
            $obj['notifiedId'] = $UpdateId
            $obj['notifiedAt'] = [DateTime]::UtcNow.ToString('o')
            $tmpPath = "$statePath.tmp.$PID"
            $outJson = ($obj | ConvertTo-Json -Depth 6)
            [System.IO.File]::WriteAllText($tmpPath, $outJson, (New-Object System.Text.UTF8Encoding($false)))
            Move-Item -LiteralPath $tmpPath -Destination $statePath -Force
        } catch {}
    }
}

$heading        = if ($payload.heading)        { [string]$payload.heading }        else { 'AgentLingua Update Available' }
$badgeText      = if ($payload.badge)          { [string]$payload.badge }          else { 'New version' }
$summary        = if ($payload.summary)        { [string]$payload.summary }        else { 'A new update is available on GitHub.' }
$updateText     = if ($payload.updateBtn)      { [string]$payload.updateBtn }      else { 'Update' }
$updatingText   = if ($payload.updatingBtn)    { [string]$payload.updatingBtn }    else { 'Updating...' }
$updatedText    = if ($payload.updatedBtn)     { [string]$payload.updatedBtn }     else { 'Updated!' }
$upToDateText   = if ($payload.upToDateBtn)    { [string]$payload.upToDateBtn }    else { 'Up to date' }
$detailsText    = if ($payload.detailsBtn)     { [string]$payload.detailsBtn }     else { "What's new" }
$openText       = if ($payload.openBtn)        { [string]$payload.openBtn }        else { 'Open GitHub' }
$skipText       = if ($payload.skipBtn)        { [string]$payload.skipBtn }        else { 'Skip' }
$updatingStatus = if ($payload.updatingStatus) { [string]$payload.updatingStatus } else { 'Downloading update from GitHub and restarting translator...' }
$updatedStatus  = if ($payload.updatedStatus)  { [string]$payload.updatedStatus }  else { 'AgentLingua has been updated and restarted.' }
$upToDateStatus = if ($payload.upToDateStatus) { [string]$payload.upToDateStatus } else { 'You already have the latest version.' }
$failedStatus   = if ($payload.failedStatus)   { [string]$payload.failedStatus }   else { 'Automatic update could not complete. Open GitHub to update manually.' }
$targetUrl      = if ($payload.url)            { [string]$payload.url }            else { '' }
$updateId       = if ($payload.updateId)       { [string]$payload.updateId }       else { '' }
$dataDir        = if ($payload.dataDir)        { [string]$payload.dataDir }        else { '' }
$canSelfUpdate  = [bool]$payload.canSelfUpdate
$isPreview      = [bool]$payload.preview

$traRoot = Split-Path -Parent $PSScriptRoot
$cliPath = Join-Path $traRoot 'src\cli.mjs'
if (-not (Test-Path -LiteralPath $cliPath)) {
    $canSelfUpdate = $false
}

# Palette matching AgentLingua tray/UI dark-slate + teal identity
$cBg        = [System.Drawing.Color]::FromArgb(20, 26, 33)
$cBorder    = [System.Drawing.Color]::FromArgb(40, 54, 68)
$cTeal      = [System.Drawing.Color]::FromArgb(94, 211, 186)
$cTealHover = [System.Drawing.Color]::FromArgb(118, 224, 202)
$cTealInk   = [System.Drawing.Color]::FromArgb(13, 21, 27)
$cPillBg    = [System.Drawing.Color]::FromArgb(26, 46, 51)
$cSecBg     = [System.Drawing.Color]::FromArgb(29, 39, 50)
$cSecHover  = [System.Drawing.Color]::FromArgb(39, 53, 67)
$cText      = [System.Drawing.Color]::FromArgb(236, 242, 248)
$cSubText   = [System.Drawing.Color]::FromArgb(182, 197, 212)
$cMuted     = [System.Drawing.Color]::FromArgb(132, 150, 168)
$cTrack     = [System.Drawing.Color]::FromArgb(30, 40, 50)

$form = New-Object AgentLinguaToastForm
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.ShowInTaskbar = $false
$form.TopMost = $true
$form.BackColor = $cBg
$form.Opacity = 0.0

# Scale dimensions for display DPI
$gTmp = $form.CreateGraphics()
$scale = [Math]::Max(1.0, [Math]::Min(2.0, $gTmp.DpiX / 96.0))
$gTmp.Dispose()

function S([int]$px) { return [int][Math]::Round($px * $scale) }

$cardW = S 416
$cardH = S 164
$form.Size = New-Object System.Drawing.Size($cardW, $cardH)

$workArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$margin = S 18
$form.Location = New-Object System.Drawing.Point(($workArea.Right - $cardW - $margin), ($workArea.Bottom - $cardH - $margin))

# Apply Windows 11 native rounded corners when available
try {
    $pref = [AgentLinguaUpdatePopupNative]::DWMWCP_ROUND
    [void][AgentLinguaUpdatePopupNative]::DwmSetWindowAttribute($form.Handle, [AgentLinguaUpdatePopupNative]::DWMWA_WINDOW_CORNER_PREFERENCE, [ref]$pref, 4)
} catch {}

# Fonts
$fTitle = New-Object System.Drawing.Font('Segoe UI', 10.0, [System.Drawing.FontStyle]::Bold)
$fBadge = New-Object System.Drawing.Font('Consolas', 8.2, [System.Drawing.FontStyle]::Bold)
$fBody  = New-Object System.Drawing.Font('Segoe UI', 9.2, [System.Drawing.FontStyle]::Regular)
$fBtn   = New-Object System.Drawing.Font('Segoe UI', 9.0, [System.Drawing.FontStyle]::Bold)
$fGhost = New-Object System.Drawing.Font('Segoe UI', 8.6, [System.Drawing.FontStyle]::Regular)
$fClose = New-Object System.Drawing.Font('Segoe UI', 11.0, [System.Drawing.FontStyle]::Regular)

# Paint border, teal left accent stripe, and AgentLingua "A" emblem
$form.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    $accentBrush = New-Object System.Drawing.SolidBrush($cTeal)
    $g.FillRectangle($accentBrush, 0, 0, (S 4), $sender.Height)
    $accentBrush.Dispose()

    $borderPen = New-Object System.Drawing.Pen($cBorder, 1)
    $g.DrawRectangle($borderPen, 0, 0, $sender.Width - 1, $sender.Height - 1)
    $borderPen.Dispose()

    # Circular AgentLingua emblem
    $ex = S 16
    $ey = S 14
    $es = S 24
    $emBg = New-Object System.Drawing.SolidBrush($cPillBg)
    $g.FillEllipse($emBg, $ex, $ey, $es, $es)
    $emBg.Dispose()
    $emPen = New-Object System.Drawing.Pen($cTeal, 1.8)
    $g.DrawEllipse($emPen, $ex, $ey, $es, $es)
    $emPen.Dispose()
    $emFont = New-Object System.Drawing.Font('Segoe UI', 10.0, [System.Drawing.FontStyle]::Bold)
    $emFg = New-Object System.Drawing.SolidBrush($cTeal)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $g.DrawString('A', $emFont, $emFg, (New-Object System.Drawing.RectangleF($ex, $ey, $es, $es)), $sf)
    $sf.Dispose()
    $emFg.Dispose()
    $emFont.Dispose()
})

# Header title
$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = $heading
$lblTitle.Font = $fTitle
$lblTitle.ForeColor = $cText
$lblTitle.BackColor = $cBg
$lblTitle.AutoEllipsis = $true
$lblTitle.Location = New-Object System.Drawing.Point((S 48), (S 13))
$lblTitle.Size = New-Object System.Drawing.Size((S 326), (S 22))
$form.Controls.Add($lblTitle)

# Version / commit pill badge
$lblBadge = New-Object System.Windows.Forms.Label
$lblBadge.Text = "  $badgeText  "
$lblBadge.Font = $fBadge
$lblBadge.ForeColor = $cTeal
$lblBadge.BackColor = $cPillBg
$lblBadge.AutoSize = $true
$lblBadge.Padding = New-Object System.Windows.Forms.Padding((S 2), (S 2), (S 2), (S 2))
$lblBadge.Location = New-Object System.Drawing.Point((S 48), (S 37))
$form.Controls.Add($lblBadge)

# Close button (x)
$btnClose = New-Object System.Windows.Forms.Button
$btnClose.Text = [char]0x00D7
$btnClose.Font = $fClose
$btnClose.ForeColor = $cMuted
$btnClose.BackColor = $cBg
$btnClose.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnClose.FlatAppearance.BorderSize = 0
$btnClose.FlatAppearance.MouseOverBackColor = $cSecBg
$btnClose.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnClose.TabStop = $false
$btnClose.Location = New-Object System.Drawing.Point(($cardW - (S 34)), (S 8))
$btnClose.Size = New-Object System.Drawing.Size((S 26), (S 26))
$form.Controls.Add($btnClose)

# Body summary
$lblBody = New-Object System.Windows.Forms.Label
$lblBody.Text = $summary
$lblBody.Font = $fBody
$lblBody.ForeColor = $cSubText
$lblBody.BackColor = $cBg
$lblBody.AutoEllipsis = $true
$lblBody.Location = New-Object System.Drawing.Point((S 18), (S 64))
$lblBody.Size = New-Object System.Drawing.Size(($cardW - (S 34)), (S 44))
$form.Controls.Add($lblBody)

# Action buttons row: [ Update ]  [ What's new ]   Skip
$btnY = $cardH - (S 46)
$btnH = S 30

$btnUpdate = New-Object System.Windows.Forms.Button
$btnUpdate.Text = $updateText
$btnUpdate.Font = $fBtn
$btnUpdate.ForeColor = $cTealInk
$btnUpdate.BackColor = $cTeal
$btnUpdate.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnUpdate.FlatAppearance.BorderSize = 0
$btnUpdate.FlatAppearance.MouseOverBackColor = $cTealHover
$btnUpdate.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnUpdate.TabStop = $false
$btnUpdate.Location = New-Object System.Drawing.Point((S 18), $btnY)
$btnUpdate.Size = New-Object System.Drawing.Size((S 132), $btnH)
$form.Controls.Add($btnUpdate)

$btnDetails = New-Object System.Windows.Forms.Button
$btnDetails.Text = $detailsText
$btnDetails.Font = $fGhost
$btnDetails.ForeColor = $cText
$btnDetails.BackColor = $cSecBg
$btnDetails.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnDetails.FlatAppearance.BorderColor = $cBorder
$btnDetails.FlatAppearance.BorderSize = 1
$btnDetails.FlatAppearance.MouseOverBackColor = $cSecHover
$btnDetails.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnDetails.TabStop = $false
$btnDetails.Location = New-Object System.Drawing.Point((S 158), $btnY)
$btnDetails.Size = New-Object System.Drawing.Size((S 118), $btnH)
$form.Controls.Add($btnDetails)

$btnSkip = New-Object System.Windows.Forms.Button
$btnSkip.Text = $skipText
$btnSkip.Font = $fGhost
$btnSkip.ForeColor = $cMuted
$btnSkip.BackColor = $cBg
$btnSkip.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnSkip.FlatAppearance.BorderSize = 0
$btnSkip.FlatAppearance.MouseOverBackColor = $cSecBg
$btnSkip.Cursor = [System.Windows.Forms.Cursors]::Hand
$btnSkip.TabStop = $false
$btnSkip.Location = New-Object System.Drawing.Point(($cardW - (S 104)), $btnY)
$btnSkip.Size = New-Object System.Drawing.Size((S 90), $btnH)
$form.Controls.Add($btnSkip)

# Bottom auto-dismiss progress bar
$progressTrack = New-Object System.Windows.Forms.Panel
$progressTrack.BackColor = $cTrack
$progressTrack.Location = New-Object System.Drawing.Point((S 4), ($cardH - (S 3)))
$progressTrack.Size = New-Object System.Drawing.Size(($cardW - (S 4)), (S 3))
$form.Controls.Add($progressTrack)

$progressBar = New-Object System.Windows.Forms.Panel
$progressBar.BackColor = $cTeal
$progressBar.Location = New-Object System.Drawing.Point(0, 0)
$progressBar.Size = New-Object System.Drawing.Size($progressTrack.Width, (S 3))
$progressTrack.Controls.Add($progressBar)

# Animation, async self-update & auto-dismiss state
$script:Phase = 'fadein'
$script:ElapsedMs = 0
$script:TotalMs = [Math]::Max(5, $TimeoutSeconds) * 1000
$script:TickMs = 30
$script:UpdateProc = $null
$script:UpdateOutTask = $null
$script:UpdateErrTask = $null
$script:UpdateElapsedMs = 0
$script:PulsePos = 0
$script:UpdateFailedFallback = $false
$script:UpdateFinished = $false

function Start-CloseToast {
    if ($script:Phase -ne 'fadeout') {
        $script:Phase = 'fadeout'
    }
}

function Open-ReleaseUrl {
    if (Test-SafeGithubUrl -Url $targetUrl) {
        try { Start-Process $targetUrl } catch {}
    }
}

$btnClose.Add_Click({ Start-CloseToast })

$btnDetails.Add_Click({
    Open-ReleaseUrl
    Start-CloseToast
})

$btnUpdate.Add_Click({
    if ($script:UpdateFinished) {
        Start-CloseToast
        return
    }
    if ($script:UpdateFailedFallback -or -not $canSelfUpdate) {
        Open-ReleaseUrl
        Start-CloseToast
        return
    }
    if ($script:Phase -eq 'updating') { return }

    try {
        $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
        $nodeExe = if ($nodeCmd) { $nodeCmd.Source } else { 'node.exe' }

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $nodeExe
        $safeDataArg = if (-not [string]::IsNullOrWhiteSpace($dataDir)) { ' --data-dir "' + ($dataDir -replace '"', '\"') + '"' } else { '' }
        $psi.Arguments = '"' + ($cliPath -replace '"', '\"') + '" update --json' + $safeDataArg
        $psi.WorkingDirectory = $traRoot
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        [void]$proc.Start()

        $script:UpdateProc = $proc
        $script:UpdateOutTask = $proc.StandardOutput.ReadToEndAsync()
        $script:UpdateErrTask = $proc.StandardError.ReadToEndAsync()
        $script:UpdateElapsedMs = 0
        $script:Phase = 'updating'
        $btnUpdate.Text = $updatingText
        $btnUpdate.BackColor = $cPillBg
        $btnUpdate.ForeColor = $cTeal
        $btnUpdate.Cursor = [System.Windows.Forms.Cursors]::Default
        $btnSkip.Visible = $false
        $lblBody.Text = $updatingStatus
        $progressBar.Width = [int][Math]::Round($progressTrack.Width * 0.35)
    } catch {
        $script:UpdateFailedFallback = $true
        $btnUpdate.Text = $openText
        $btnUpdate.BackColor = $cTeal
        $btnUpdate.ForeColor = $cTealInk
        $btnUpdate.Cursor = [System.Windows.Forms.Cursors]::Hand
        $btnSkip.Visible = $true
        $lblBody.Text = $failedStatus
        $script:ElapsedMs = 0
        $script:TotalMs = 10000
        $script:Phase = 'hold'
    }
})

$btnSkip.Add_Click({
    Invoke-PersistSkip -DataDir $dataDir -UpdateId $updateId -IsPreview $isPreview
    Start-CloseToast
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $script:TickMs
$timer.Add_Tick({
    if ($script:Phase -eq 'fadein') {
        $next = $form.Opacity + 0.14
        if ($next -ge 0.98) {
            $form.Opacity = 0.98
            $script:Phase = 'hold'
        } else {
            $form.Opacity = $next
        }
        return
    }
    if ($script:Phase -eq 'updating') {
        $script:UpdateElapsedMs += $script:TickMs
        $barW = [int][Math]::Round($progressTrack.Width * 0.32)
        $script:PulsePos = ($script:PulsePos + (S 10)) % ($progressTrack.Width + $barW)
        $progressBar.Left = $script:PulsePos - $barW
        $progressBar.Width = $barW

        if ($null -ne $script:UpdateProc -and -not $script:UpdateProc.HasExited -and $script:UpdateElapsedMs -ge 45000) {
            try { $script:UpdateProc.Kill() } catch {}
        }

        if ($null -ne $script:UpdateProc -and $script:UpdateProc.HasExited) {
            $stdout = ''
            try {
                if ($null -ne $script:UpdateOutTask) {
                    $stdout = $script:UpdateOutTask.GetAwaiter().GetResult()
                }
            } catch {}
            try {
                if ($null -ne $script:UpdateErrTask) {
                    [void]$script:UpdateErrTask.GetAwaiter().GetResult()
                }
            } catch {}
            $exitCode = $script:UpdateProc.ExitCode
            try { $script:UpdateProc.Dispose() } catch {}
            $script:UpdateProc = $null
            $script:UpdateOutTask = $null
            $script:UpdateErrTask = $null

            $progressBar.Left = 0
            $progressBar.Width = $progressTrack.Width

            $parsed = $null
            if (-not [string]::IsNullOrWhiteSpace($stdout)) {
                try {
                    $lines = $stdout.Trim().Split("`n")
                    $lastLine = $lines[$lines.Length - 1].Trim()
                    $parsed = $lastLine | ConvertFrom-Json
                } catch {}
            }

            if ($exitCode -eq 0 -and $null -ne $parsed -and $parsed.ok) {
                $script:UpdateFinished = $true
                $btnUpdate.BackColor = $cTeal
                $btnUpdate.ForeColor = $cTealInk
                if ($parsed.status -eq 'up_to_date') {
                    $btnUpdate.Text = $upToDateText
                    $lblBody.Text = $upToDateStatus
                } else {
                    $btnUpdate.Text = $updatedText
                    $lblBody.Text = $updatedStatus
                }
                $script:ElapsedMs = 0
                $script:TotalMs = 2400
                $script:Phase = 'hold'
            } else {
                $script:UpdateFailedFallback = $true
                $btnUpdate.Text = $openText
                $btnUpdate.BackColor = $cTeal
                $btnUpdate.ForeColor = $cTealInk
                $btnUpdate.Cursor = [System.Windows.Forms.Cursors]::Hand
                $btnSkip.Visible = $true
                $lblBody.Text = if ($parsed -and $parsed.message) { [string]$parsed.message } else { $failedStatus }
                $script:ElapsedMs = 0
                $script:TotalMs = 12000
                $script:Phase = 'hold'
            }
        }
        return
    }
    if ($script:Phase -eq 'hold') {
        $cursorPos = [System.Windows.Forms.Cursor]::Position
        $isHover = $form.Bounds.Contains($cursorPos)
        if (-not $isHover) {
            $script:ElapsedMs += $script:TickMs
            $remainingRatio = [Math]::Max(0.0, 1.0 - ($script:ElapsedMs / [double]$script:TotalMs))
            $progressBar.Left = 0
            $progressBar.Width = [int][Math]::Round($progressTrack.Width * $remainingRatio)
            if ($script:ElapsedMs -ge $script:TotalMs) {
                $script:Phase = 'fadeout'
            }
        }
        return
    }
    if ($script:Phase -eq 'fadeout') {
        $next = $form.Opacity - 0.14
        if ($next -le 0.02) {
            $timer.Stop()
            $form.Close()
        } else {
            $form.Opacity = $next
        }
    }
})

$form.Add_Shown({ $timer.Start() })

try {
    [System.Windows.Forms.Application]::Run($form)
} finally {
    $timer.Stop()
    $timer.Dispose()
    if ($null -ne $script:UpdateProc) {
        try { $script:UpdateProc.Dispose() } catch {}
    }
    $fTitle.Dispose()
    $fBadge.Dispose()
    $fBody.Dispose()
    $fBtn.Dispose()
    $fGhost.Dispose()
    $fClose.Dispose()
    $form.Dispose()
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}
