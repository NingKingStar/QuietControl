# 2026-12-27 直连控制器测试记录

在仓库根目录运行 `node .\experiments\rust-pilot\verify-records.mjs` 核对本批记录。[换设备复测](../../TESTING.md) · [实验方法、限制和历次结果](../../DUAL.md)

主对照来自 `run-5e5ad91b236947f8bf1a88f21e67ef9f`，Rust 摘要以 `8f3fd31d4b45` 开头。该次额外使用了 `-ExistingGrant`。新设备默认跳过这项本机授权核验。干净副本快速测试另行编译，摘要见 [smoke.json](checks/smoke.json)。

| 数据 | 内容与边界 |
|---|---|
| [主报告](comparison.json) · [原始对照](controls/) · [CPU 采样](controls/load.csv) | 两种控制器各完成 30 次任务，各有 1 次系统字号取整。21 对文件相同。主对照共 68 份焦点报告，19,468 次采样，无任务前台或焦点命中 |
| [第一轮](workflows/round-1.json) · [第二轮](workflows/round-2.json) · [第三轮](workflows/round-3.json) | 每轮 10 类任务，保留双方逐项耗时、操作、结果和焦点记录。归档前已核对单项报告和每轮汇总一致 |
| [长空闲](checks/workspace/) · [短测](checks/workspace-short/) · [首次失败](checks/workspace-ebusy/) | 双应用、最小化、恢复和重连。长测约 120 秒没有控制请求，20 个观察时段都有画面变化。首次授权文件写入遇到 EBUSY，测试改用原子替换后复测 |
| [观看开销](checks/watch/summary.json) · [逐轮数据](checks/watch/) | 八轮交错，观看开关各 96 次操作，分别统计耗时、私有内存、CPU 和传输量 |
| [已有窗口](checks/borrow/) · [虚拟按钮](checks/buttons/) · [首次](checks/buttons-first/) · [复跑](checks/buttons-repeat/) | 前两份按钮记录各观察到一个已退出子进程，保留原计数。最后一份未遗漏子进程 |
| [快速测试](checks/smoke.json) | 从暂存源码导出的空构建目录使用 PATH 工具链和已有 Cargo 缓存。记录两组通过项及各自焦点采样 |
| [WebView2](checks/webview.json) | 根据离线样例控制台输出人工整理。默认配置失败。获准的临时窗口站中三次成功均依赖应用提供预览。独立于主对照 |
| [历史批次](history/) · [应用耗时](history/application-traces.json) | 包括早期失败和旧构建。应用记录只保留测量结果，不能按序号推断具体应用，也不计入本轮汇总 |

归档保留用于分析的进程号、时间、摘要和相对目录标识。可执行文件路径已缩短为文件名。未收录本机授权、临时用户配置、原始截图、第三方应用副本和其他项目源码。JSONL 是观看状态和像素变化计数，不能回放画面。校验脚本只检查记录结构与部分统计关系，无法重新生成原始画面或证明其他设备上表现相同。
