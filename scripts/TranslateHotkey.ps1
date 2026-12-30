#Requires -Version 5.1
<#
.SYNOPSIS
  Global Windows hotkey tray helper for AgentLingua (TRA Translator v1.3.2).
.DESCRIPTION
  - Ctrl+Alt+E: Translate selected text (or entire active input box) to English (Native -> EN), verify focus/clipboard ownership before pasting in-place (falling back to preview popup if focus or clipboard changed), and restore previous clipboard formats safely.
  - Ctrl+Alt+R: Translate selected text to your target language (default: RU), copy to clipboard, and show a clean dark popup.
  Runs silently in the Windows System Tray with single-instance protection (requires Windows PowerShell 5.1 -STA).
#>
param(
    [string]$DataDir = '',
    [int]$DefaultPort = 24131,
    [string]$TargetLanguage = '',
    [switch]$LoadFunctionsOnly
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

$win32Code = @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

[StructLayout(LayoutKind.Sequential)]
public struct AGENTLINGUA_RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
}

[StructLayout(LayoutKind.Sequential)]
public struct AGENTLINGUA_GUITHREADINFO {
    public int cbSize;
    public int flags;
    public IntPtr hwndActive;
    public IntPtr hwndFocus;
    public IntPtr hwndCapture;
    public IntPtr hwndMenuOwner;
    public IntPtr hwndMoveSize;
    public IntPtr hwndCaret;
    public AGENTLINGUA_RECT rcCaret;
}

public static class AgentLinguaHotkeyNative {
    public const int WM_HOTKEY = 0x0312;
    public const uint MOD_ALT = 0x0001;
    public const uint MOD_CONTROL = 0x0002;
    public const uint MOD_NOREPEAT = 0x4000;
    public const byte VK_CONTROL = 0x11;
    public const uint KEYEVENTF_KEYUP = 0x0002;

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool GetGUIThreadInfo(uint idThread, ref AGENTLINGUA_GUITHREADINFO lpgui);

    [DllImport("user32.dll")]
    public static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    public static void SendCtrlKey(byte vk) {
        keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        Thread.Sleep(25);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
}

public class AgentLinguaHotkeyWindow : NativeWindow, IDisposable {
    public event Action<int> HotkeyPressed;

    public AgentLinguaHotkeyWindow() {
        this.CreateHandle(new CreateParams());
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == AgentLinguaHotkeyNative.WM_HOTKEY) {
            var handler = HotkeyPressed;
            if (handler != null) {
                handler(m.WParam.ToInt32());
            }
        }
        base.WndProc(ref m);
    }

    public void Dispose() {
        this.DestroyHandle();
    }
}
"@

if (-not ('AgentLinguaHotkeyNative' -as [type])) {
    Add-Type -TypeDefinition $win32Code -ReferencedAssemblies System.Windows.Forms
}

function Get-FocusTargetSnapshot {
    $fg = [AgentLinguaHotkeyNative]::GetForegroundWindow()
    [uint32]$procId = 0
    $threadId = [uint32]0
    $focusHwnd = [IntPtr]::Zero
    $caretHwnd = [IntPtr]::Zero
    if ($fg -ne [IntPtr]::Zero) {
        $threadId = [AgentLinguaHotkeyNative]::GetWindowThreadProcessId($fg, [ref]$procId)
        $gui = New-Object AGENTLINGUA_GUITHREADINFO
        $gui.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($gui)
        if ([AgentLinguaHotkeyNative]::GetGUIThreadInfo($threadId, [ref]$gui)) {
            $focusHwnd = $gui.hwndFocus
            $caretHwnd = $gui.hwndCaret
        }
    }
    return [pscustomobject]@{
        ForegroundHwnd = $fg.ToInt64()
        ProcessId      = [uint32]$procId
        ThreadId       = [uint32]$threadId
        FocusHwnd      = $focusHwnd.ToInt64()
        CaretHwnd      = $caretHwnd.ToInt64()
    }
}

function Test-SameFocusTarget {
    param(
        [Parameter(Mandatory)]$Before,
        [Parameter(Mandatory)]$After
    )
    if ($null -eq $Before -or $null -eq $After) { return $false }
    if ($Before.ForegroundHwnd -eq 0 -or $After.ForegroundHwnd -eq 0) { return $false }
    if ($Before.ForegroundHwnd -ne $After.ForegroundHwnd) { return $false }
    if ($Before.ProcessId -ne $After.ProcessId) { return $false }
    if ($Before.FocusHwnd -ne $After.FocusHwnd) { return $false }
    if ($Before.CaretHwnd -ne 0 -and $After.CaretHwnd -ne 0 -and $Before.CaretHwnd -ne $After.CaretHwnd) { return $false }
    return $true
}

function Test-ClipboardOwnedByTra {
    param(
        [uint32]$ExpectedSequence,
        [uint32]$CurrentSequence
    )
    return ($ExpectedSequence -ne 0 -and $CurrentSequence -eq $ExpectedSequence)
}

function Test-CanPasteInPlace {
    param(
        [Parameter(Mandatory)]$OriginFocus,
        [Parameter(Mandatory)]$CurrentFocus,
        [uint32]$ExpectedClipSeq,
        [uint32]$CurrentClipSeq
    )
    if (-not (Test-SameFocusTarget -Before $OriginFocus -After $CurrentFocus)) {
        return [pscustomobject]@{ Allowed = $false; Reason = 'focus_changed' }
    }
    if (-not (Test-ClipboardOwnedByTra -ExpectedSequence $ExpectedClipSeq -CurrentSequence $CurrentClipSeq)) {
        return [pscustomobject]@{ Allowed = $false; Reason = 'clipboard_changed' }
    }
    return [pscustomobject]@{ Allowed = $true; Reason = 'ok' }
}

function Get-ClipboardSnapshot {
    $snap = [pscustomobject]@{
        IsEmpty = $true
        Formats = @{}
    }
    try {
        $dataObj = [System.Windows.Forms.Clipboard]::GetDataObject()
        if ($null -eq $dataObj) { return $snap }
        $formats = $dataObj.GetFormats($false)
        if (-not $formats -or $formats.Length -eq 0) { return $snap }
        $supported = @(
            [System.Windows.Forms.DataFormats]::UnicodeText,
            [System.Windows.Forms.DataFormats]::Text,
            [System.Windows.Forms.DataFormats]::Html,
            [System.Windows.Forms.DataFormats]::Rtf,
            [System.Windows.Forms.DataFormats]::CommaSeparatedValue,
            [System.Windows.Forms.DataFormats]::FileDrop,
            [System.Windows.Forms.DataFormats]::Bitmap
        )
        foreach ($fmt in $supported) {
            if ($dataObj.GetDataPresent($fmt, $false)) {
                try {
                    $val = $dataObj.GetData($fmt, $false)
                    if ($null -eq $val) { continue }
                    if ($val -is [System.Drawing.Image]) {
                        $snap.Formats[$fmt] = $val.Clone()
                        $snap.IsEmpty = $false
                    } elseif ($val -is [string] -or $val -is [string[]]) {
                        $snap.Formats[$fmt] = $val
                        $snap.IsEmpty = $false
                    } elseif ($val -is [System.IO.MemoryStream]) {
                        $snap.Formats[$fmt] = $val.ToArray()
                        $snap.IsEmpty = $false
                    }
                } catch {}
            }
        }
    } catch {}
    return $snap
}

function Dispose-ClipboardSnapshot {
    param($Snapshot)
    if ($null -eq $Snapshot -or $null -eq $Snapshot.Formats) { return }
    foreach ($val in $Snapshot.Formats.Values) {
        if ($val -is [System.IDisposable]) {
            try { $val.Dispose() } catch {}
        }
    }
}

function Restore-ClipboardSnapshot {
    param(
        $Snapshot,
        [uint32]$ExpectedSequence
    )
    $currentSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
    if (-not (Test-ClipboardOwnedByTra -ExpectedSequence $ExpectedSequence -CurrentSequence $currentSeq)) {
        return $false
    }
    try {
        if ($null -eq $Snapshot -or $Snapshot.IsEmpty -or $Snapshot.Formats.Count -eq 0) {
            [System.Windows.Forms.Clipboard]::Clear()
            return $true
        }
        $restoreObj = New-Object System.Windows.Forms.DataObject
        foreach ($entry in $Snapshot.Formats.GetEnumerator()) {
            $val = $entry.Value
            if ($val -is [byte[]]) {
                $ms = New-Object System.IO.MemoryStream(,$val)
                $restoreObj.SetData($entry.Key, $false, $ms)
            } else {
                $restoreObj.SetData($entry.Key, $false, $val)
            }
        }
        [System.Windows.Forms.Clipboard]::SetDataObject($restoreObj, $true)
        return $true
    } catch {
        return $false
    }
}

if ($LoadFunctionsOnly) {
    return
}

# Single-instance guard
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\AgentLinguaTranslateHotkey_SingleInstance', [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

$script:RepoRoot = Split-Path -Parent $PSScriptRoot
$script:ResolvedDataDir = if ($DataDir) {
    $DataDir
} elseif ($env:TRA_DATA_DIR) {
    $env:TRA_DATA_DIR
} else {
    Join-Path $script:RepoRoot '.local'
}
$script:BridgePort = if ($env:TRA_PORT) { [int]$env:TRA_PORT } else { $DefaultPort }
$script:GatewayPath = Join-Path $script:ResolvedDataDir 'gateway.json'
$script:TokenPath = Join-Path $script:ResolvedDataDir 'bridge-token.json'
$script:SettingsPath = Join-Path $script:ResolvedDataDir 'translator.json'
$script:TargetOverride = $TargetLanguage
$script:Busy = $false
$script:ActivePopup = $null
$script:HttpClient = New-Object System.Net.Http.HttpClient
$script:HttpClient.Timeout = [TimeSpan]::FromSeconds(60)
$script:HealthClient = New-Object System.Net.Http.HttpClient
$script:HealthClient.Timeout = [TimeSpan]::FromSeconds(2)

function Get-BridgeEndpoint {
    $port = $script:BridgePort
    $token = ''
    if (Test-Path -LiteralPath $script:GatewayPath) {
        try {
            $gw = Get-Content -LiteralPath $script:GatewayPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($gw.port) { $port = [int]$gw.port }
            if ($gw.adminToken) { $token = [string]$gw.adminToken }
        } catch {}
    }
    if (-not $token -and (Test-Path -LiteralPath $script:TokenPath)) {
        try {
            $tokObj = Get-Content -LiteralPath $script:TokenPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $token = [string]$tokObj.adminToken
        } catch {}
    }
    $nativeLang = 'ru'
    if ($script:TargetOverride) {
        $nativeLang = $script:TargetOverride
    } elseif (Test-Path -LiteralPath $script:SettingsPath) {
        try {
            $st = Get-Content -LiteralPath $script:SettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($st.targetLanguage -and $st.targetLanguage -ne 'en') {
                $nativeLang = [string]$st.targetLanguage
            }
        } catch {}
    }
    return @{
        Url            = "http://127.0.0.1:$port/api/bridge/action"
        Token          = $token
        BaseUrl        = "http://127.0.0.1:$port"
        NativeLanguage = $nativeLang
    }
}

function Wait-ModifiersReleased {
    for ($i = 0; $i -lt 40; $i++) {
        $ctrlDown  = ([AgentLinguaHotkeyNative]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0
        $altDown   = ([AgentLinguaHotkeyNative]::GetAsyncKeyState(0x12) -band 0x8000) -ne 0
        $shiftDown = ([AgentLinguaHotkeyNative]::GetAsyncKeyState(0x10) -band 0x8000) -ne 0
        $lwinDown  = ([AgentLinguaHotkeyNative]::GetAsyncKeyState(0x5B) -band 0x8000) -ne 0
        $rwinDown  = ([AgentLinguaHotkeyNative]::GetAsyncKeyState(0x5C) -band 0x8000) -ne 0
        if (-not $ctrlDown -and -not $altDown -and -not $shiftDown -and -not $lwinDown -and -not $rwinDown) { break }
        Start-Sleep -Milliseconds 15
    }
    Start-Sleep -Milliseconds 40
}

function Wait-TaskPumpingUi {
    param([Parameter(Mandatory)]$Task)
    while (-not $Task.IsCompleted) {
        [System.Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 15
    }
    return $Task.GetAwaiter().GetResult()
}

function Invoke-BridgeTranslate {
    param(
        [Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][string]$TargetLanguage
    )
    $ep = Get-BridgeEndpoint
    if (-not $ep.Token) {
        throw "AgentLingua bridge token not found in $($script:ResolvedDataDir) (is AgentLingua running?)."
    }
    $payload = @{
        action  = 'translateText'
        payload = @{
            text           = $Text
            targetLanguage = $TargetLanguage
        }
    } | ConvertTo-Json -Depth 4 -Compress

    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, $ep.Url)
    try {
        $req.Headers.Add('x-tra-bridge-token', $ep.Token)
        $req.Content = New-Object System.Net.Http.StringContent($payload, [System.Text.Encoding]::UTF8, 'application/json')

        $resp = Wait-TaskPumpingUi -Task ($script:HttpClient.SendAsync($req))
        try {
            $raw = Wait-TaskPumpingUi -Task ($resp.Content.ReadAsStringAsync())
            if (-not $resp.IsSuccessStatusCode) {
                throw "HTTP $([int]$resp.StatusCode): $raw"
            }
            $json = $raw | ConvertFrom-Json
            if (-not $json.ok) {
                throw "Bridge error: $($json.error)"
            }
            return [string]$json.value.text
        } finally {
            $resp.Dispose()
        }
    } finally {
        $req.Dispose()
    }
}

function Show-TranslationPopup {
    param(
        [string]$Title,
        [string]$Text
    )
    if ($null -ne $script:ActivePopup -and -not $script:ActivePopup.IsDisposed) {
        try { $script:ActivePopup.Close() } catch {}
    }

    $form = New-Object System.Windows.Forms.Form
    $form.Text = $Title
    $form.Size = New-Object System.Drawing.Size(520, 260)
    $form.MinimumSize = New-Object System.Drawing.Size(360, 160)
    $form.StartPosition = 'Manual'
    $form.TopMost = $true
    $form.BackColor = [System.Drawing.Color]::FromArgb(24, 27, 30)
    $form.ForeColor = [System.Drawing.Color]::FromArgb(235, 240, 245)
    $form.FormBorderStyle = 'SizableToolWindow'

    $cursor = [System.Windows.Forms.Cursor]::Position
    $screen = [System.Windows.Forms.Screen]::FromPoint($cursor).WorkingArea
    $x = [Math]::Max($screen.Left + 12, [Math]::Min($cursor.X - 100, $screen.Right - $form.Width - 12))
    $y = [Math]::Max($screen.Top + 12, [Math]::Min($cursor.Y + 18, $screen.Bottom - $form.Height - 12))
    $form.Location = New-Object System.Drawing.Point($x, $y)

    $box = New-Object System.Windows.Forms.TextBox
    $box.Multiline = $true
    $box.ReadOnly = $true
    $box.ScrollBars = 'Vertical'
    $box.Dock = 'Fill'
    $box.BackColor = [System.Drawing.Color]::FromArgb(30, 34, 38)
    $box.ForeColor = [System.Drawing.Color]::FromArgb(235, 240, 245)
    $box.BorderStyle = 'None'
    $box.Font = New-Object System.Drawing.Font('Segoe UI', 10)
    $box.Text = ($Text -replace "`r?`n", "`r`n")

    $panel = New-Object System.Windows.Forms.FlowLayoutPanel
    $panel.Dock = 'Bottom'
    $panel.Height = 38
    $panel.FlowDirection = 'RightToLeft'
    $panel.Padding = New-Object System.Windows.Forms.Padding(6)
    $panel.BackColor = [System.Drawing.Color]::FromArgb(24, 27, 30)

    $btnClose = New-Object System.Windows.Forms.Button
    $btnClose.Text = 'Close (Esc)'
    $btnClose.AutoSize = $true
    $btnClose.FlatStyle = 'Flat'
    $btnClose.ForeColor = [System.Drawing.Color]::White
    $btnClose.Add_Click({ $form.Close() })

    $btnCopy = New-Object System.Windows.Forms.Button
    $btnCopy.Text = 'Copy'
    $btnCopy.AutoSize = $true
    $btnCopy.FlatStyle = 'Flat'
    $btnCopy.ForeColor = [System.Drawing.Color]::FromArgb(112, 184, 171)
    $btnCopy.Add_Click({
        [System.Windows.Forms.Clipboard]::SetText($Text)
        $btnCopy.Text = 'Copied!'
    })

    $panel.Controls.Add($btnClose)
    $panel.Controls.Add($btnCopy)
    $form.Controls.Add($box)
    $form.Controls.Add($panel)
    $form.KeyPreview = $true
    $form.Add_KeyDown({
        if ($_.KeyCode -eq 'Escape') { $form.Close() }
    })
    $form.Add_FormClosed({
        if ($script:ActivePopup -eq $form) { $script:ActivePopup = $null }
        $form.Dispose()
    })
    $script:ActivePopup = $form
    $form.Show()
    $box.SelectionLength = 0
}

function Invoke-TranslateAction {
    param(
        [Parameter(Mandatory)][string]$TargetLanguage,
        [switch]$PasteInPlace,
        [switch]$SelectAllIfEmpty
    )
    if ($script:Busy) { return }
    $script:Busy = $true
    $defaultTip = 'AgentLingua (Ctrl+Alt+E: Native->EN | Ctrl+Alt+R: EN->Native)'
    $prevClipSnap = $null
    [uint32]$ownedClipSeq = 0
    $restoreClipboardOnExit = $false
    try {
        $originFocus = Get-FocusTargetSnapshot
        Wait-ModifiersReleased

        $prevClipSnap = Get-ClipboardSnapshot
        $sentinel = '__AGENTLINGUA_CLIP_EMPTY_' + [guid]::NewGuid().ToString('N') + '__'
        try {
            [System.Windows.Forms.Clipboard]::SetText($sentinel)
            $ownedClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
            $restoreClipboardOnExit = $true
        } catch {}

        [AgentLinguaHotkeyNative]::SendCtrlKey(0x43) # Ctrl+C
        Start-Sleep -Milliseconds 130
        $ownedClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()

        $captured = ''
        try {
            if ([System.Windows.Forms.Clipboard]::ContainsText()) {
                $captured = [System.Windows.Forms.Clipboard]::GetText()
            }
        } catch {}

        if (($captured -eq $sentinel -or [string]::IsNullOrWhiteSpace($captured)) -and $SelectAllIfEmpty) {
            $midFocus = Get-FocusTargetSnapshot
            if (Test-SameFocusTarget -Before $originFocus -After $midFocus) {
                [AgentLinguaHotkeyNative]::SendCtrlKey(0x41) # Ctrl+A
                Start-Sleep -Milliseconds 90
                [AgentLinguaHotkeyNative]::SendCtrlKey(0x43) # Ctrl+C
                Start-Sleep -Milliseconds 130
                $ownedClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
                try {
                    if ([System.Windows.Forms.Clipboard]::ContainsText()) {
                        $captured = [System.Windows.Forms.Clipboard]::GetText()
                    }
                } catch {}
            }
        }

        if ($captured -eq $sentinel -or [string]::IsNullOrWhiteSpace($captured)) {
            return
        }

        $script:TrayIcon.Text = "AgentLingua: Translating -> $($TargetLanguage.ToUpper())..."
        $translated = Invoke-BridgeTranslate -Text $captured -TargetLanguage $TargetLanguage
        if ([string]::IsNullOrWhiteSpace($translated)) {
            return
        }

        if ($PasteInPlace) {
            $currentFocus = Get-FocusTargetSnapshot
            $currentClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
            $gate = Test-CanPasteInPlace -OriginFocus $originFocus -CurrentFocus $currentFocus -ExpectedClipSeq $ownedClipSeq -CurrentClipSeq $currentClipSeq
            if (-not $gate.Allowed) {
                # Focus or clipboard changed while translating: never paste into another window or overwrite user's new clipboard
                if ($gate.Reason -eq 'focus_changed') {
                    [void](Restore-ClipboardSnapshot -Snapshot $prevClipSnap -ExpectedSequence $ownedClipSeq)
                    $restoreClipboardOnExit = $false
                }
                $reasonLabel = if ($gate.Reason -eq 'focus_changed') { 'focus changed — preview only' } else { 'clipboard changed — preview only' }
                Show-TranslationPopup -Title ("AgentLingua (-> {0}, {1})" -f $TargetLanguage.ToUpper(), $reasonLabel) -Text $translated
                return
            }

            [System.Windows.Forms.Clipboard]::SetText($translated)
            $ownedClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
            Start-Sleep -Milliseconds 40
            $finalFocus = Get-FocusTargetSnapshot
            $finalGate = Test-CanPasteInPlace -OriginFocus $originFocus -CurrentFocus $finalFocus -ExpectedClipSeq $ownedClipSeq -CurrentClipSeq ([AgentLinguaHotkeyNative]::GetClipboardSequenceNumber())
            if (-not $finalGate.Allowed) {
                [void](Restore-ClipboardSnapshot -Snapshot $prevClipSnap -ExpectedSequence $ownedClipSeq)
                $restoreClipboardOnExit = $false
                Show-TranslationPopup -Title ("AgentLingua (-> {0}, preview only)" -f $TargetLanguage.ToUpper()) -Text $translated
                return
            }
            [AgentLinguaHotkeyNative]::SendCtrlKey(0x56) # Ctrl+V
            Start-Sleep -Milliseconds 220
        } else {
            # Popup mode: restore user's original clipboard if still owned, unless user clicks Copy inside popup
            $curSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
            if (Test-ClipboardOwnedByTra -ExpectedSequence $ownedClipSeq -CurrentSequence $curSeq) {
                [System.Windows.Forms.Clipboard]::SetText($translated)
                $ownedClipSeq = [AgentLinguaHotkeyNative]::GetClipboardSequenceNumber()
                $restoreClipboardOnExit = $false
            }
            Show-TranslationPopup -Title ("AgentLingua (EN -> {0})" -f $TargetLanguage.ToUpper()) -Text $translated
        }
    } catch {
        $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', "Error: $($_.Exception.Message)", [System.Windows.Forms.ToolTipIcon]::Warning)
    } finally {
        if ($restoreClipboardOnExit -and $null -ne $prevClipSnap) {
            [void](Restore-ClipboardSnapshot -Snapshot $prevClipSnap -ExpectedSequence $ownedClipSeq)
        }
        Dispose-ClipboardSnapshot -Snapshot $prevClipSnap
        $script:TrayIcon.Text = $defaultTip
        $script:Busy = $false
    }
}

# Build clean tray icon programmatically (dark slate badge with teal "A") and free native HICON safely
$bmp = New-Object System.Drawing.Bitmap(32, 32)
$gfx = [System.Drawing.Graphics]::FromImage($bmp)
$gfx.SmoothingMode = 'AntiAlias'
$gfx.Clear([System.Drawing.Color]::Transparent)
$bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(20, 26, 33))
$gfx.FillEllipse($bgBrush, 1, 1, 30, 30)
$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(94, 211, 186), 2.5)
$gfx.DrawEllipse($pen, 2, 2, 28, 28)
$font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold)
$fgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(94, 211, 186))
$gfx.DrawString('A', $font, $fgBrush, 7, 4)
$gfx.Dispose()
$bgBrush.Dispose()
$pen.Dispose()
$font.Dispose()
$fgBrush.Dispose()
$hIcon = $bmp.GetHicon()
$icon = [System.Drawing.Icon]::FromHandle($hIcon).Clone()
[void][AgentLinguaHotkeyNative]::DestroyIcon($hIcon)
$bmp.Dispose()

$script:TrayIcon = New-Object System.Windows.Forms.NotifyIcon
$script:TrayIcon.Icon = $icon
$script:TrayIcon.Text = 'AgentLingua (click to open stats)'
$script:TrayIcon.Visible = $true

function Set-TrayTooltipSafe {
    param([string]$Text)
    if ($null -eq $script:TrayIcon) { return }
    if ([string]::IsNullOrEmpty($Text)) { $Text = 'AgentLingua' }
    if ($Text.Length -gt 63) { $Text = $Text.Substring(0, 63) }
    try { $script:TrayIcon.Text = $Text } catch {}
}

function Get-BridgeHealth {
    try {
        $ep = Get-BridgeEndpoint
        $url = "$($ep.BaseUrl)/health"
        $resp = $script:HealthClient.GetStringAsync($url).GetAwaiter().GetResult()
        if ([string]::IsNullOrWhiteSpace($resp)) { return $null }
        return ($resp | ConvertFrom-Json)
    } catch {
        return $null
    }
}

$script:StatusItem = $null
$script:DetailItem = $null

function Update-TrayStatus {
    $h = Get-BridgeHealth
    if ($null -eq $h -or -not $h.ok) {
        Set-TrayTooltipSafe 'AgentLingua: OFFLINE (click to open)'
        if ($null -ne $script:StatusItem) { $script:StatusItem.Text = 'Status: OFFLINE (bridge not reachable)' }
        if ($null -ne $script:DetailItem) { $script:DetailItem.Text = 'Hotkeys: Ctrl+Alt+E (EN) | Ctrl+Alt+R (Native)' }
        return
    }
    $state = if ($h.translatorEnabled) { 'ON' } else { 'PAUSED' }
    $uCount = if ($h.stats -and $null -ne $h.stats.userTranslatedCount) { [int]$h.stats.userTranslatedCount } else { 0 }
    $aCount = if ($h.stats -and $null -ne $h.stats.agentTranslatedCount) { [int]$h.stats.agentTranslatedCount } else { 0 }
    $cacheEntries = if ($h.cacheStats -and $null -ne $h.cacheStats.entries) { [int]$h.cacheStats.entries } else { 0 }
    $cacheHits = if ($h.cacheStats -and $null -ne $h.cacheStats.hits) { [int]$h.cacheStats.hits } else { 0 }
    $routeModel = if ($h.effectiveRoute -and $h.effectiveRoute.model) { [string]$h.effectiveRoute.model } elseif ($h.activeModel) { [string]$h.activeModel } else { 'unknown' }
    $cdpState = if ($h.nativeCdp -and $h.nativeCdp.attached) { 'attached' } else { 'detached' }

    Set-TrayTooltipSafe ("AgentLingua {0} | U:{1} A:{2} | Cache:{3}" -f $state, $uCount, $aCount, $cacheEntries)
    if ($null -ne $script:StatusItem) {
        $script:StatusItem.Text = ("{0} | {1} | U:{2} A:{3}" -f $state, $routeModel, $uCount, $aCount)
    }
    if ($null -ne $script:DetailItem) {
        $script:DetailItem.Text = ("Cache: {0} ({1} hits) | CDP: {2}" -f $cacheEntries, $cacheHits, $cdpState)
    }
}

function Open-AgentLinguaDashboard {
    try {
        $ep = Get-BridgeEndpoint
        Start-Process $ep.BaseUrl
    } catch {
        $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', $_.Exception.Message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
}

$script:TrayIcon.Add_MouseClick({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        Open-AgentLinguaDashboard
    }
})

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$script:StatusItem = $menu.Items.Add('Status: checking...')
$script:StatusItem.Enabled = $false
$script:DetailItem = $menu.Items.Add('Cache: - | CDP: -')
$script:DetailItem.Enabled = $false
[void]$menu.Items.Add('-')

$miDash = $menu.Items.Add('Open AgentLingua Dashboard (Stats)')
$miDash.Font = New-Object System.Drawing.Font($miDash.Font, [System.Drawing.FontStyle]::Bold)
$miDash.Add_Click({
    Open-AgentLinguaDashboard
})

$miEn = $menu.Items.Add('Translate Clipboard -> EN')
$miEn.Add_Click({
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $t = [System.Windows.Forms.Clipboard]::GetText()
            $res = Invoke-BridgeTranslate -Text $t -TargetLanguage 'en'
            [System.Windows.Forms.Clipboard]::SetText($res)
            $script:TrayIcon.ShowBalloonTip(2000, 'AgentLingua (Native -> EN)', 'Copied English translation to clipboard.', [System.Windows.Forms.ToolTipIcon]::Info)
        }
    } catch {
        $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', $_.Exception.Message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})

$miNative = $menu.Items.Add('Translate Clipboard -> Native')
$miNative.Add_Click({
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $ep = Get-BridgeEndpoint
            $t = [System.Windows.Forms.Clipboard]::GetText()
            $res = Invoke-BridgeTranslate -Text $t -TargetLanguage $ep.NativeLanguage
            [System.Windows.Forms.Clipboard]::SetText($res)
            Show-TranslationPopup -Title ("AgentLingua (EN -> {0})" -f $ep.NativeLanguage.ToUpper()) -Text $res
        }
    } catch {
        $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', $_.Exception.Message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})

$miRefresh = $menu.Items.Add('Refresh Status')
$miRefresh.Add_Click({
    Update-TrayStatus
})

$miUpdate = $menu.Items.Add('Check for Updates')
$miUpdate.Add_Click({
    try {
        $ep = Get-BridgeEndpoint
        $body = @{ action = 'checkUpdate'; payload = @{ force = $true; notify = $true; forceNotify = $true } } | ConvertTo-Json -Compress
        $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, "$($ep.BaseUrl)/api/bridge/action")
        if ($ep.Token) { $req.Headers.TryAddWithoutValidation('x-tra-bridge-token', [string]$ep.Token) | Out-Null }
        $req.Content = New-Object System.Net.Http.StringContent($body, [System.Text.Encoding]::UTF8, 'application/json')
        $resp = $script:HealthClient.SendAsync($req).GetAwaiter().GetResult()
        $json = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        if ($json.ok -and $json.value -and -not $json.value.available) {
            $ver = if ($json.value.currentVersion) { "v$($json.value.currentVersion)" } else { 'latest' }
            $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', "You are up to date ($ver).", [System.Windows.Forms.ToolTipIcon]::Info)
        }
    } catch {
        $script:TrayIcon.ShowBalloonTip(3000, 'AgentLingua', $_.Exception.Message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})

[void]$menu.Items.Add('-')

$miExit = $menu.Items.Add('Exit')
$miExit.Add_Click({
    [System.Windows.Forms.Application]::ExitThread()
})

$menu.Add_Opening({
    Update-TrayStatus
})

$script:TrayIcon.ContextMenuStrip = $menu
Update-TrayStatus

# Register global hotkeys: ID 1 = Ctrl+Alt+E (Native->EN in-place), ID 2 = Ctrl+Alt+R (EN->Native popup)
$msgWin = New-Object AgentLinguaHotkeyWindow
$mods = [AgentLinguaHotkeyNative]::MOD_CONTROL -bor [AgentLinguaHotkeyNative]::MOD_ALT -bor [AgentLinguaHotkeyNative]::MOD_NOREPEAT
$reg1 = [AgentLinguaHotkeyNative]::RegisterHotKey($msgWin.Handle, 1, $mods, 0x45) # E
$reg2 = [AgentLinguaHotkeyNative]::RegisterHotKey($msgWin.Handle, 2, $mods, 0x52) # R

$msgWin.add_HotkeyPressed({
    param($id)
    if ($id -eq 1) {
        Invoke-TranslateAction -TargetLanguage 'en' -PasteInPlace -SelectAllIfEmpty
    } elseif ($id -eq 2) {
        $ep = Get-BridgeEndpoint
        Invoke-TranslateAction -TargetLanguage $ep.NativeLanguage
    }
})

$stopSignalPath = Join-Path $script:ResolvedDataDir 'hotkey.stop'
$stopWatchTimer = New-Object System.Windows.Forms.Timer
$stopWatchTimer.Interval = 500
$stopWatchTimer.Add_Tick({
    if (Test-Path -LiteralPath $stopSignalPath) {
        try { Remove-Item -LiteralPath $stopSignalPath -Force -ErrorAction SilentlyContinue } catch {}
        [System.Windows.Forms.Application]::ExitThread()
    }
})
$stopWatchTimer.Start()

$statusTimer = New-Object System.Windows.Forms.Timer
$statusTimer.Interval = 30000
$statusTimer.Add_Tick({
    if (-not $script:Busy) {
        Update-TrayStatus
    }
})
$statusTimer.Start()

try {
    if (-not $reg1 -or -not $reg2) {
        $err1 = if (-not $reg1) { 'Ctrl+Alt+E' } else { '' }
        $err2 = if (-not $reg2) { 'Ctrl+Alt+R' } else { '' }
        $failed = @($err1, $err2) | Where-Object { $_ }
        $script:TrayIcon.ShowBalloonTip(4000, 'AgentLingua', ("Hotkey unavailable: {0} (tray still active)" -f ($failed -join ', ')), [System.Windows.Forms.ToolTipIcon]::Warning)
    }
    [System.Windows.Forms.Application]::Run()
} finally {
    $statusTimer.Stop()
    $statusTimer.Dispose()
    $stopWatchTimer.Stop()
    $stopWatchTimer.Dispose()
    if ($reg1) { [void][AgentLinguaHotkeyNative]::UnregisterHotKey($msgWin.Handle, 1) }
    if ($reg2) { [void][AgentLinguaHotkeyNative]::UnregisterHotKey($msgWin.Handle, 2) }
    if ($null -ne $script:ActivePopup -and -not $script:ActivePopup.IsDisposed) {
        try { $script:ActivePopup.Close() } catch {}
    }
    $msgWin.Dispose()
    $script:TrayIcon.Visible = $false
    $script:TrayIcon.Dispose()
    $icon.Dispose()
    $script:HealthClient.Dispose()
    $script:HttpClient.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
