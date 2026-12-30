---
id: ADESK-US-226
title: 暂停 Claude 编码，Mica 与桌面改以远程文件夹和远程应用为主
status: Done
priority: High
epic: ADESK-EPIC-006
created: 2026-12-30
updated: 2026-12-30
tags: [application, remote, claude, coding, gateway, macos]
dependsOn: []
capabilities: []
---

# 用户故事：暂停 Claude 编码，Mica 与桌面改以远程文件夹和远程应用为主

## 作为/我想要/以便

**作为** 只想远程使用文件和应用的用户
**我想要** Mica 和桌面不再要求我了解模型、密钥和 Claude 编码
**以便** 装好就能共享文件夹和应用

原来 Mica 的启动页把「Claude 编码」和「远程窗口」并列，设置里有模型和密钥；桌面默认提供 cladue。现在默认构建里都没有了，代码和数据保留。

2026-12-29 负责人要求暂时放弃原有的 Claude 控制代码（[D-37](../../decisions.md#d-37远程文件夹与远程应用是核心功能)）。2026-12-30 确认做法是隐藏入口、保留代码，方便以后恢复。

## 范围边界

### In Scope

- **Mica**：主界面只有远程文件夹和远程窗口，不出现模型、密钥和编码设置，也不再下载 Claude Code。
- **桌面**：cladue 从程序坞、启动台、聚焦搜索和顶栏「网关」中隐藏；登记远程目标时不再列出编码和回显。
- **已有数据**：网关那台电脑上的对话记录，桌面里的登记和配对，都保留，不迁移、不删除。
- **恢复办法**：用一个构建开关恢复全部入口，写进网关开发说明。

### Out of Scope

- 删除 cladue、编码网关和回显的代码与测试。
- 远程终端：它不依赖 Claude，保留入口。
- [本地模型聊天](../desktop/ADESK-US-133-local-chat.md)：与远程编码无关，不受影响。

## 验收标准

| #   | 前置条件                                                   | 操作                                             | 预期结果                                                                                                     | 状态 |
| --- | ---------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---- |
| 1   | 全新安装的 Mica，电脑上没有 Claude Code，也没有模型密钥    | 首次启动并开启服务                               | 不询问模型和密钥，不下载 Claude Code；主界面只有远程文件夹和远程窗口                                         | ✅   |
| 2   | 旧版 Mica 配置过模型、项目和桌面来源                       | 升级后启动                                       | 能正常启动，桌面来源不变；旧的编码配置留在原处，不显示、不使用、不清除                                       | ✅   |
| 3   | 全新的桌面                                                 | 查看程序坞、启动台、聚焦搜索、顶栏「网关」和帮助 | 没有 cladue 和 Claude 编码的入口与说明；远程窗口和远程终端照常可用                                           | ✅   |
| 4   | 旧桌面把 cladue 固定在程序坞，关闭时窗口还开着，有对话记录 | 升级后打开桌面                                   | 不留空图标，不恢复出打不开的窗口，不报错；登记和配对仍在本地库里。对话记录一直存在网关那台电脑上，桌面不碰它 | ✅   |
| 5   | 旧桌面登记过只授权编码的目标                               | 打开「设置 → 远程目标」                          | 登记保留，说明编码已暂停，可以补选其他能力或删除；连接和配对照常                                             | ✅   |
| 6   | 暂停后的 Mica                                              | 绕过界面直接请求编码和回显                       | 网关不提供这些能力，明确拒绝                                                                                 | ✅   |
| 7   | 按说明打开恢复开关构建                                     | 启动 Mica 和桌面，跑现有的编码回归               | 入口恢复，原有对话记录可见，回归通过                                                                         | ✅   |
| 8   | 使用键盘或读屏                                             | 走完 AC#1、AC#5                                  | 每一步都能只用键盘完成，文案中英双语                                                                         | ✅   |

状态符号：⬜ 未开始 / ⚠️ 进行中或有保留 / ✅ 通过

验收证据见[台账](../../plans/ADESK-US-226-evidence.md)。编码相关的网关测试和浏览器回归在带编码的构建上继续跑，CI 也跑，避免代码在暂停期间坏掉。

## 技术笔记

- 桌面和 Mica 各有一个构建开关，做法见[恢复 Claude 编码](../../../apps/gateway/DEVELOPMENT.md#恢复-claude-编码)。默认产物里没有编码的界面和脚本，不是运行时隐藏。
- 命令行版网关不受开关影响：操作者配置了模型凭据就提供编码能力，默认构建的桌面不使用它。
- 登记目标后可以用「添加能力…」补加，不用删了重登。旧登记里的编码授权留着，恢复后直接能用。
- 默认构建的桌面第一次打开时，会把固定在程序坞里的 cladue 去掉。恢复后要重新固定。
- 目标登记和能力声明用的是 [US-210](ADESK-US-210-remote-app-simulation-and-scheduling.md) 已交付的阶段 A。本故事不涉及它的局域网部分，故不列为硬依赖。
- 受影响的故事：[US-213](ADESK-US-213-remote-coding-client.md) 和 [US-214](ADESK-US-214-working-tree-overlay-sync.md) 暂停；[US-217](ADESK-US-217-cladue-settings-and-quit.md) 和 [US-218](ADESK-US-218-cladue-remember-pairing.md) 保持已完成，行为随 cladue 一起隐藏。

## 实现文件

- [apps/gateway/src/features.mts](../../../apps/gateway/src/features.mts)、[build-ui.mjs](../../../apps/gateway/native/build-ui.mjs) — Mica 的开关，服务与界面各一处
- [text.js](../../../apps/gateway/native/ui/text.js)、[en.js](../../../apps/gateway/native/ui/en.js) — Mica 界面的中英文
- [apps/web/src/app/features.ts](../../../apps/web/src/app/features.ts)、[project.json](../../../apps/web/project.json) — 桌面的开关与构建配置
- [desktop-apps.ts](../../../apps/web/src/app/services/desktop-apps.ts)、[application-registry.ts](../../../apps/web/src/app/services/application-registry.ts)、[window-layout-model.ts](../../../apps/web/src/app/services/window-layout-model.ts) — 应用登记、程序坞与窗口恢复
- [remote-targets.ts](../../../apps/web/src/app/services/remote-targets.ts)、[remote-target-pane.ts](../../../apps/web/src/app/apps/settings/panes/remote-target-pane.ts) — 目标能力与「添加能力…」

## References

- [D-37 远程文件夹与远程应用是核心功能](../../decisions.md#d-37远程文件夹与远程应用是核心功能)
- [ADESK-EPIC-006 远程文件夹与远程应用](../../epics/ADESK-EPIC-006.md)
