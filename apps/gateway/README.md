# Mica

## 在 Mac 上安装图形版

在 Aiao Desktop 顶栏的 **网关** 里下载，cladue 的 **设置 → 工作区** 里也有。也可直接下载 0.4.2 轻量测试版：[Apple 芯片](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/Mica-0.4.2-macos-arm64.dmg) · [Intel](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/Mica-0.4.2-macos-x64.dmg) · [SHA-256 校验表](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/SHA256SUMS)。需要 macOS 13.5 或更高版本。测试版只有 ad-hoc 签名，未经 Apple 公证。系统阻止打开时，先核对校验表，再到「系统设置 → 隐私与安全性」点「仍要打开」。Developer ID 签名与公证等正式产品 1.0 再定（[D-36](../../requirements/decisions.md#d-36远程窗口的范围与授权边界)）。

> 下面按 0.7.0 说明。0.7.0 还没有发布，上面的下载链接仍是 0.4.2：旧版每次启动都会换配对码，60 秒内有效，应用也要先打开才能勾选。

1. 在「关于本机」确认芯片类型。打开对应 DMG，将 **Mica** 拖入「应用程序」，再从那里启动。无需手动安装 CLI。首次启动时，等待「准备运行环境」完成，服务会自动启动。
2. 在这台 Mac 的浏览器里打开 Aiao Desktop，到「设置 → 网络」添加目标：填 Mica「配对」页显示的连接地址（默认 `http://127.0.0.1:4414`），勾选要用的能力，例如「远程窗口」。
3. 点桌面顶栏的「网关」，或「远程窗口」标题栏右侧的「网关」，选刚添加的目标，填入 Mica「配对」页的配对码，点「连接」。
4. 以后打开桌面就会自动连上，断线也会自己重连，直到你在 Mica 更换配对码。

关掉 Mica 的窗口后服务继续运行，点程序坞图标可以再打开；按 ⌘Q 才停止服务。

### 配对码会变吗？

不会。Mica 第一次打开时生成配对码并保存，之后一直是同一个。只有点「配对 → 更换…」才会变，可以随机换一个，也可以自己写。更换后旧码和现有连接立即失效，每个桌面要用新码再连接一次。

- 知道配对码的人，能从这台 Mac 的浏览器连接 Mica，不要发给别人。连上以后也看不到任何窗口，远程窗口仍要你在 Mica 里开启。
- 默认只允许 `https://desktop.aiao.io` 配对。使用其他桌面时，在「设置 → 允许配对的桌面」填写浏览器地址栏的协议、域名和端口，例如 `http://localhost:4410`。清空这一项后，任何来源的网页拿到配对码都能连接。
- 网关一次只接一个桌面。在另一个标签页或浏览器里点「在这里继续」，原来的那个就会断开。
- 桌面只为登记在本机的目标记住配对码。不想再记着，点「网关 → 忘记配对码」。
- 配对码和其他设置在 `~/.aiao-gateway/mica.json`，只有你能读。模型 API Key 不保存，重新打开 Mica 后要再填。

### 怎样启用 Claude 编码？

在 Mica 的「Claude 编码」页点「开始设置」。不用编码时不必打开这一页。

1. 选择认证方式：「本机 Console」使用这台 Mac 上的 Claude Console 开发者登录；「API Key」要确认 Base URL 并填写密钥。按需选择允许访问的 Git 项目目录。
2. 点「启用 Claude 编码」。服务会重启，桌面自动重新连接，正在开启的远程窗口会关闭。模型请求可能产生费用。
3. 历史默认保留，与 CLI 共用，不能同时占用同一工作区。

### 如何在 Mica 里检查模型？

在「Claude 编码」页的「模型检查」。0.4.0 不含此功能，请先更新到 0.4.2。

1. 选择本机 Console，或填写可信的 Base URL 和 API Key。无需启动服务、配对桌面或选择项目。服务运行时也可以检查，此时使用已启动的配置。
2. 点「读取模型列表」查看模型 ID、数量和耗时。此操作不发送推理消息。API Key 模式读取 `GET /v1/models`，最多显示 100 个模型；Console 模式显示 SDK 的目录。读取成功并不代表账户有权调用所有模型。
3. 选中一个模型，点「测试模型」并核对名称。点「确认发送」才会发出简短的测试消息，**可能产生 API 费用**。Esc 或「取消」不发送。测试不发送项目和历史对话，不会更改桌面当前选择的模型。

检查失败时，先看卡片上的说明。目录返回 HTTP 401 或 403 时核对凭据和权限；404 时检查 Base URL 是否多写了 `/v1`，以及服务是否提供模型目录；429 时检查限流和额度。更换凭据或地址后需重新读取。

### 已配对，在哪里看模型？

在 cladue 消息框右下角或「设置 → 模型」查看。使用旧版 **0.4.0** 且在 Mica 指定了 Git 项目目录时，先在消息框下方选择工作文件夹，网关才会读取模型。若显示「无法读取模型列表」，请检查 Mica 的登录状态或 API Key 和 Base URL，再点「刷新模型列表」。Base URL 不需要附加 `/v1/models`。

### 如何让桌面查看和操作这台 Mac 上的窗口？

查看需要 Mica 0.4.2 或更高版本，用鼠标和键盘操作需要 0.6.0 或更高版本，应用列表里的拖入添加和启动应用需要 0.7.0。目前只支持在同一台 Mac 上使用。

1. 在 Mica 的「远程窗口」页点「添加应用」，从已安装的应用里搜索，或点「从访达选择…」。也可以把应用从「访达」直接拖进窗口。应用不用先打开。
2. 选「只看」或「查看和操作」，再选时长（1、4 或 8 小时），点「开启远程窗口」。首次使用按提示在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」允许 Mica；要操作窗口时，还要在「辅助功能」里允许。
3. 在桌面打开「远程窗口」，里面就是这台 Mac 开放的应用。点图标打开它的窗口。开启为「查看和操作」时，没有在运行的应用会自动打开；「只看」时要先在 Mac 上打开它。

开启期间，菜单栏一直显示提示，写明正在被谁查看、能不能操作，并可以随时停止。到期、更换配对码、停止服务、退出 Mica 或重启电脑后自动关闭。应用名单、时长和方式会记住，下次由你再点一次开启。开启期间增减应用当场生效。

登记目标时没有勾选「远程窗口」的，不能补加这项能力：先删除，再重新登记并勾选。删除会断开它现有的连接，桌面也会忘记它的配对码，以及为它保存的文件传输记录、离线文件列表、cladue 的检出和最近文件夹。Mac 上的文件不受影响。

要在桌面看微信，在 Mica 里添加微信，再从「远程窗口」、顶栏「网关」或启动台的「远程微信」打开。

开启为可操作后，在桌面这样用：

- 打开后就像本机应用：没有工具栏，点击和键盘都直接作用于那个窗口。拖动边角、填满桌面、最小化和还原时，Mac 上的窗口跟着变。红色按钮只是停止查看，不会关掉 Mac 上的窗口。
- 应用新开的窗口，例如在微信里双击会话，在桌面上也是一个新窗口；关掉它，Mac 上的那个也会关掉。最多同时看 8 个。
- 中文用你自己这边的输入法打，候选框跟着那边的光标，组好字再送过去。按 **⇧Esc** 把键盘交还桌面。
- 菜单栏的「远程」菜单写明正在看哪台 Mac、能不能操作，也可以从这里回到这个应用的窗口列表。
- 浏览器自己占用的快捷键（⌘W、⌘N、⌘T、⌘M、⌘H、⌘Q）在菜单栏的「发送按键」里。
- 操作不会移动 Mac 的指针，也不会抢走正在用的应用。打开右键菜单或下拉菜单时，macOS 会把那个窗口提到最前，同一台 Mac 上会盖住浏览器，点一下浏览器即可回来。同一台 Mac 上，浏览器不要进入 macOS 全屏，也不要和那个窗口放在不同的桌面空间，否则看不到画面。
- 有人查看期间，Mac 的屏幕会保持点亮。

- **对方能看到所选应用的全部窗口**，包括里面的消息、文件和密码。应用名单用来减少误选，不是隔离：编辑器自带的终端也会被看到。允许操作后，对方可以像坐在这台 Mac 前一样使用这些应用，包括发消息、改文件，以及在编辑器的终端里执行命令。
- 系统设置、Mica 自己，以及已知的终端和密码管理软件不能添加。名单不可能齐全：看到其他终端或密码管理软件时，不要添加。
- 开启和选应用只能在这台 Mac 上做，桌面没有远程开启的入口。
- 测试版使用临时签名，更新 Mica 后可能要重新授权屏幕录制和辅助功能。

### 首次启动需要联网吗？

DMG 约 9–10 MiB，包含界面、网关和 SDK 的 JavaScript 部分，不含 Node.js 和 Claude Code 二进制文件。Mica 分别检查这两个组件，优先使用签名、架构和版本符合要求的本机程序，其次使用已校验的缓存。两项都满足时，准备环境不需要联网。模型请求仍需能连接所配置的服务。

- 本机复用要求发行方签名及当前架构，Node.js 26.x，Claude Code 2.1.x 且不低于 2.1.346。检查 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 及 nvm 和 Volta 的默认 Node 版本目录。不加载 shell 配置，脚本包装器和未经发行方签名的版本不会被执行。
- 缺少兼容版本时，Mica 自动下载 Node.js（约 29–31 MiB）和 SDK 对应的 Claude Code（约 142–153 MiB）。两项都缺时合计不超过约 185 MiB。页面显示当前组件、下载源和进度；失败请检查网络与磁盘空间，点「重试」，已经装好的组件不用重下。
- 下载源按系统时区排先后，不查询 IP 归属地。每秒不到 256 KiB 持续 15 秒，或连接中断，就换下一个源并接着已下载的部分继续；全都慢时再来一轮，只要还在传就等它下完。

  | 系统时区 | Node.js                                     | Claude Code                                              |
  | -------- | ------------------------------------------- | -------------------------------------------------------- |
  | 中国大陆 | `cdn.npmmirror.com` → 华为云 → `nodejs.org` | `registry.npmmirror.com` → 华为云 → `registry.npmjs.org` |
  | 其他地区 | `nodejs.org` → `cdn.npmmirror.com` → 华为云 | `registry.npmjs.org` → `registry.npmmirror.com` → 华为云 |

- 下载归档及解压后的程序都要符合安装包内的 SHA-256。缓存位于 `~/Library/Application Support/io.aiao.gateway/runtime/`，不修改系统安装和 PATH。退出 Mica 后可以删除该目录回收空间；下次启动时会按需重新下载。

### 已登录 Claude，为什么还要密钥？

- 本机模式使用通过校验的 Claude Code 的 `auth status --json` 检测默认位置 `~/.config/anthropic` 的 Console 档案。已安装 Claude Code 的用户可运行 `claude auth login --console`；已安装 Anthropic CLI 也可用 `ant auth login` 创建开发者档案。完成后在「Claude 编码」页点「重新检测」。检测只表明本机有登录记录，不验证网络、额度或模型权限。Console 按 API 用量计费。[官方认证说明](https://code.claude.com/docs/en/authentication)
- Claude.ai 订阅与 Console 开发者登录不同。只检测到普通 Claude Code 登录时，网关会提示切换，不会提取订阅凭据。官方 CLI 与 SDK 负责认证，网关只接收状态、保留隔离工作区，模型列表由 SDK 提供；本机模式不允许自定义模型地址。[Claude Code 凭据使用限制](https://code.claude.com/docs/en/legal-and-compliance)
- API Key 模式在密钥上方预填官方 Base URL `https://api.anthropic.com`，无需加 `/v1`。只填写可信的 HTTPS 地址或本机 HTTP 地址，不得包含账号、密码、查询参数或片段。点「恢复官方地址」即可还原。**密钥会发给该地址**，改地址会清空密钥。密钥仅在 Mica 内输入，不写入网关配置。运行中登录失效不会自动换用其他凭据。

### 在桌面配置 Base URL

安装 Mica 后，在本机配对页或「设置 → 工作区」展开「配置 API 地址」，只填公开地址，再点「在 Mica 中确认」。浏览器询问时允许打开 Mica。如果浏览器未打开应用，可在 Mica「Claude 编码」页的「API Key」里手动填写。

`aiao-mica://configure` 链接只传递 `base`，不传密钥或配对信息。任何来源都可能打开此类链接，请在 Mica 核对完整地址再点「使用此地址」或「忽略」。服务运行时需先停止；确认后仍需重新输入密钥再启用。

图形版只监听 `127.0.0.1`，不运行 CLI 的 HTTP 管理页。Tauri 仅允许包内主窗口通过专用命令启动、管理与停止网关、选择目录和应用。需要常驻运行或局域网 HTTPS 的机器使用下方 CLI。

## 构建与发布 Mac 测试版

在 macOS 安装 Xcode 命令行工具、仓库指定的 Rust 和 Node，准备好 pnpm 依赖及 `aarch64-apple-darwin`、`x86_64-apple-darwin` 两个 Rust target。在仓库根运行：

```bash
pnpm nx run aiao-desktop-gateway:native-test
pnpm nx run aiao-desktop-gateway:native-pack
MICA_CHECK_DOWNLOADS=1 pnpm nx run aiao-desktop-gateway:native-smoke # 可选：从空缓存实测官方源和每个镜像
pnpm nx run aiao-desktop-gateway:native-publish --dry-run
pnpm nx run aiao-desktop-gateway:native-publish
```

`native-ui` 用 Vite 将 UI SDK 的 Web Components 与页面脚本打进 `dist/apps/gateway-ui/`，无需网络加载组件。`browser-test`、`native-test` 和 `native-pack` 都使用该产物。`native-pack` 从官方源获取校验值固定的 Node 及锁文件指定的 SDK 平台包，验证架构和签名，将版本、来源、大小、归档与程序摘要写入安装包的 `runtime.json`。原生程序留在构建缓存，不进 DMG；单个 DMG 超过 10 MiB 时构建失败。只分发 `dist/apps/gateway-native/` 的两份 DMG 和 `SHA256SUMS`，不分发 Cargo 中间产物。

发布前 `native-smoke` 只读挂载当前架构的 DMG，默认复用本机构建归档验证安装、缓存和本机优先级，用真实 SDK 对接本机模型替身。`--dry-run` 不写远端。实际发布使用发布者本机的 Wrangler 登录，只向专用公开 R2 桶 `aiao-gateway-downloads` 的版本目录上传这三个文件，逐个从公开地址下载复核。大文件按段回读，核对每段范围、总大小和按原顺序拼接的 SHA-256。已发布的版本不可用不同内容覆盖；更新时改 `native/src-tauri/Cargo.toml` 版本，先发布并验证，再同步桌面下载链接、冒烟和本文档。`r2.dev` 地址用于测试分发，桌面网页发布是独立步骤。

## CLI 安装包

Node 26+ 安装包，服务在无交互终端时也能运行。默认管理页为 `http://127.0.0.1:4413/`，桌面连接地址为 `http://127.0.0.1:4414`。

### 打包与运行

在仓库里构建 tarball 后，把它复制到目标机器。在目标机器执行安装和启动。

```bash
pnpm nx run aiao-desktop-gateway:pack
npm install --global ./aiao-desktop-gateway-0.2.0.tgz
aiao-gateway serve
```

tarball 生成在 `dist/apps/`。`serve` 在前台运行，接收 `SIGTERM` 或 `SIGINT` 后关闭服务。

1. 打开启动日志里的管理页，从同一日志所指路径读取 `admin-token` 并登录。默认状态目录为 `~/.aiao-gateway`，也可用 `AIAO_GATEWAY_STATE_DIR` 指定绝对路径。
2. 设置桌面来源、可选的 Git 工作树和历史目录。桌面来源默认是 `https://desktop.aiao.io`。本地静态桌面可将来源改为 `http://127.0.0.1:4411`。保存后重启生效。
3. 在服务环境配置 `ANTHROPIC_API_KEY` 或 `ANTHROPIC_AUTH_TOKEN`。可选 `ANTHROPIC_BASE_URL`。也可通过 `AIAO_CODING_MODEL_ENV` 使用已有的私有模型凭据文件。用 `aiao-gateway doctor` 检查配置格式和模型凭据是否已提供。
4. 重启后在桌面「设置 → 远程目标」登记网关地址并勾选编码，然后配对。未配置固定码时，在管理页生成一次性配对码。新配对会替换旧连接。

本机 cladue 需要自动恢复连接时，可在服务环境或私有模型凭据文件配置 `AIAO_GATEWAY_PAIRING_CODE`。保持同一个回环地址，用固定配对码成功连接一次即可；直接填写本机端口和从「远程目标」登记的回环网关都支持。一次性配对码和异机网关仍需手动配对。

可用 `AIAO_GATEWAY_ADMIN_PORT` 和 `AIAO_GATEWAY_LOOPBACK_PORT` 设置端口。Git 工作树功能需要 `git`，并沿用现有网关对工作树的校验。

## 共享文件夹给自己的桌面或脚本

启动前设置 `AIAO_SHARED_FOLDERS`（只读）或 `AIAO_SHARED_FOLDERS_WRITABLE`（可读写），值是绝对路径，多个用 `:` 分隔。只共享文件夹时不需要模型密钥。安装版和仓库里的本机入口都支持；Mica 图形界面还没有这个设置。

在网页桌面里使用：Finder 侧栏打开「网络」（⌘K），添加这台电脑并勾选「文件管理」，输入配对码，就能看到共享的文件夹。那台电脑装有 Git 时，还能在 Finder 里初始化仓库、提交、推送和拉取。对文件夹点右键，选「用 Aiao Code 打开」，就能直接改代码和提交。也可以用脚本访问，见[接口说明](SHARED-FOLDERS.md)。

## 一个网关连接多个 Git 项目

在管理页的「Git 项目根目录」填入绝对路径，例如 `/srv/projects`，清空「单个 Git 工作树」，保存并重启。也可以在首次启动时设置 `AIAO_CODING_PROJECTS_ROOT`。更新到支持项目选择的桌面版本后，在 cladue 配对并从窗口顶部选择项目。新增克隆后点「刷新 Git 项目」。

网关递归扫描目录，跳过符号链接和 `node_modules`。普通克隆、本地仓库与 Git worktree 都可使用，仓库需要至少一个提交。每个项目都有独立的会话历史，默认保存到服务账户的 `~/.claude/projects/aiao-coding-<标识>/` 并在重启后保留。管理页可指定独立的历史目录；仅临时运行可设置 `AIAO_CODING_TEMPORARY_HISTORY=1`。切换项目时带回该项目在当前桌面连接中的草稿。GitHub 回显和同步需要符合条件的 GitHub 来源。

## Linux 常驻与局域网接入

包中有 `deploy/aiao-gateway.service`。创建 `aiao-gateway` 专用系统用户，按实际安装位置调整 `ExecStart`。把环境变量写到 `/etc/aiao-gateway/environment` 并设为 `0600`，然后安装服务单元并运行 `systemctl enable --now aiao-gateway`。

管理页始终绑定目标机器的回环地址。可用 SSH 转发管理端口，例如 `ssh -L 4413:127.0.0.1:4413 operator@gateway-host`，然后访问本机的 `127.0.0.1:4413`。令牌文件由服务用户持有，通过目标机器上的受权账户读取。

异机桌面使用 HTTPS 连接。设置 `AIAO_GATEWAY_BIND` 为选定的私有 IPv4 地址，设置 `AIAO_GATEWAY_CERT`、`AIAO_GATEWAY_KEY` 为 PEM 文件路径。证书须包含目标 IP 且被客户端浏览器信任。数据端口由 `AIAO_GATEWAY_PORT` 指定，默认 `8443`。桌面来源须是精确的 HTTPS Origin。
