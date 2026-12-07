@echo off
chcp 65001 >nul
powershell.exe -NoProfile -Command "Unregister-ScheduledTask -TaskName 'SideDeck Update' -Confirm:$false; Write-Host 'Автооновлення SideDeck вимкнено.'"
pause
