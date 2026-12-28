@echo off
setlocal
set "NODE_BIN=%_ROBAN_NODE_BIN%"
if "%NODE_BIN%"=="" set "NODE_BIN=node"
set "ELECTRON_RUN_AS_NODE=1"
"%NODE_BIN%" -e "process.stdout.write((process.env._ROBAN_ASKPASS_SECRET || '') + '\n')"
