# PC를 켜면 아이패드 버튼판이 창 없이 저절로 뜨게, 시작 프로그램에 바로가기를 만든다.
# 다시 실행해도 같은 바로가기를 덮어쓸 뿐이다. 빼려면: 시작 프로그램 폴더의 '아이패드 버튼판' 바로가기를 지운다.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyw = (Get-Command pythonw.exe -ErrorAction Stop).Source
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) '아이패드 버튼판.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $pyw
$s.Arguments = '"' + (Join-Path $here 'deck_server.py') + '"'
$s.WorkingDirectory = $here
$s.WindowStyle = 7
$s.Description = '아이패드 버튼판 (jjk/tools/ipad-deck)'
$s.Save()
"등록됨: $lnk"
"실행: $pyw"
