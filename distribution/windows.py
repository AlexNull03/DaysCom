"""Build a new Windows development bundle from the runtime and a small resource allowlist."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
IGNORE=shutil.ignore_patterns('__pycache__','*.pyc','*.pyo','*.pdb','*.log','.env*','*.key','*.pfx','*.db','*.sqlite*',
                              'dev_prompts','key','src.kimi','test-results','user-data','node_modules','.git','tests','test')


def tree(source, dest, ignore=IGNORE):
    shutil.copytree(source,dest,ignore=ignore)


def build(folder):
    if sys.platform!='win32' or sys.version_info[:2]!=(3,12) or Path(sys.prefix).resolve()!=(ROOT/'.dayscom-venv').resolve():
        raise RuntimeError('请使用当前工程独立的 .dayscom-venv Python 3.12 解释器。')
    if folder.exists():
        raise FileExistsError('目标目录已经存在，请为本次构建使用新的名称。')
    if not (ROOT/'dist/index.html').is_file():
        raise FileNotFoundError('请先运行 npm run build')
    browser_runtime=ROOT/'artifacts/browser-use/runtime'
    if not (browser_runtime/'browser_use-1.0.12.dist-info').is_dir():
        raise FileNotFoundError('请按 README 安装独立 Browser Use 运行组件。')
    for exe in ('ffmpeg','ffprobe'):
        if (ROOT/'ffmpeg/bin'/f'{exe}.exe').stat().st_size<1000000:
            raise ValueError('请先拉取 FFmpeg 大文件。')
    runtime=Path(sys.base_prefix)
    tree(ROOT/'node_modules/electron/dist',folder,shutil.ignore_patterns('default_app.asar'))
    (folder/'electron.exe').rename(folder/'DaysCom.exe')
    app=folder/'resources/app'
    app.mkdir(parents=True)
    meta=json.loads((ROOT/'package.json').read_text(encoding='utf-8-sig'))
    (app/'package.json').write_text(json.dumps({
        'name':'DaysCom', 'version':meta['version'], 'main':'desktop/main.cjs',
        'license':meta['license'],
    }),encoding='utf8')
    shutil.copyfile(ROOT/'LICENSE',app/'LICENSE')
    for name in ('desktop','dist','ffmpeg'):
        tree(ROOT/name,app/name)
    (app/'service').mkdir()
    tree(ROOT/'service/dayscom',app/'service/dayscom')
    shutil.copyfile(ROOT/'service/requirements.txt',app/'service/requirements.txt')
    shutil.copyfile(ROOT/'service/requirements-browser.txt',app/'service/requirements-browser.txt')
    tree(browser_runtime,app/'browser-runtime',shutil.ignore_patterns('bin','__pycache__','*.pyc','*.pyo',
        '*.pdb','*.log','.env*','*.key','*.db','*.sqlite*','dev_prompts','key','src.kimi','test-results',
        'user-data','node_modules','.git','tests','test'))
    python=app/'runtime'
    python.mkdir()
    for name in ('python.exe','python3.dll','python312.dll','vcruntime140.dll','vcruntime140_1.dll','LICENSE.txt'):
        shutil.copyfile(runtime/name,python/name)
    tree(runtime/'DLLs',python/'DLLs')
    tree(runtime/'tcl',python/'tcl')
    tree(runtime/'Lib',python/'Lib',shutil.ignore_patterns('site-packages','idlelib','ensurepip','test','tests','__pycache__','*.pyc','*.pyo'))
    tree(Path(sys.prefix)/'Lib/site-packages',python/'Lib/site-packages',
         shutil.ignore_patterns('pip','pip-*.dist-info','__pycache__','*.pyc','*.pyo','*.pdb','*.log'))
    # Isolate the bundled interpreter from global and per-user Python search paths.
    (python/'python312._pth').write_text('Lib\nDLLs\nLib/site-packages\n../service\nimport site\n',encoding='ascii')
    forbidden={'src.kimi','dev_prompts','key','.git','node_modules','test-results','profiles-v1'}
    for file in folder.rglob('*'):
        if file.is_symlink() or file.is_junction() or forbidden.intersection(file.relative_to(folder).parts):
            raise RuntimeError('发现非发布资源。')
    subprocess.run([str(python/'python.exe'),'-B','-s','-X','utf8','-c',
                    'import sys,tkinter,agents,dayscom.rpc,keyring,win32api;assert sys.flags.no_user_site;print(type(keyring.get_keyring()).__name__)'],
                   check=True,cwd=folder,env={key:value for key,value in os.environ.items() if not key.startswith('PYTHON')})
    with TemporaryDirectory(prefix='dayscom-package-browser-') as home:
        worker=subprocess.run([str(python/'python.exe'),'-I','-S','-B','-X','utf8',
            str(app/'service/dayscom/browser_use_worker.py'),str(app/'browser-runtime')],
            input='',encoding='utf-8',capture_output=True,check=True,timeout=12,cwd=home,
            env={**os.environ,'BH_HOME':home})
        if json.loads(worker.stdout).get('ready') is not True:
            raise RuntimeError('包内 Browser Use 组件未能启动。')


def archive(folder, portable=False):
    output=folder.with_name(folder.name+'.zip')
    with zipfile.ZipFile(output,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=3) as package:
        for file in sorted(folder.rglob('*')):
            if file.is_file() and '__pycache__' not in file.parts and file.suffix!='.pyc':
                package.write(file,file.relative_to(folder.parent))
        if portable:
            package.writestr(f'{folder.name}/DaysCom.portable',b'DaysCom portable data mode\n')
    with zipfile.ZipFile(output) as package:
        if package.testzip():
            raise RuntimeError('压缩包校验失败。')
    with output.open('rb') as stream:
        print(output,hashlib.file_digest(stream,'sha256').hexdigest())


def portable_archive(folder):
    portable=folder.with_name(folder.name+'-Portable')
    if portable.exists() or portable.with_suffix('.zip').exists():
        raise FileExistsError('便携版已存在。')
    tree(folder,portable)
    try:
        archive(portable,portable=True)
    finally:
        # Created above under release/ from the verified application bundle.
        shutil.rmtree(portable)


def installer(folder, version, compiler):
    output=folder.with_name(folder.name+'-Setup.exe')
    if output.exists():
        raise FileExistsError('安装版已存在。')
    if not (folder/'DaysCom.exe').is_file():
        raise FileNotFoundError('请先构建免安装版本。')
    subprocess.run([str(compiler),f'/DReleaseVersion={version}',f'/DBundle={folder}',f'/F{output.stem}',
                    f'/O{folder.parent}',str(ROOT/'distribution/DaysCom.iss')],check=True,cwd=ROOT)
    if not output.is_file():
        raise FileNotFoundError(output)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    action=parser.add_mutually_exclusive_group()
    action.add_argument('--archive',action='store_true')
    action.add_argument('--portable',action='store_true')
    action.add_argument('--installer',type=Path,metavar='ISCC_EXE')
    parser.add_argument('--revision',help='同版本修订的独立产物后缀，例如 repair1')
    args=parser.parse_args()
    version=json.loads((ROOT/'package.json').read_text(encoding='utf-8-sig'))['version']
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+',version):
        raise ValueError('package.json 的版本号须为主版本.次版本.修订号。')
    if args.revision is not None and not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,23}',args.revision):
        parser.error('--revision 仅支持 1–24 个小写字母、数字和连字符，且须以字母或数字起始。')
    suffix=f'-{args.revision}' if args.revision else ''
    folder=(ROOT/'release'/f'DaysCom-{version}{suffix}').resolve()
    if folder.parent!=(ROOT/'release').resolve():
        raise ValueError('发布目录必须位于 release 内。')
    if args.archive:
        archive(folder)
    elif args.portable:
        portable_archive(folder)
    elif args.installer:
        installer(folder,version,args.installer.resolve(strict=True))
    else:
        build(folder)
