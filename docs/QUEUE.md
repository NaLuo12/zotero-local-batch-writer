# Queue guide · 队列接入

## Offline example · 离线示例

```sh
python3 examples/demo.py sample-input
python3 scripts/test.py
```

The generator creates a new folder only. Keep fictional data outside the live queue. The tests run in a temporary home and never open Zotero. The demo generator is the reference for all four JSON shapes.

示例生成器只创建新目录。请将虚构数据留在队列之外。测试使用临时用户目录，不打开 Zotero。四种 JSON 结构可直接查看 [demo.py](../examples/demo.py)。

## Setup · 初始化

Use an existing eight-character personal collection key, such as the last segment of a personal collection link. Run from the repository root. Replace the placeholder before use.

从个人库目标分类链接末尾取得 8 位集合 key。先替换下方占位符，再从仓库根目录运行。

```sh
python3 scripts/writer.py init YOUR_KEY
python3 scripts/writer.py status
```

The first command creates `~/ZoteroLocalBatchWriter/parents.json` mapping rss, web, nature and journal to the key. Edit this local file for different parents before submission. Start Zotero with the XPI enabled for status, validation and writes. The plugin checks the actual parent during write planning.

首次配置会将四类任务映射到同一父集合。可在提交前修改本机配置，分别指定父集合。状态查询、队列校验与入库需要启动 Zotero 并启用插件。实际父集合在计划写入时核验。

## Input · 输入

Paths below are relative to `~/ZoteroLocalBatchWriter/`. Replace the sample date with the batch date. The scan format tag `2.2.0` identifies the input schema, independent of the XPI version. Producers must prepare these files. Literature Desk reports alone are insufficient.

下列路径以该用户目录为根。日期改为任务实际日期，扫描格式标记 `2.2.0` 与插件版本独立。提交方需要生成对应输入，仅提供 Literature Desk 报告无法直接入队。

| Kind | Batch | Required files |
|---|---|---|
| rss | RSS_300101 | `inputs/RSS_300101/RSS_300101_{scan,scan.pending,candidates}.json` and `inputs/state/rss.json` |
| web | Web_300101 | `inputs/Web_300101/json/{fixed,fixed.pending,native_input}.json` and `inputs/state/web.json` |
| nature | Nature_300101 | `inputs/Nature_300101/Nature_300101_candidates_audit.json` |
| journal | Journal_300101 | `inputs/journal/run_300101_100000/candidates.json` and `notes/Overview_300101/Overview_300101.md` |

RSS requires genuine feed IDs and keys in the current library. RSS and Web timestamps use UTC+8 to determine the day. The producer maintains the cursor and should advance it only after reviewing the receipt. For journal jobs add `--run run_300101_100000 --note Overview_300101`. The Markdown needs a matching heading, bold count and a 12-column table with one row per paper. Each batch uses a series marker such as `Nature 2030-01-01`.

RSS 必须匹配本库实际订阅条目。RSS 和 Web 按 UTC+8 判定日期，由上游程序在核对回执后推进游标。期刊任务需补上运行目录与笔记参数。Markdown 首行需含版本标识，正文包含加粗的文章数和 12 列表格，每篇一行。

## Review before writing · 写入前复核

Use the following commands with real, reviewed data. Replace the example batch and job ID. `check` reads and hashes local files. `validate` queues a format and content check. Wait for `validated` and verify the target before proceeding. This check skips database planning and backup.

请使用已复核的真实输入，替换示例批次和任务 ID。`check` 在本地读取并计算哈希，`validate` 将内容校验任务入队。校验阶段不会执行数据库去重计划或备份。等到回执显示 `validated` 并核实目标集合后再执行写入。

```sh
python3 scripts/writer.py check nature Nature_300101
python3 scripts/writer.py validate nature Nature_300101
python3 scripts/writer.py result JOB_ID --wait 60
```

**Writes to Zotero · 下列 enqueue 会触发正式入库**

```sh
python3 scripts/writer.py enqueue nature Nature_300101
python3 scripts/writer.py list --all
python3 scripts/writer.py result WRITE_JOB_ID --wait 120
```

Identical submissions reuse a receipt. The worker checks hashes and collection settings, waits through transactions, synchronization, backups or locks, and considers DOI, title and source-specific matches. A database backup precedes a modifying batch. Review `written`, `duplicate`, `error` or `verify_required` in the receipt. If a commit may have occurred, inspect the collection and backup before retrying. Only pending jobs can be cancelled using `cancel JOB_ID`. Never publish the runtime folder.

重复提交会复用回执。插件会复核哈希与父集合配置，在事务、同步、备份或锁定期间等待，按 DOI、标题和来源规则去重。写入前会备份数据库。遇到 `verify_required` 或已有提交记录时，先检查集合和备份，避免盲目重试。仅等待中的任务可以取消。请勿公开运行目录。
