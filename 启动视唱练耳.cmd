@echo off
chcp 936 >nul
cd /d "%~dp0"

rem 清掉可能存在的 ELECTRON_RUN_AS_NODE。若该变量存在，Electron 会退化成
rem 纯 Node 运行、窗口起不来（某些开发工具/脚本会设置它）。
set ELECTRON_RUN_AS_NODE=

if not exist "node_modules\electron\dist\electron.exe" (
    echo.
    echo   [缺少运行环境] 没有找到 Electron 程序文件。
    echo   请在这个文件夹里打开命令行，执行：
    echo       npm install
    echo.
    pause
    exit /b 1
)

rem --disable-gpu   纯 2D 界面 + 音频，不需要显卡；可避开显卡驱动导致的
rem                 透明窗口黑屏、闪烁、GPU 进程崩溃起不来。
rem --no-sandbox    部分电脑上 Chromium 进程沙箱会被安全软件拦截。本程序
rem                 只加载本地文件、不加载任何网络内容，关掉没有风险。
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." --disable-gpu --no-sandbox
exit
