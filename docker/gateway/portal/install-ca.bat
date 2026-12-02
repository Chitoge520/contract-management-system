@echo off
rem SIPG Bayport intranet root certificate installer. Double-click to run; no admin rights needed.
title SIPG Bayport - install intranet certificate
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8); $i=$s.IndexOf('#'+'PS-BEGIN'); Invoke-Expression $s.Substring($i)"
echo.
pause
exit /b
#PS-BEGIN
$Url = 'http://__HOST__/ca.crt'
$NewThumb = 'CF23494A83C37AC82090D759B330EB065AA732FF'
$OldThumbs = @('803E75477AACED6C18D309770A2106FF8DDDA6A2')
function Say($text, $color = 'Gray') { Write-Host ('  ' + $text) -ForegroundColor $color }
Write-Host ''
Say 'SIPG Bayport 内网根证书安装' 'Cyan'
Write-Host ''
$file = Join-Path $env:TEMP 'sipg-bayport-ca.crt'
try {
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $file -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 15
} catch {
  Say '下载证书失败。请确认电脑连着公司内网，然后重新运行。' 'Red'; return
}
$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $file
if ($cert.Thumbprint -ne $NewThumb) {
  Say ('证书指纹不对（' + $cert.Thumbprint + '），已停止，没有做任何修改。请联系系统管理员。') 'Red'; return
}
Say ('已下载证书：' + $cert.GetNameInfo('SimpleName', $false) + '，指纹校验通过。')
# Old copies in the intermediate store: removed silently (no prompt there).
$ca = New-Object System.Security.Cryptography.X509Certificates.X509Store('CA', 'CurrentUser')
$ca.Open('ReadWrite')
foreach ($t in $OldThumbs) { $ca.Certificates | Where-Object Thumbprint -eq $t | ForEach-Object { $ca.Remove($_) } }
$ca.Close()
$root = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'CurrentUser')
$root.Open('ReadWrite')
try {
  foreach ($t in $OldThumbs) {
    $old = $root.Certificates | Where-Object Thumbprint -eq $t
    if ($old) {
      Say '发现旧版证书，正在删除。Windows 会弹窗询问，请点"是"。' 'Yellow'
      try { $root.Remove($old) } catch { Say '旧证书没有删除（弹窗选了"否"）。不影响使用，可以以后再删。' 'Yellow' }
    }
  }
  if ($root.Certificates | Where-Object Thumbprint -eq $NewThumb) {
    Say '这台电脑已经装好新证书，不需要再装。' 'Green'
  } else {
    Say '正在安装。Windows 会弹出"安全警告"，确认名称为 SIPG Bayport Intranet CA 后点"是"。' 'Yellow'
    try { $root.Add($cert) } catch { Say '安装被取消（弹窗选了"否"）。需要时重新运行本程序即可。' 'Red'; return }
    if ($root.Certificates | Where-Object Thumbprint -eq $NewThumb) { Say '安装成功。' 'Green' } else { Say '安装没有成功，请联系系统管理员。' 'Red'; return }
  }
} finally { $root.Close() }
Write-Host ''
Say '最后一步：完全关闭浏览器（所有窗口），再重新打开 https://__HOST__' 'Cyan'
Say '地址栏不再显示"不安全"，就说明装好了。'
