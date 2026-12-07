@echo off
chcp 65001 >nul
title NIVARD BTP Gestion - Sauvegarde
cd /d "%~dp0"
call npm run sauvegarde
if "%1"=="" pause
