@echo off
cd /d "%~dp0"
start "" http://localhost:3000
if not exist node_modules call npm ci --ignore-scripts
node server.js
pause
