param(
  [string]$Url = "",
  [ValidateSet("youtube", "gdrive", "upload")]
  [string]$Sumber = "youtube",
  [string]$File = "",
  [string]$Topik = "",
  [int]$Durasi = 60,
  [ValidateSet("9:16", "16:9", "1:1", "4:5")]
  [string]$Ratio = "9:16",
  [ValidateSet("480p", "720p", "1080p")]
  [string]$Kualitas = "720p",
  [ValidateSet("auto", "center", "blur_bg")]
  [string]$FokusWajah = "auto",
  [ValidateSet("kasual", "tegas", "minimal")]
  [string]$GayaSubtitle = "kasual",
  [int]$JumlahKlip = 3,
  [switch]$SimpanSumber,
  [switch]$Json
)

$ErrorActionPreference = "Stop"
$argsList = @("C:\kerja\urus-klip\buat-klip.mjs")
if ($Url) { $argsList += @("--url", $Url) }
if ($Sumber) { $argsList += @("--sumber", $Sumber) }
if ($File) { $argsList += @("--file", $File) }
if ($Topik) { $argsList += @("--topik", $Topik) }
$argsList += @("--durasi", $Durasi, "--ratio", $Ratio, "--kualitas", $Kualitas, "--fokus", $FokusWajah, "--subtitle", $GayaSubtitle, "--jumlah", $JumlahKlip)
if ($SimpanSumber) { $argsList += "--simpan-sumber" }
if ($Json) { $argsList += "--json" }

& node @argsList
exit $LASTEXITCODE
