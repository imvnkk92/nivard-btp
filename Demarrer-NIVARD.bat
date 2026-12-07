@echo off
chcp 65001 >nul
title NIVARD BTP Gestion
cd /d "%~dp0"
if not exist ".env" (echo Le logiciel nest pas encore installe : lancez dabord Installer-NIVARD.bat & pause & exit /b 1)
rem Mise a jour : installe les dependances si package.json a change (nouvelle version copiee)
fc /b package.json node_modules\.nivard-package.json >nul 2>&1 || (echo Mise a jour des composants, patientez... & call npm install && copy /y package.json node_modules\.nivard-package.json >nul)
if not exist "dist\web\index.html" call npm run build
start "" /b cmd /c "timeout /t 5 >nul & start http://localhost:3000"
call npm start
pause
