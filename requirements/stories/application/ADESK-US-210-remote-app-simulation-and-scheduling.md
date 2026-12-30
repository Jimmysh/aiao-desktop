---
id: ADESK-US-210
title: 远程目标登记、能力声明与连接会话
status: In Progress
priority: High
epic: ADESK-EPIC-006
created: 2026-11-22
updated: 2026-12-30
tags: [application, remote, simulator, scheduler, claude, finder, network]
dependsOn: [ADESK-US-201, ADESK-US-202, ADESK-US-206, ADESK-US-207]
capabilities: []
---

# 用户故事：远程目标登记、能力声明与连接会话

## 作为/我想要/以便

**作为** 在桌面使用授权远程机器的用户，**我想要** 登记目标并查看其能力和连接状态，**以便** 在远程文件夹、远程窗口和终端中选对同一台机器。

## 范围边界

### In Scope

- **远程目标登记**：登记用户明确授权的远程机器，保存名称、系统环境、网关地址与用户确认的能力声明。
- **删除登记**：「已保存的目标」中每个目标都能删除。确认前显示名称和地址；确认后断开该登记的连接，清除对应的本机配对记录，不删除远程文件，也不影响其他登记。
- **补加能力**：登记后可以用「添加能力…」补上没勾选的能力，同样要确认授权；已有的连接和配对不变。
- **连接会话底座**：连接、断开、重连和结束会话；清楚显示目标身份、能力、连接状态与失败原因，为远程文件夹、远程窗口、远程终端和已暂停的 Claude 编码提供共同的目标标识与连接入口。
- **异机连接**（阶段 B）：图形版 Mica 能在本人选定的局域网地址上提供 HTTPS 服务，另一台电脑的桌面可以连接、断线重连。
- **键盘、读屏与双语**：远程目标管理界面提供键盘等效操作与读屏可达，文案随 [ADESK-US-132](../desktop/ADESK-US-132-desktop-i18n.md) 与 D-29 中英双语。
- **安全与审计基础**：目标只在用户明确登记后可用；会话操作关联目标与会话标识，不允许未授权目标被伪装为已连接。

### Out of Scope

- Claude Code 客户端与会话操作（由 [ADESK-US-213](ADESK-US-213-remote-coding-client.md) 承接）。
- 工作区 overlay 回显与提交清理（由 [ADESK-US-214](ADESK-US-214-working-tree-overlay-sync.md) 承接）。
- 远程终端（由 [ADESK-US-215](ADESK-US-215-remote-terminal.md) 承接）。
- 远程文件夹由 [ADESK-US-219](ADESK-US-219-remote-files.md) 与 [ADESK-US-223](ADESK-US-223-remote-folder-sharing-and-sync.md) 承接。
- 使用远程机器的网络出口和跨会话调度：没有立项，见[后续方向](../../future-requirements.md#已立项的新方向)。
- 单个应用窗口的画面与操作由 [ADESK-US-220](ADESK-US-220-remote-window.md) 承接；整台远程桌面与通用设备转发不在本故事范围内。
- 未经用户授权的远程机器、任意公网代理和隐藏的远程网络转发。

## 交付阶段

| 阶段 | 范围                                 | 关闭判据        | 依赖                           | 状态 |
| ---- | ------------------------------------ | --------------- | ------------------------------ | ---- |
| A    | 远程目标登记、能力声明与连接会话底座 | AC#1～AC#5 通过 | US-201、US-202、US-206、US-207 | ⚠️   |
| B    | 图形版 Mica 的局域网服务与异机连接   | AC#6、AC#7 通过 | 阶段 A；两台真实电脑           | ⚠️   |

阶段 B 于 2026-12-30 加入。图形版 Mica 的局域网服务原来分别写在 US-213 阶段 B 和 US-220 阶段 C，编码暂停后统一放在这里，远程文件夹、远程窗口和终端的局域网档都依赖它。

远程文件夹已另立故事，本故事只为它提供 `files` 能力声明与登记勾选。远程窗口另立 [ADESK-US-220](ADESK-US-220-remote-window.md)，新增的能力声明与登记勾选随那个故事交付，不影响本故事关闭。阶段 B 需要两台真实电脑的证据，本机网关测试不能替代。Claude 会话单独由 US-213 验收。

## 验收标准

| #   | 前置条件                                        | 操作                             | 预期结果                                                                                                                                   | 状态 |
| --- | ----------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| 1   | 用户尚未登记远程目标                            | 打开远程目标管理                 | 可登记目标名称、系统环境、网关地址与明确授权的能力声明                                                                                     | ✅   |
| 2   | 已登记目标                                      | 查看目标列表                     | 显示身份、系统环境、能力声明与连接状态，目标可被明确区分                                                                                   | ✅   |
| 3   | 目标在线或不可达                                | 连接、断开、重连或结束会话       | 状态与失败原因准确；连接失败不会伪装为已连接                                                                                               | ⚠️   |
| 4   | 已登记目标并创建连接会话                        | 查看目标与会话关联               | 会话标出登记目标的唯一身份；未经登记和授权的目标不能建立可用会话                                                                           | ⚠️   |
| 5   | 已保存一个或多个目标                            | 选择「删除」，取消或确认         | 取消时保留登记；确认后仅移除该目标，刷新仍生效，可重新登记                                                                                 | ✅   |
| 6   | 图形版 Mica 已安装                              | 开启局域网服务，选择地址和证书   | 默认只监听本机；只能选这台电脑的私有地址，必须有证书并指定桌面来源；缺一项时说明原因，不退回到不加密的连接；界面显示监听的地址，可随时关闭 | ✅   |
| 7   | 两台真实电脑在同一局域网，Mica 已开启局域网服务 | 登记、配对、断网再恢复、撤销配对 | 能连接，恢复后重新核对授权；撤销后立即断开；证书不受信任、浏览器拒绝访问局域网、地址不可达分别说明原因                                     | ⬜   |

状态符号：⬜ 未开始 / ⚠️ 进行中或有保留 / ✅ 通过

AC#6 由 `aiao-desktop-gateway:test` 的 [lan.spec.mjs](../../../apps/gateway/test/lan.spec.mjs) 和 `browser-test` 验证，用法见 [Mica 说明](../../../apps/gateway/README.md#如何从另一台电脑连接)。AC#7 要两台真实电脑，还没有做。

运行 `pnpm nx run aiao-desktop:gateway-browser-test` 和 `gateway-coding-browser-test` 复验登记、关联、配对和撤销。授权的跨机目标需要单独验收连接、断开与重连。 [验收记录与原始结果](../../plans/ADESK-US-210-evidence.md)。

AC#5：[codingEnvironment.deleteRemote](../../../apps/e2e/src/groups/coding-environment.mjs) 验证配对与删除互斥、取消、确认、环境列表和刷新；[a11y.remoteTargets.deleteByKeyboard](../../../apps/e2e/src/groups/a11y.mjs) 验证仅授文件管理的目标、按钮名称、键盘操作与焦点返回。补加能力由 [a11y.remoteTargets.addByKeyboard](../../../apps/e2e/src/groups/a11y.mjs) 和[远程窗口用例](../../../scripts/gateway-browser/remote-window.spec.mjs)验证：加好「远程窗口」后不用重新配对就能打开。[网关浏览器回归](../../../scripts/gateway-browser/coding/remote-targets.spec.mjs) 验证同名目标和已连接目标的删除。

## 技术笔记

目标身份由登记记录确定，不从远程自报名称推断。能力声明与当前连接状态分开保存；失去连接不能继续表示目标在线。远程凭据不写入桌面备份。

图形版 Mica 的局域网服务和本机监听二选一：开启后只提供 HTTPS，关闭后只监听本机。没有同时开两个入口，因为网关一次只接一个桌面，两个入口会让人分不清连的是哪一个。证书由本人提供，Mica 不自己签发：另一台电脑仍要手动信任它，自签省不掉最麻烦的一步，还多一把要保管的签发私钥。

原来认为阶段 B 的手动配对要等 [US-221](ADESK-US-221-gateway-pairing-code.md) 的短码。图形版 Mica 现在用 16 个字符的长期配对码（[D-38](../../decisions.md#d-38mica-的配对码长期有效桌面记住本机配对)），可以照着屏幕手抄，所以局域网里先用同一个码。

## 实现文件

「设置 → 远程目标」承载目标登记，顶栏「网关」、Finder「网络」和「远程窗口」可直接进入该页。登记数据通过桌面偏好写锁保存（[remote-targets.ts](../../../apps/web/src/app/services/remote-targets.ts)）；配对、连接、断开、重连与会话身份由 [gateway-connections.ts](../../../apps/web/src/app/services/gateway-connections.ts) 承担，同机回环已验收，跨机待实测。图形版 Mica 的局域网服务在 [lan.mts](../../../apps/gateway/src/lan.mts) 和 [native/ui/lan.js](../../../apps/gateway/native/ui/lan.js)。

## References

- [ADESK-EPIC-006 远程文件夹与远程应用](../../epics/ADESK-EPIC-006.md)
- [ADESK-US-202 集成应用的运行宿主](ADESK-US-202-integrated-app-runtime.md)
- [ADESK-US-206 应用懒加载与统一系统能力](ADESK-US-206-lazy-app-runtime-and-host-capabilities.md)
