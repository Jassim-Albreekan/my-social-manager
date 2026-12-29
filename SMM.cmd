@echo off
setlocal
set "SMM_NODE=%~dp0runtime\node.exe"
if not exist "%SMM_NODE%" set "SMM_NODE=node.exe"
"%SMM_NODE%" "%~dp0src\launch.ts"
if errorlevel 1 pause
