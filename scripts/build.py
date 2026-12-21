"""Create a deterministic installable XPI from the allowlisted src/ files."""
from pathlib import Path
import hashlib, json, zipfile, io, sys
ROOT = Path(__file__).resolve().parents[1]
FILES = ['bootstrap.js', 'manifest.json']
def build():
    source = ROOT / "src"
    meta = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    assert meta['manifest_version'] == 2 and meta['applications']['zotero']['id']
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        for name in sorted(FILES):
            f = source / name
            if not f.is_file() or f.is_symlink() or f.resolve().parent != source.resolve():
                raise ValueError(name)
            entry = zipfile.ZipInfo(name, date_time=(2026,1,1,0,0,0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, f.read_bytes(), compress_type=zipfile.ZIP_STORED)
    return result.getvalue(), meta["version"]
if __name__ == "__main__":
    blob, version = build()
    out = ROOT / "dist" / ("zotero-local-batch-writer-" + version + ".xpi")
    if "--check" in sys.argv:
        if out.read_bytes() != blob:
            raise SystemExit("Rebuild differs from the archived XPI")
    else:
        out.parent.mkdir(exist_ok=True)
        out.write_bytes(blob)
    print(hashlib.sha256(blob).hexdigest(), out.name)
