# 墨鉴｜长篇小说人物侧写工坊

批量上传小说或粘贴多段长文本。人物侧写优先呈现相貌、身高体型、衣着打扮、说话方式和代表台词，并保留分阶段侧写及原文证据。景色与建筑模式逐段扫描书稿，直接输出关键词和原文描述。

## Windows 图形界面

双击 Windows x64 便携版 `AutoSumz-Windows-x64.exe`。启动器会打开默认浏览器里的本地界面；不必另外安装 Node.js，也不必登录。使用期间保持启动器和分析页开启。关闭启动器时本机服务会退出。

1. 点右上角「模型设置」，填入兼容 Chat Completions 的 API 地址（如以 `/v1` 结尾）、模型名和 API Key，然后点「测试连接」和「保存设置」。
2. 批量选择 TXT / Markdown，或分次粘贴长文本。也可以点「使用示例片段」先试一次。
3. 选「人物侧写」，输入人名。默认的标准精读聚焦姓名和别名附近；第一人称小说或需要逐段扫描时选「深度通读」。只要景色与建筑描述时，不必输入人名。
4. 点「保存并开始精读」。完成后可以看分阶段的相貌、身高体型、衣着、说话方式、原文台词和证据，也能导出 Markdown 或 JSON。点「我的历史」可回看、复用或删除以前的任务。

## 从源码启动

需要 Node.js 22.13 或更新版本。前端由本机 Node.js 服务提供，不需要 Cloudflare、Workers、Wrangler 或托管账户。

```bash
npm ci
npm run local
```

打开终端输出的地址（默认 `http://127.0.0.1:3000`）。已经构建过时可以直接用 `npm start`；端口冲突时用 `npm start -- --port 3001`。

## 命令行脚本

源码目录运行一次 `npm ci` 和 `npm run build`，之后无需启动图形界面。PowerShell 7 示例：

```powershell
$env:AUTOSUMZ_API_KEY = Read-Host '模型 API Key' -MaskInput
$env:AUTOSUMZ_BASE_URL = 'https://api.openai.com/v1'
$env:AUTOSUMZ_MODEL = 'gpt-4.1-mini'
npm run analyze -- --character '萧炎' --deep --out '萧炎.md' 'G:\Books\第一卷.txt' 'G:\Books\第二卷.txt'
npm run analyze -- --descriptions --json --out '景物.json' 'G:\Books\第一卷.txt'
Remove-Item Env:AUTOSUMZ_API_KEY
```

用 `npm run analyze -- --help` 查看选项。省略 `--out` 会将报告写到标准输出，进度走标准错误；已有报告不会被覆盖。`--nsfw` 与界面开关相同，默认关闭。命令行只生成报告，不写入界面的历史。需要可重定向的纯标准输出时可直接运行 `node dist/cli.mjs ...`，避免 npm 的运行提示。

## 数据、隐私与限制

- Windows 的书稿、进度和结果存在 `%LOCALAPPDATA%\AutoSumz\history.sqlite`，源码版与便携版共用。macOS 使用 `~/Library/Application Support/AutoSumz`，Linux 使用 `${XDG_DATA_HOME:-~/.local/share}/autosumz`。可通过 `AUTOSUMZ_DATA_DIR` 指定其他目录。旧版托管或开发环境的历史不会自动导入。
- 本机服务只绑定 `127.0.0.1`。API Key 只存于当前页面内存或 CLI 环境，不写入历史。若选择在线模型，参与分析的片段会发送到你配置的服务；仅运行在本机并不等于离线推理。
- 支持 UTF-8 与 GB18030 的 TXT / Markdown，最多 12 份、单份 20 MB、总计 60 MB。模型需支持 `/chat/completions` 与 JSON object 输出。
- 关闭页面会中断正在运行的界面任务，历史保留最后一次已保存的进度；可以从历史重新载入原文。深度通读会产生更多模型调用。
- NSFW 开关只影响提取结果，不改写书稿，也不阻止输入片段发送给模型。开启后可以中性地整理成年人相关事实，不引用露骨原文。关键设定仍需对照原文核实。

## 打包 Windows x64

在 Windows x64、Node.js x64 和系统自带的 .NET Framework 上运行：

```powershell
npm ci
npm run package:windows
Start-Process .\outputs\AutoSumz-Windows-x64.exe -ArgumentList '--verify' -Wait -PassThru
```

生成的文件是 `outputs/AutoSumz-Windows-x64.exe`。单文件包含 Node.js 运行时和界面资源。当前便携构建没有代码签名；只运行从可信来源取得且校验通过的文件。

## 验证

```bash
npm run lint
npm run typecheck
npm test
```

## License

[MIT](LICENSE) © 2026 Catseel
