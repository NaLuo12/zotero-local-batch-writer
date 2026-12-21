# Zotero Local Batch Writer

[简体中文](README.zh-CN.md) · [Change history](CHANGELOG.md) · [Test scope](docs/TESTING.md)

Queue validated literature batches for a personal library and let Zotero process them when idle.

## Install v2.1.1

1. Check the declared Zotero range **10.0 – 10.***. The interface includes Chinese labels.
2. Download [zotero-local-batch-writer-2.1.1.xpi](dist/zotero-local-batch-writer-2.1.1.xpi). In Zotero, open Tools → Plugins, use the gear menu and choose Install Plugin From File. Select the XPI.
3. Restart if prompted. Use a separate test profile for the first run. Disable overlapping editions to avoid duplicate commands.

## First run

Use macOS or Linux with Python 3.11+ and a local filesystem supporting file locks and hard links. The XPI is the worker. Keep `scripts/writer.py` for submitting jobs. Run `python3 scripts/test.py` to try four fictional batches entirely offline.

For actual use, read the [queue guide](docs/QUEUE.md). Initialize with an existing personal collection key, prepare real input, then use `check` and `validate` before `enqueue`. Only submit trusted files. Use one Zotero profile per queue. Backups, snapshots and receipts in `~/ZoteroLocalBatchWriter` can contain private library data and use considerable disk space.

The plugin can create collections, items, links and journal notes. Optional Zotero Linter and Actions & Tags settings influence batch optimizations. Standard saves are available without those add-ons.

## Build and verify

Use Python 3.11+ and Node.js 20+ from the repository root. The build uses the Python standard library. Node runs the offline checks.

```sh
python3 scripts/build.py
python3 scripts/test.py
```

The build reads only the listed files under [src](src/). The test checks the XPI against those files. For a pristine download, run `shasum -a 256 -c SHA256SUMS` before editing. See [version.json](version.json) for the extension ID and XPI hash.

Manual updates only. This edition uses its own ID. The manifest's reserved `.invalid` address is a placeholder. See [NOTICE.md](NOTICE.md) for licensing and distribution notes.
