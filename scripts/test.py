"""Offline tests. Only the Python standard library and Node are needed."""
import subprocess,sys,json,os,zipfile,tempfile,hashlib,shutil,ast
from pathlib import Path
root=Path(__file__).resolve().parents[1]
os.chdir(root)
subprocess.run([sys.executable,"-B","scripts/build.py","--check"],check=True)
bundle,=list((root/'dist').glob('*.xpi'))
with zipfile.ZipFile(bundle) as z:
    assert z.testzip() is None
    for n in z.namelist():
        assert z.read(n)==(root/'src'/n).read_bytes()
for file in (root/'src').glob('*.js'):
    subprocess.run(['node','--check',str(file)],check=True)
for file in root.rglob('*.py'):
    ast.parse(file.read_text(encoding='utf8'))
subprocess.run(['node','tests/test.cjs'],check=True,env=dict(os.environ,TEST_PYTHON=sys.executable))
