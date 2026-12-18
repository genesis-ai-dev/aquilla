$out = "tmp-stream-compare.txt"
"" | Out-File -Encoding utf8 $out
foreach ($lang in @("portuguese", "marathi", "french", "hindi")) {
  powershell -ExecutionPolicy Bypass -File tmp-stream-all.ps1 -Language $lang -Engine stream 2>&1 | Out-File -Append -Encoding utf8 $out
}
foreach ($lang in @("portuguese", "marathi", "french", "hindi")) {
  powershell -ExecutionPolicy Bypass -File tmp-stream-all.ps1 -Language $lang -Engine splice 2>&1 | Out-File -Append -Encoding utf8 $out
}
"DONE" | Out-File -Append -Encoding utf8 $out
