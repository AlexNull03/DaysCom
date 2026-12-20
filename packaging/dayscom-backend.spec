# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_data_files, collect_submodules
import os

hiddenimports = collect_submodules("agents") + collect_submodules("dayscom") + [
    "keyring.backends.Windows", "docx", "pptx", "pypdf", "pymupdf", "reportlab", "xlsxwriter",
]
datas = collect_data_files("agents") + collect_data_files("tzdata") + collect_data_files("reportlab")

a = Analysis(
    [os.path.join(SPECPATH, "backend_entry.py")],
    pathex=[os.path.abspath(os.path.join(SPECPATH, "..", "backend", "src"))],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    runtime_hooks=[],
    excludes=["pytest", "pytest_asyncio"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, a.binaries, a.datas, [],
    name="dayscom-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
)
