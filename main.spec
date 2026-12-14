# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all

block_cipher = None

_ort_datas, _ort_binaries, _ort_hidden = collect_all("ortools")

a = Analysis(
    ["main.py"],
    pathex=[],
    binaries=_ort_binaries,
    datas=[("ui", "ui"), ("scripts", "scripts")] + list(_ort_datas),
    hiddenimports=[
        "webview",
        "webview.platforms",
        "webview.platforms.edgechromium",
        "webview.platforms.winforms",
        "bottle",
        "proxy_tools",
        "clr_loader",
        "pythonnet",
        "openpyxl",
        "backend",
        "backend.api",
        "backend.solver",
        "backend.app_state",
        "backend.school_files_api",
        "backend._cp_debug",
    ]
    + list(_ort_hidden),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "pytest", "numpy.tests", "PIL", "IPython", "django", "sqlalchemy"],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Order",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon='icon.ico',
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="Order",
)