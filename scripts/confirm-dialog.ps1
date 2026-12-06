<#
  Opens a steam:// install or uninstall link and confirms the dialog Steam shows.

  1. Notes which Steam windows are already open.
  2. Opens steam://<Action>/<AppId>.
  3. Waits for a new Steam window, then presses its confirm button through UI
     Automation. If no button is found, it brings the window forward and presses Enter.
  4. Repeats for follow-up dialogs (EULA, "Next"...) until no new window is left.

  Prints a single JSON line: { ok, locked, dialogSeen, method, detail }
#>
param(
  [Parameter(Mandatory)][ValidateSet('install', 'uninstall')][string]$Action,
  [Parameter(Mandatory)][ValidateRange(1, [int]::MaxValue)][int]$AppId,
  [int]$TimeoutSec = 30
)

$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  public static List<IntPtr> Visible(HashSet<uint> pids) {
    var list = new List<IntPtr>();
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pids.Contains(pid) && IsWindowVisible(h)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }

  // Pressing Alt first lets a background process take the foreground.
  public static bool Focus(IntPtr h) {
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    ShowWindow(h, 9);
    SetForegroundWindow(h);
    return GetForegroundWindow() == h;
  }
  public static void Enter() {
    keybd_event(0x0D, 0, 0, UIntPtr.Zero);
    keybd_event(0x0D, 0, 2, UIntPtr.Zero);
  }
}
'@

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Out-Result($ok, $locked, $seen, $method, $detail) {
  [pscustomobject]@{ ok = $ok; locked = $locked; dialogSeen = $seen; method = $method; detail = $detail } |
    ConvertTo-Json -Compress
  exit 0
}

function Get-SteamPids {
  $set = [System.Collections.Generic.HashSet[uint32]]::new()
  Get-Process -Name steam, steamwebhelper -ErrorAction SilentlyContinue | ForEach-Object { [void]$set.Add([uint32]$_.Id) }
  return , $set
}

# Button labels Steam uses for "go ahead" in install/uninstall flows.
$ConfirmNames = if ($Action -eq 'install') { @('Install', 'Next', 'I Accept', 'Accept', 'Finish', 'OK') }
else { @('Uninstall', 'Delete', 'OK') }

function Invoke-ConfirmButton([IntPtr]$hwnd) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $cond = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Button)
    $buttons = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    foreach ($name in $ConfirmNames) {
      foreach ($b in $buttons) {
        if ($b.Current.Name.Trim() -ieq $name -and $b.Current.IsEnabled) {
          $pattern = $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
          $pattern.Invoke()
          return $name
        }
      }
    }
  } catch { }
  return $null
}

$locked = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue)
$steamPids = Get-SteamPids
if ($steamPids.Count -eq 0) { Out-Result $false $locked $false 'none' 'Steam is not running.' }

$before = [System.Collections.Generic.HashSet[IntPtr]]::new()
foreach ($h in [Win]::Visible($steamPids)) { [void]$before.Add($h) }

Start-Process "steam://$Action/$AppId"

if ($locked) { Out-Result $false $true $false 'none' 'Windows is locked, so the dialog is waiting on the PC.' }

$deadline = (Get-Date).AddSeconds($TimeoutSec)
$attempts = @{}
$methods = @()
$seen = $false
$quietSince = $null

while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $fresh = @([Win]::Visible((Get-SteamPids)) | Where-Object { -not $before.Contains($_) -and [Win]::Title($_) -ne '' })

  if ($fresh.Count -eq 0) {
    # Every dialog has closed; wait 3s in case Steam shows a follow-up step.
    if ($seen) {
      if (-not $quietSince) { $quietSince = Get-Date }
      elseif (((Get-Date) - $quietSince).TotalSeconds -ge 3) { Out-Result $true $false $true ($methods -join ',') 'Confirmed.' }
    }
    continue
  }

  $quietSince = $null
  $seen = $true
  foreach ($h in $fresh) {
    $n = [int]$attempts[$h]
    if ($n -ge 3) { continue }          # gave up on this window
    $attempts[$h] = $n + 1
    Start-Sleep -Milliseconds 1200      # let the dialog finish rendering
    $clicked = Invoke-ConfirmButton $h
    if ($clicked) { $methods += "uia:$clicked" }
    elseif ([Win]::Focus($h)) { [Win]::Enter(); $methods += 'enter' }
    else { $methods += 'focus-failed' }
  }
  Start-Sleep -Milliseconds 1000
}

if ($seen) { Out-Result $false $false $true ($methods -join ',') 'A Steam dialog stayed open and needs a click on the PC.' }
Out-Result $false $false $false 'none' 'No Steam dialog appeared.'
