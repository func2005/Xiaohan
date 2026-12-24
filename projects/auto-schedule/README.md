# 单店排班工作台

本地单店周排班工具。支持按周和按日编辑班次、设置禁排与休息、调整岗位需求曲线、管理班次模板、生成班表和查看季度工时。

## 直接使用

1. 使用本地构建生成的 Windows x64 便携包。历史 v1.0.0 压缩包不含本次修复。
2. 在 Windows 10/11 x64 上完整解压至可写目录，双击 `AutoSchedule\Start-AutoSchedule.cmd`。无需另装 Node.js、Python 或求解器。
3. 保持命令窗口打开，在浏览器访问 [本地工作台](http://127.0.0.1:4173)。使用完毕后按 Ctrl+C 停止服务。若端口冲突，可在启动前用 PowerShell 设置 `$env:PORT = '4183'`，再访问对应端口。

首次启动会创建 `data/schedule.sqlite`，可选择从空门店开始或载入当周示例班表和 11 名编号员工。已有数据库不重复初始化。可在门店设置中修改店名及营业时间。更新或移动目录前请停止服务，单独备份整个 `data` 文件夹。不要对外分享包含数据的运行目录。服务只监听本机回环地址，适合单机使用。

## 排班规则

- 每个营业时段有店经理或值班在岗，管理岗交接不重叠。默认开店后 15 分钟及闭店前 30 分钟恰好两人，包含一名管理岗。
- 自动生成保留锁定班次。锁定状态只影响自动生成，经理仍可手动编辑、换人、换班或删除，改动后自动标记为锁定。员工可排日期通过禁排区间限定。每人每天最多一段班，普通伙伴每周最多工作四天。
- 硬约束不可行时保留原班表。普通需求不足时显示缺口。可按优先级权衡模板、公平、目标覆盖与成本，班表可能随求解过程变化。
- 日视图和岗位需求中，可多选或取消全部曲线。按住数字键 1、2、3 临时选择最低、目标、最高人数。

## 可选 AI

本地排班和文本、JSON 导入不需要网络。截图分析需要自行配置支持图像输入的 Chat Completions 兼容服务、模型和密钥。默认关闭，启用并确认发送范围后会向所配置的服务传输内容，可能产生费用。发送前请遮盖无关信息。密钥由 Windows 本机加密保护，更换电脑或账号后需重新配置。

## 从源码运行

以下命令在项目目录用 PowerShell 执行。构建环境为 Node.js 24.20.0 x64（内置 SQLite）、Python 3.13 x64。依赖见锁文件和 `requirements.txt`。

```powershell
npm ci
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm run serve
```

开发时可分两个终端运行 `npm run api` 和 `npm run dev`。生成便携包可运行 `.\scripts\package-windows.ps1`。脚本重新安装前端依赖，构建静态资源并校验运行库，输出到 `release/`。可用 `-NodeLicense` 指定对应版本的上游 LICENSE 文件，用 `-Output` 指定新的 ZIP 路径，已有文件不会覆盖。

## 测试

```powershell
node --test tests/demand-controls.test.mjs
node tests/import-ai.mjs
node tests/week-templates.mjs
node --test solver/tests/generation.test.mjs
.\.venv\Scripts\python.exe -X utf8 -B -m unittest solver.tests.test_schedule_solver solver.test_fixed_scenarios solver.test_cpsat_scenarios -v
```

API 测试会写入班表。请在独立终端创建临时库并启动服务。

```powershell
$env:DB_PATH = Join-Path $env:TEMP ("schedule-" + [guid]::NewGuid() + ".sqlite")
$env:PORT = '4183'
npm run serve
```

确认临时服务启动成功，在另一个终端执行。

```powershell
$env:BASE_URL = 'http://127.0.0.1:4183'
npm run test:api
```

## 许可

本项目原创代码采用 [MIT 许可](LICENSE)。便携包中的第三方组件各自遵循原许可，详见 `licenses/`、`runtime/LICENSE.txt` 和 `runtime/Lib/site-packages/` 下各发行包的许可证与声明。运行环境仅打包本应用所需组件。
