# 큰 번역기 문지기를 로그인할 때 저절로 켜지게 등록하고 지금 켠다. 지우기: Unregister-ScheduledTask "모두 한글 번역기"
$name = '모두 한글 번역기'
$door = Join-Path $PSScriptRoot 'door.py'
$py = (Get-Command pythonw.exe -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $HOME 'hangul-engine\ollama\ollama.exe'))) { throw '큰 번역기 파일(hangul-engine)이 없습니다' }
$me = "$env:USERDOMAIN\$env:USERNAME"
$act = New-ScheduledTaskAction -Execute $py -Argument "-B `"$door`""
# 로그인 때 켜고, 혹시 죽으면 10분 안에 다시 켠다(이미 떠 있으면 새로 띄우지 않는다)
$again = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
$who = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
try { Register-ScheduledTask -TaskName $name -Action $act -Trigger @((New-ScheduledTaskTrigger -AtLogOn -User $me), $again) -Settings $set -Principal $who -Force -ErrorAction Stop | Out-Null }
catch { Register-ScheduledTask -TaskName $name -Action $act -Trigger $again -Settings $set -Principal $who -Force -ErrorAction Stop | Out-Null; '로그인 방아쇠는 권한이 없어 10분 간격만 등록' }
Start-ScheduledTask -TaskName $name
Start-Sleep 3
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State, @{n='방아쇠';e={$_.Triggers.Count}} | Format-List
