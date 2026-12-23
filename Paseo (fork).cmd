@echo off
rem Starts our fork of Paseo in its own window. The agents go on when it is closed.
rem   --web   in the browser instead; closing this console then stops everything
rem   --stop  closes the window and stops the agents
title Paseo (fork)
"D:\tools\node-v22.20.0-win-x64\node.exe" "%~dp0scripts\alpa\start.mjs" %*
if errorlevel 1 pause & exit /b 1
rem Long enough to read how to stop it.
if "%~1"=="" timeout /t 8 >nul
exit /b 0
