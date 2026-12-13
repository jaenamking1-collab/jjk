# 주소를 크롬 jaenamking1 계정 프로필로 연다. PC마다 프로필 번호가 달라(학교 14·집 3) 계정으로 찾는다.
# 사용: powershell -File tools\open_jn.ps1 <주소> [-Account jaenamking]  (계정 생략 = jaenamking1)
param([Parameter(Mandatory)][string]$Url, [string]$Account = 'jaenamking1')
$ud = "$env:LOCALAPPDATA\Google\Chrome\User Data"
$cache = (Get-Content "$ud\Local State" -Raw -Encoding UTF8 | ConvertFrom-Json).profile.info_cache
$p = $cache.PSObject.Properties | Where-Object { $_.Value.user_name -eq "$Account@gmail.com" } | Select-Object -First 1
if (-not $p) { Write-Error "$Account 프로필을 못 찾음"; exit 1 }
$c = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
if (-not (Test-Path $c)) { $c = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe" }
Start-Process $c -ArgumentList "--profile-directory=`"$($p.Name)`"", $Url
"열림: $($p.Name)"
