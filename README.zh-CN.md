# Zotero Local Batch Writer

[English](README.md) · [版本记录](CHANGELOG.md) · [测试范围](docs/TESTING.md)

将文献批次加入本地队列，等待 Zotero 数据库空闲后按顺序处理。

## 安装 v2.1.1

1. 检查插件声明的 Zotero 版本范围 **10.0 – 10.***。
2. 下载 [XPI 安装包](dist/zotero-local-batch-writer-2.1.1.xpi)。在 Zotero 中打开「工具 → 插件」，点击齿轮，选择「从文件安装插件」，选中 XPI。
3. 如有提示，重启 Zotero。首次试用建议使用独立测试配置，停用功能重叠的旧版，避免重复命令。

## 使用方法

适用于 macOS 或 Linux，需要 Python 3.11 以上版本和支持文件锁、硬链接的本地文件系统。XPI 负责消费队列，提交任务需保留 `scripts/writer.py`。可先运行 `python3 scripts/test.py`，用四类虚构样例离线测试。

正式使用请阅读[队列指南](docs/QUEUE.md)。用已有个人库分类的 key 初始化，准备真实输入后依次执行 `check`、`validate`，确认后再用 `enqueue`。只提交可信文件，每个队列仅供一个 Zotero 配置使用。`~/ZoteroLocalBatchWriter` 中的备份、快照和回执可能含有私人数据，并占用较大磁盘空间。

插件可创建分类、条目、关联和期刊笔记。Zotero Linter 和 Actions & Tags 的配置会影响批量优化，未安装时可使用标准保存流程。

## 构建与校验

准备 Python 3.11 以上版本和 Node.js 20 以上版本，在仓库根目录运行以下命令。构建只使用 Python 标准库，离线测试需要 Node.js。

```sh
python3 scripts/build.py
python3 scripts/test.py
```

构建脚本仅打包 [src](src/) 下明确列出的文件。测试会将 XPI 与源码逐一比对。刚下载的文件可用 `shasum -a 256 -c SHA256SUMS` 检查。插件 ID 与安装包哈希见 [version.json](version.json)。

公开版使用独立 ID，采用手动更新。清单中的 `.invalid` 为保留占位地址。授权和分发说明见 [NOTICE.md](NOTICE.md)。
