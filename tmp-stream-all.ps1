param([string]$Language = "russian", [string]$Engine = "")
$root = "C:/Users/marti/Desktop/FrontierRnD/Test Files/Biblica Global Publishing"
$study = "$root/English IDML"
$sets = @{
  russian    = @("$root/BIBLE Files/Russian Full Bible", "01GEN-05DEU_rusNRT23-FB_lux#2", "06JOS-17EST_rusNRT23-FB_lux#2", "18JOB-22SNG_rusNRT23-FB_lux#2", "23ISA-39MAL_rusNRT23-FB_lux#2", "40MAT-42JHN_rusNRT23-FB_lux#2", "44ACT-66REV_rusNRT23-FB_lux#2")
  portuguese = @("$root/BIBLE Files/Portuguese Full Bible", "01GEN-05DEU_portuguese", "06JOS-17EST_portuguese", "18JOB-22SNG_portuguese", "23ISA-39MAL_portuguese", "40MAT_43JHN_portuguese", "44ACT-66REV_portuguese")
  marathi    = @("$root/BIBLE Files/Marathi Full Bible", "01GEN-05DEU_marathi", "06JOS-17EST_marathi", "18JOB-22SNG_marathi", "23ISA-39MAL_marathi", "40MAT-43JHN_marathi", "44ACT-66REV_marathi")
  french     = @("$root/BIBLE Files/French Full Bible", "01GEN-05DEU_french", "06JOS-17EST_french", "18JOB-22SNG_french", "23ISA-39MAL_french", "40MAT_43JHN_french", "44ACT-66REV_french")
  hindi      = @("$root/BIBLE Files/Hindi Full Bible", "01GEN_05DEU_hindi", "06JOS-17EST_hindi", "18JOB-22SNG_hindi", "23ISA-39MAL_hindi", "40MAT_43JHN_hindi", "44ACT-66REV_hindi")
  arabic     = @("$root/BIBLE Files/Arabic Full Bible", "01GEN-05DEU_Arabic", "06JOS-17EST_Arabic", "18JOB-22SNG_Arabic", "23ISA-39MAL_Arabic", "40MAT_34JHN_Arabic", "44ACT-66REV_Arabic")
}
$volumes = @("GEN-DEU", "JOS-EST", "JOB-SNG", "ISA-MAL", "MAT-JOHN", "ACT-REV")
$set = $sets[$Language]
$env:STREAM_ENGINE = $Engine
for ($i = 0; $i -lt 6; $i++) {
  Write-Output "=== $Language $($volumes[$i]) engine=$Engine"
  npx tsx tmp-stream-run.mts "$study/$($volumes[$i]).idml" "$($set[0])/$($set[$i + 1]).idml" $Language $volumes[$i]
}
