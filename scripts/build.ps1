$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  pnpm install
  pnpm test
} finally {
  Pop-Location
}
