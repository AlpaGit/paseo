@echo off
rem Starts our fork of Paseo and opens it in the browser. Close this window to stop it.
title Paseo (fork)
"D:\tools\node-v22.20.0-win-x64\node.exe" "%~dp0scripts\alpa\start.mjs"
if errorlevel 1 pause
