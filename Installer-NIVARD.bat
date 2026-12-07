@echo off
chcp 65001 >nul
title NIVARD BTP Gestion - Installation
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js nest pas installe. Installez la version LTS depuis https://nodejs.org puis relancez ce fichier. & pause & exit /b 1)
echo Installation des composants (quelques minutes)...
call npm install || (echo Echec de npm install. & pause & exit /b 1)
call npm run installation
pause
