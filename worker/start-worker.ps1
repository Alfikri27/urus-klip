$ErrorActionPreference = "SilentlyContinue"
$nodeProc = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "urus-klip\\worker\\server.mjs" }
if (-not $nodeProc) {
  Start-Process -FilePath "node" -ArgumentList "C:\kerja\urus-klip\worker\server.mjs" -WorkingDirectory "C:\kerja\urus-klip\worker" -WindowStyle Hidden -RedirectStandardOutput "C:\kerja\urus-klip\worker\worker.log" -RedirectStandardError "C:\kerja\urus-klip\worker\worker.err.log"
}
$cfProc = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "klip-api.yml" }
if (-not $cfProc) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-klip\publik\klip-api.yml","--protocol","http2","--logfile","C:\kerja\urus-klip\publik\tunnel-klip.log","run","urus-klip" -WindowStyle Hidden
}
