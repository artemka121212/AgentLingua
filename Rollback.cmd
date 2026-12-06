@echo off
chcp 65001 >nul
title TRA Translator - Rollback
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Rollback.ps1" %*
