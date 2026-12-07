# Ставить завдання Windows «SideDeck Update»: git pull при вході в систему і раз на 30 хвилин.
$ErrorActionPreference = 'Stop'
$name = 'SideDeck Update'
$vbs = Join-Path $PSScriptRoot 'run-hidden.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30)
$logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$opts = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
$desc = 'Оновлює розширення SideDeck для Vivaldi з GitHub (git pull).'
try {
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon, $every) -Settings $opts -Description $desc -Force | Out-Null
  $how = 'при вході в Windows і раз на 30 хвилин'
} catch {
  # без прав адміністратора тригер «при вході» іноді заборонений — лишаємо лише повтор кожні 30 хв
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $every -Settings $opts -Description $desc -Force | Out-Null
  $how = 'раз на 30 хвилин (і після ввімкнення ПК, якщо запуск пропущено)'
}
Start-ScheduledTask -TaskName $name
Write-Host "Готово: SideDeck оновлюватиметься $how." -ForegroundColor Green
Write-Host "Журнал: $(Join-Path $PSScriptRoot 'update.log')"
