$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  pnpm build
  pnpm selftest
} finally {
  Pop-Location
}
