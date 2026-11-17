# 无影云电脑

[English](./wuying-computers.md) | [简体中文](./wuying-computers.zh-CN.md)

Bot 可以把一台现有的[无影云电脑](https://www.aliyun.com/product/ecs/gws)（Windows 或 Linux）当作自己的电脑：
在上面执行命令（Windows 上是 PowerShell，Linux 上是云电脑自己的 shell）、读写文件、看屏幕、操作鼠标和键盘；你也可以在 Rakazo 里观看或接管屏幕。

## 整体结构

| 组成部分 | 作用 |
| --- | --- |
| ECD API（AccessKey） | 查询云电脑状态、开机、签发一次性的屏幕登录码 |
| 云电脑的 MCP 网关 | 执行命令、读写文件、截屏、发送鼠标和键盘输入 |
| 无影 Web SDK | 在电脑面板里显示实时画面，由 Rakazo 在 `/computer-screen/screen.html` 提供 |

每台 bot 电脑的 home 是云电脑上的一个文件夹：Windows 上是 `%USERPROFILE%\rakazo\<home>`，Linux 上是 `$HOME/rakazo/<home>`。文件保存在云电脑自己的磁盘上。
所有 bot 电脑共用这台云电脑，所以只有最后一台使用它的电脑停止时，Rakazo 才会关机；有电脑需要时再开机。删除 bot 电脑只会删掉它的 home 文件夹，不会删除云电脑本身。

任务开始时，Rakazo 会先看一眼云电脑，把环境告诉 bot：系统及版本、shell、命令的起始目录，以及 `python3`、`python`、`node`、`pip`、`pip3`、`npm`、`git`、`uv`、`ffmpeg`、`soffice`、`pandoc`（Windows 上还有 `py`）里哪些能直接用。
bot 需要的程序请装在云电脑上，并放进执行命令的那个用户的 PATH 里，这样 bot 不用先花几步去摸索环境。

bot 的文件以云电脑自己的磁盘为准。Rakazo 另外会为每个 home 留一份副本，在 bot 回复之后再做，所以工作区再大也不会拖慢回复。

## 准备工作

需要准备：

1. **一台无影云电脑**（Windows 或 Linux），已经创建好并**分配给一个终端用户**（例如便捷用户）。屏幕登录码就是为这个用户签发的。
2. **一个 RAM 用户的 AccessKey**，授予 `ecd:DescribeDesktops`、`ecd:StartDesktops`、`ecd:StopDesktops` 和
   `ecd:GetAuthCode` 权限，不要给更多。阿里云检查屏幕登录码用的是 `ecd:GetAuthCode`，不是 `appstream-center:GetAuthCode`。
3. **云电脑的 MCP 网关地址和 Bearer Token**。网关需要提供 `wuying-system-tool` 这组工具
   （`process_exec`、`fs_*`、`screen_capture`、`input_*`、`app_start`）。
4. **Web SDK 文件**。这些文件不在仓库里，构建或启动 web 前先下载固定版本，脚本会校验每个文件的 SHA-256：

   ```bash
   node scripts/wuying-web-sdk.mjs
   ```

## 在设置里配置

管理员不用改环境变量，就能把新电脑切换到无影。

1. 先把自己设成管理员：把账号邮箱写进 `.env` 的 `RAKAZO_ADMIN_EMAILS`，设置 `COMPUTER_SETTINGS_ENABLED=true`，然后重启 API。这个邮箱必须是已验证的。
2. 打开 **设置 → Computer**。
3. 在 **New computers run on** 里选 **Wuying**。
4. 填写云电脑 ID、终端用户 ID、地域（默认 `cn-hangzhou`）、AccessKey ID 和 Secret、MCP 网关地址和 MCP Token，然后点 **Save**。

保存前会先检查：AccessKey 能否查到这台云电脑并签发屏幕登录码；如果云电脑正在运行，MCP 网关能否响应。任何一项失败都不会保存。
连接信息用部署的 `ENCRYPTION_KEY` 加密保存，AccessKey Secret 和 MCP Token 保存后不会再显示。
以后只想改其他字段时，密钥字段留空即可，会继续使用已保存的值。换了 MCP 网关地址时，需要重新填写所有密钥。URL 和 Token 分别填写；网关必须使用 HTTPS 和公网地址。

选择 **Default** 会让新电脑回到 `SANDBOX_PROVIDER` 指定的沙箱，并删除已保存的无影连接；
还在无影上的电脑下次用到时会在默认沙箱上重新启动。

### 每个 bot 可以选择的云电脑

在部署表单下方，**设置 → Computer** 把账号能用的每台云电脑显示为一个图标，点 **+** 添加新的。
第一个图标是部署自带的电脑（上面管理员的选择，或 `SANDBOX_PROVIDER`）：每个账号的 bot 都能用，要改它在部署表单里改，不在这里改。
每个账号都可以添加自己的云电脑，其他人读不到连接信息。管理员添加时还能打开
**Share with everyone**：共享的云电脑会出现在每个账号的列表里，标有 **Shared**，只有管理员能修改。
点图标可以修改（密钥字段留空会继续使用已保存的值）或删除；它上面还有电脑在运行时不能删除，删除后选了它的 bot 回到默认的 Team Computer。

网页上，**Runs on** 在 bot 的 **Computer** 页签里、屏幕画面的正下方，用来选择云电脑；手机 App 上在 bot 的设置里；除了默认电脑之外还有别的可选时它才会出现。
同一个空间里选了同一台云电脑的 bot，共用那里的一台 Team Computer 和一个工作目录。
**Default** 是账号添加的第一台云电脑，没有的话就是部署自带的电脑，对应的图标标有 **Default**；账号有了自己的云电脑之后，部署自带的电脑也成为一个可选项。
共享空间只有一台 Team Computer，属于空间所有者，所以那里的 bot 在所有者的云电脑和共享云电脑里选，不管是谁在改设置。
Private Computer 始终用部署的电脑。改选另一台电脑会把 bot 搬过去，所以要先停止它的运行并释放屏幕。
Team Computer 会在下次启动时换过去，留在原来云电脑上的文件仍在那里。

只有部署提供电脑、并且 `SANDBOX_PROVIDER` 不是 `desktop` 或 `fake` 时，账号才能添加云电脑。

运维人员也可以直接在服务器上保存共享云电脑，不必把密钥输进浏览器。把表单要填的内容写进一个文件，从标准输入传给命令：

```sh
docker compose exec -T api node dist/cli/shared-cloud-computer.js admin@example.com < computer.json
```

```json
{ "name": "Ubuntu", "provider": "wuying", "values": { "desktopId": "ecd-...", "endUserId": "...", "regionId": "cn-hangzhou", "accessKeyId": "...", "accessKeySecret": "...", "mcpUrl": "https://.../mcp", "mcpToken": "..." } }
```

邮箱必须在 `RAKAZO_ADMIN_EMAILS` 里。连接的校验和加密与表单保存时相同。用同一个名字再保存一次会原地修改这台电脑，所以网关令牌变了之后重新保存，已选它的 bot 不受影响。

## 用环境变量配置

在 API 和 worker 上都设置 `SANDBOX_PROVIDER=wuying`，以及：

| 变量 | 说明 |
| --- | --- |
| `WUYING_ACCESS_KEY_ID` / `WUYING_ACCESS_KEY_SECRET` | RAM 用户的 AccessKey |
| `WUYING_REGION_ID` | 默认 `cn-hangzhou` |
| `WUYING_DESKTOP_ID` | 云电脑 ID |
| `WUYING_END_USER_ID` | 云电脑分配给的终端用户 |
| `WUYING_MCP_URL` / `WUYING_MCP_TOKEN` | 云电脑的 MCP 网关地址和 Bearer Token |

设置里保存的连接优先于这些环境变量，已经在无影上的电脑也会改用它。`SANDBOX_PROVIDER` 是 `desktop` 或 `fake` 时，设置里的选择不起作用。

## Linux 云电脑

添加 Linux 云电脑填的是同样的字段。Rakazo 向网关查询云电脑的 home 目录，根据结果判断它是 Windows 还是 Linux，不需要另外选择。

命令、文件、屏幕、鼠标和单个按键用的是和 Windows 上相同的网关工具。Linux 上的不同之处：

- 命令在云电脑用户自己的 shell 里执行（`$SHELL`，没有设置时用 `/bin/sh`）。
- bot 工作区里标记为可执行的文件会带上可执行权限。
- Ctrl+C 这类组合键由 `xdotool` 发送，所以云电脑需要 X11 会话并装有 `xdotool`。可以发送带 Super 键的组合键。
- 允许超过 50 秒的命令需要 `setsid`，超过 192 KB 的文件需要 `sha256sum`。Ubuntu 自带这两个命令。
- 屏幕打开时发送的附件，会从云电脑的下载文件夹（`xdg-user-dir` 给出的位置）里取用。

不能用的：**输入 ASCII 以外的文字**。Linux 上网关的文字输入不能输入中文、带重音的字母和表情，所以 Rakazo 会整段拒绝，而不是只输入一部分。bot 仍然可以用命令把任何文字写进文件。

## 屏幕隔离

SDK 的本地模式在屏幕页内加载 `/computer-screen/sdk/ASP/container.html`。屏幕页没有
`allow-same-origin`，其不透明来源无法匹配运行时的 `frame-ancestors 'self'`。
只有这个精确路径省略祖先限制与 X-Frame-Options；其他 `/computer-screen/` 路径仍限制为同源嵌入。
运行时仍受沙箱 CSP 限制，服务器不会给它发送凭据；屏幕登录码由已登录的应用传入。
只有嵌套运行时允许连接到 `*.wuying.aliyuncs.com` 任意端口的 TLS WebSocket，
因为云电脑登录票据可能指定 443 以外的网关端口。MCP 网关端口与此无关。

## 限制

- **Private Computer 也共用这台云电脑。** 无影没有按电脑分配的机器，所以无影上的 Private Computer 和用这个提供方的其他电脑共用同一台云电脑和同一个系统账号。
- **一台云电脑一个系统账号。** 用同一台云电脑的所有账号（包括所有用部署默认的账号）共用它的文件、屏幕、
  键鼠输入和命令环境，包括保存的命令凭据。只用来观看的屏幕登录码，在 Rakazo 之外也能操作云电脑。
  给每个人配自己的云电脑，或者只和彼此信任的人共用一台。
- **同一时间只能有一个人看屏幕。** 无影每个终端用户只允许一个会话。在第二个浏览器或无影客户端里打开同一台云电脑，
  会把另一边挤下线。屏幕断开后 Rakazo 最多每 30 秒自动重连一次；超过次数或标签页在后台时，会等你点**重新连接屏幕**。
- **网关的调用上限。** 每次调用最长 1 分钟、命令输出最多 16 KB、列目录最多 1000 项。允许超过 50 秒的命令会转到后台运行，
  输出写进 `%USERPROFILE%\rakazo\.runs`（Linux 上是 `$HOME/rakazo/.runs`），每秒读一次，照样能实时看到输出。
- **按键。** 单个按键直接走网关；Ctrl+A 这类组合键通过一个没有窗口的脚本调用 Windows SendKeys 发送，每次大约 1 秒，
  不支持 Win 键组合。Linux 上组合键由 `xdotool` 发送。
- **Linux 上只能输入 ASCII 文字。** 见 [Linux 云电脑](#linux-云电脑)。
- **不支持快照**，也不支持横向滚动。

## 常见问题

| 现象 | 原因和解决办法 |
| --- | --- |
| 电脑面板一直是空白 | 运行 `node scripts/wuying-web-sdk.mjs`，页面需要 `WuyingWebSDK.js` 和 `sdk/ASP/container.html` |
| 画面连上后很快断开 | 有另一个查看端占用了会话，关掉另一个面板或无影客户端 |
| 保存时提示 `Could not reach the Wuying desktop` | 检查 AccessKey 权限、地域和云电脑 ID；云电脑运行时，MCP 网关必须能响应 |
| Windows 上中文输出是乱码 | 命令没有经过 PowerShell。Rakazo 会把 PowerShell 的输出切换成 UTF-8，其他 shell 仍使用系统代码页 |
| Linux 上提示 `The keys were not sent` | 没有安装 `xdotool`，或者云电脑的会话不是 X11 |
| 设置里没有切换沙箱的选项 | 在 API 上设置 `COMPUTER_SETTINGS_ENABLED=true`；部署表单还需要管理员账号，检查 `RAKAZO_ADMIN_EMAILS`，并确认邮箱已验证 |
| 连接 OpenAI 或 Anthropic 时返回 `unsupported_country_region_territory` | 这是模型提供方的地区限制，与无影无关：rakazo 后端所在网络的出口地区不受支持 |

## 升级现有部署

静态屏幕页现位于 `/computer-screen/`。构建前重新运行 SDK 下载命令，将文件写入新目录。
API 每次生成新的登录票据，客户端使用当前屏幕路径，不需要回填数据库 URL。升级后重新打开电脑面板。

现有 Caddy 配置须将 `/wuying/sdk/ASP/container.html` 例外改为
`/computer-screen/sdk/ASP/container.html`，并在升级时重新加载配置。默认 updater 不重建 Caddy；
可在 `RAKAZO_UPDATE_SERVICES` 中加入 `caddy`，或手动重建。旧 matcher 会给新运行时添加
X-Frame-Options，阻止不透明来源的嵌套页面。
