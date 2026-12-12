# Runs the Rust tests of the foundation (network gate rules, protected key store, payment/KRA ledger)
# in a small throw-away project, so they run on the same Windows machine that builds the installer.
# SIMULATED level: real Rust, real SQLite, real Windows key protection (DPAPI); no Safaricom, no KRA.
#
#   .github/tests/foundation-rust-tests.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$found = Join-Path $root ".github/patches/foundation"
$temp = Join-Path ($(if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() })) "foundation-test"
if (Test-Path $temp) { Remove-Item -Recurse -Force $temp }
New-Item -ItemType Directory -Force (Join-Path $temp "src") | Out-Null
foreach ($f in "gate_core.rs","secrets.rs","ledger_runner.rs","ledger.sql") { Copy-Item (Join-Path $found $f) (Join-Path $temp "src/$f") }
@'
[package]
name = "foundation-test"
version = "0.0.0"
edition = "2021"

[dependencies]
rusqlite = { version = "0.32", features = ["bundled", "backup"] }

[target.'cfg(windows)'.dependencies]
windows-sys = { version = "0.59", features = ["Win32_Foundation", "Win32_Graphics_Printing"] }
'@ | Set-Content -Encoding ascii (Join-Path $temp "Cargo.toml")
@'
#![allow(dead_code, unused_imports)]
use rusqlite::{params, Connection, OptionalExtension};
include!("gate_core.rs");
include!("secrets.rs");
include!("ledger_runner.rs");
'@ | Set-Content -Encoding ascii (Join-Path $temp "src/lib.rs")
Push-Location $temp
try {
  $ErrorActionPreference = "Continue"   # cargo writes its progress to stderr
  cargo test 2>&1 | Tee-Object -Variable out
  $ErrorActionPreference = "Stop"
  if ($LASTEXITCODE -ne 0) { throw "Foundation Rust tests failed." }
  $m = [regex]::Match(($out | Out-String), "test result: ok\. (\d+) passed")
  if (-not $m.Success) { throw "Could not read the Rust test result." }
  $n = [int]$m.Groups[1].Value
  if ($n -lt 33) { throw "Only $n Rust tests ran; expected 33." }
  Write-Host "Foundation Rust tests passed: $n (SIMULATED level, real SQLite and real Windows DPAPI)."
} finally { Pop-Location }
