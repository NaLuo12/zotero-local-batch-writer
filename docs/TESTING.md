# Verification · Zotero Local Batch Writer 2.1.1

Run `python3 scripts/test.py` from the project root. It verifies deterministic XPI reconstruction, ZIP integrity, source equality, JavaScript syntax and Python parsing, then executes [the offline tests](../tests/test.cjs).

## Cases

All four input formats, validation, stale data and changed parent rejection, submission order, cancellation, repeated submission, duplicate planning against a mock database and a busy-sync indicator.

## Manual checks still needed

Use a disposable profile and a genuine, reviewed batch. Confirm the backup, resulting membership and receipt. Repeat the same batch before connecting a production producer.

These checks do not certify live Zotero behavior, third-party services or performance. No real library, account credentials or network access is required for the offline suite.

离线测试覆盖构建、文件一致性、语法和上述模拟用例。真实 Zotero 安装、外部服务与性能仍需按实际环境验证。
