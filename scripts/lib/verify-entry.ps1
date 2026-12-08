# Match the automatic Node entry point. The slot path is inherited from the
# existing wrapper and removed when its owner finishes.
function Test-AutomaticVerifyLock {
  return [Environment]::OSVersion.Platform -eq 'Win32NT' -and $env:CI -notmatch '^(true|1)$' -and
    $env:VERIFY_LOCK -ne 'off' -and
    -not $env:CZ_VERIFY_LOCK_HELD_SLOT
}
