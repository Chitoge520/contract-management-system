# Build a release of the Contract Register on the administrator's PC (Docker Desktop, internet access) and put
# everything the intranet server needs into docker\dist\contract-register-<version>\ :
#   the application image, the nginx image (pulled by its official digest), SHA256 files, and the deploy scripts.
#   powershell -ExecutionPolicy Bypass -File docker\build_release.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$NginxDigest = 'nginx@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236'
$NginxTag = 'nginx:1.28.3-alpine'

$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$rev = ''
try { $rev = (git rev-parse --short HEAD 2>$null).Trim() } catch {}
$version = if ($rev) { "$stamp-$rev" } else { $stamp }
$out = Join-Path $root "docker\dist\contract-register-$version"
New-Item -ItemType Directory -Force -Path "$out\gateway\conf.d" | Out-Null

function Write-Lf($path, $text) { [IO.File]::WriteAllText($path, $text.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding $false)) }
function Sha($file) {
  $h = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
  Write-Lf "$file.sha256" ("$h  " + (Split-Path -Leaf $file) + "`n")
  return $h
}

$Base = 'sipg/python-base:3.12.16-bookworm'   # shared intranet base image (repository sipg-intranet, python-base\build.ps1)
docker image inspect $Base *> $null
if ($LASTEXITCODE) { throw "base image $Base not found: build it first with sipg-intranet\python-base\build.ps1" }

Write-Host "==> build contract-register:$version"
docker build -t "contract-register:$version" .
if ($LASTEXITCODE) { throw 'docker build failed' }

Write-Host "==> nginx image by official digest"
# the digest fixes the content, so an image that is already here does not have to be pulled again (works offline)
if (-not (docker images -q $NginxDigest)) {
  docker pull $NginxDigest
  if ($LASTEXITCODE) { throw 'docker pull nginx failed' }
}
docker tag $NginxDigest $NginxTag

Write-Host "==> save images"
docker save -o "$out\contract-register-$version.tar" "contract-register:$version"
if ($LASTEXITCODE) { throw 'docker save failed' }
docker save -o "$out\nginx-image.tar" $NginxTag
$h1 = Sha "$out\contract-register-$version.tar"
$h2 = Sha "$out\nginx-image.tar"

Write-Host "==> deploy files"
foreach ($f in 'docker-compose.yml','deploy.sh','backup.sh','backup_files.py','restore-check.sh','nginx-site.conf','nginx-proxy.conf') {
  Write-Lf "$out\$f" (Get-Content -Raw -Encoding UTF8 "docker\app\$f")
}
Write-Lf "$out\README-docker.md" (Get-Content -Raw -Encoding UTF8 "docker\README-docker.md")
foreach ($f in 'docker-compose.yml','nginx.conf') { Write-Lf "$out\gateway\$f" (Get-Content -Raw -Encoding UTF8 "docker\gateway\$f") }
Write-Lf "$out\gateway\conf.d\README.md" (Get-Content -Raw -Encoding UTF8 "docker\gateway\conf.d\README.md")
Write-Lf "$out\gateway\conf.d\portal.conf" (Get-Content -Raw -Encoding UTF8 "docker\gateway\conf.d\portal.conf")
New-Item -ItemType Directory -Force -Path "$out\gateway\portal" | Out-Null
foreach ($f in 'index.html','portal.css','portal.svg','portal.js') { Write-Lf "$out\gateway\portal\$f" (Get-Content -Raw -Encoding UTF8 "docker\gateway\portal\$f") }
Copy-Item "docker\gateway\portal\install-ca.bat" "$out\gateway\portal\"
Write-Lf "$out\VERSION" "$version`n"

Write-Host ""
Write-Host "Release: $out"
Write-Host "  contract-register-$version.tar  sha256 $h1"
Write-Host "  nginx-image.tar                 sha256 $h2"
Write-Host "Upload the folder to the server's /tmp with the deploy key, then: bash /tmp/contract-register-$version/deploy.sh"

# Intranet code copy: mirror every GitHub branch to the server's repository (remote "intranet", see README-docker.md)
if (git remote 2>$null | Select-String -Quiet '^intranet$') {
  Write-Host "==> mirror branches to the intranet repository"
  git fetch -q --prune origin
  $specs = @()
  foreach ($r in (git for-each-ref --format='%(refname:strip=3)' refs/remotes/origin)) {
    if ($r -ne 'HEAD') { $specs += ('+refs/remotes/origin/' + $r + ':refs/heads/' + $r) }
  }
  git push -q --prune intranet $specs --tags
  if ($LASTEXITCODE) { Write-Warning 'intranet repository not updated (VPN connected?)' }
}
