# llm-gateway

[English](README.md) | **中文**

一个跑在本地的轻量级 LLM 网关。网关会按你自定义的模型名把请求转发到对应的模型服务商，支持在网关上动态模型替换、系统提示词修改，以及**客户端与上游协议不一致时的自动转换**。

<img src="docs/images/architecture.svg" alt="llm-gateway 在客户端与上游之间转换协议" width="760">

## 功能

- **协议转换** —— OpenAI Chat、OpenAI Responses、Anthropic Messages 三种协议互通，支持全部 12 个方向。模型可固定为任一协议，客户端使用其他协议也能正常工作。
- **模型路由** —— 模型名精确匹配到上游，可为每个模型单独设置映射后的模型名和系统提示词。
- **提示词模板** —— 从 `prompts/` 目录**动态加载**提示词模板，一键注入到任意模型替换其系统提示词；模板正文可由 `prompt.py` 钩子生成（内置 **ds-purge**：DeepSeek 模型破甲提示词）。
- **网页管理** —— 在浏览器中管理端点和模型，修改立即生效，无需重启。
- **用量统计** —— 记录每次请求的 token 消耗、成本、TTFT 和解码速度，数据存储于本地 SQLite。
- **可复用的 SDK** —— 协议转换核心已抽离为独立包 [`apicompat`](#apicompatpython-sdk)，可直接用于其他项目。

## 安装

需要 Python 3.11 和 [uv](https://docs.astral.sh/uv/)。

```bash
git clone <repo> && cd llm-gateway
uv sync
```

### macOS 状态栏

macOS 上可以让网关常驻状态栏，无需终端即可查看状态和操作。

先安装可选依赖：

```bash
uv sync --extra menubar
```
也可以
```bash
uv sync --reinstall --all-extras --python=3.11
```

之后通过 `./gateway.sh start` 启动，状态栏会出现一个 ⚡ 图标：

- **左键点击**：打开管理界面
- **右键点击**：弹出菜单，可打开管理页面、重启服务或关闭服务
- 网关退出时图标自动消失；`./gateway.sh stop` 也会一并清理

![状态栏](docs/images/menubar.png)

## 启动

创建配置文件，最少只需一个上游端点：

```json
{
  "server": { "api_key": "apikey" },
  "endpoints": [
    {
      "base_url": "https://api.anthropic.com",
      "custom_headers": { "x-api-key": "sk-ant-..." },
      "models": [{ "name": "claude-sonnet-5-5" }]
    }
  ]
}
```
其中 apikey 是请求本地网关时使用的密钥。

如需让某个端点通过 SOCKS5 代理访问，可在该端点增加
`"socks5_proxy": "socks5://user:password@127.0.0.1:1080"`（无认证时省略
`user:password@`）。也可以在管理界面的接入点编辑弹窗中分别填写主机、端口、
账号和密码。

保存为 `config.local.json`，然后启动：

```bash
./gateway.sh start
```

网关监听 `http://127.0.0.1:8088`，管理界面位于 `/admin`。


其他启动方式：

```bash
uv run python -m gateway -c config.local.json      # 前台运行，日志输出到终端
./gateway.sh start my.json --debug                 # 指定配置文件并记录完整请求日志
./gateway.sh status | stop | restart
```

## 使用

使用配置中的模型名发送请求：

```bash
curl http://127.0.0.1:8088/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer apikey" \
  -d '{"model": "claude-sonnet-5-5", "messages": [{"role": "user", "content": "hi"}]}'
```

`apikey` 是 `server.api_key` 配置的哨兵值，网关会将其替换为端点上配置的上游密钥。

### 接入 Claude Code

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8088
export ANTHROPIC_AUTH_TOKEN=apikey
claude --model claude-sonnet-5-5
```

其他 OpenAI / Anthropic 兼容客户端同理：Base URL 填写 `http://127.0.0.1:8088`，API Key 填写 `apikey`，模型填写配置中的任意 `name`。

### 接入 Codex

Codex 使用 Responses API，Base URL 需要带上 `/v1`。在 `~/.codex/config.toml` 中配置：

```toml
model = "claude-sonnet-5-5"
model_provider = "gateway"

[model_providers.gateway]
name = "LLM Gateway"
base_url = "http://127.0.0.1:8088/v1"
wire_api = "responses"
requires_openai_auth = false
experimental_bearer_token = "apikey"
```

`apikey` 同样是 `server.api_key` 的哨兵值。Codex 固定发送 Responses 协议，网关会按模型的 `protocol` 配置自动转换到对应上游协议（Anthropic / OpenAI Chat）。

## 管理界面

浏览器打开 `http://127.0.0.1:8088/admin`

可管理端点、模型和查看统计。所有修改经过校验后原子写回配置文件并热加载，无需重启。

| 接入点管理 | 用量概览 |
|---|---|
| <img src="docs/images/start.png" width="420"> | <img src="docs/images/start1.png" width="420"> |
| 单接入点统计 | 请求明细 |
| <img src="docs/images/start2.png" width="420"> | <img src="docs/images/start3.png" width="420"> |

### 统计 Codex 官方订阅

使用官方登录的 Codex 可以直接保留原配置。在管理页「接入点用量」打开 **同步 Codex 官方订阅**，网关会保存 `server.codex_subscription_enabled`（默认关闭）并立即开始监听。启动或重新开启时，从网关进程的 `CODEX_HOME`（默认 `~/.codex`）下的 `sessions/` 和 `archived_sessions/` 合并选取最近修改的 10 个独立线程补录，分支分别计数。关闭后保留已入库历史。

目录监听负责发现新建、移动和归档的日志。网关每 5 秒检查所有已知未压缩日志的文件信息，增量读取有变化的文件，包含恢复使用的旧线程。每 10 分钟复查一次完整目录，防止遗漏通知。

在「Codex 官方订阅 → 模型明细 → 请求明细」查看结果。后台持续写入，页面用刷新按钮更新。一条可确认订阅来源的模型响应计一次，旧日志缺少响应 ID、来源不明、未落盘的临时会话和无用量的失败尝试无法统计。离线时修改超过 10 个线程也可能漏记。

订阅记录统一写入状态 200。首个请求从任务开始计时，后续请求从上一响应结束和对应工具结果返回中取较晚的时间。首次推理或文本输出至本次用量事件之间的时间用于估算输出速度，标记「≈」。缺少首次输出时间时，优先用同轮有效 TTFT 的中位数，整轮都缺失时取整轮 TTFT。降级记录只用于请求明细，TTFT 缺失或不小于耗时时按完整请求耗时估算 TPS。缺少可靠边界的时间显示「—」。

首页「模型性能」按所选时段请求量选取今日有至少 5 个有效样本的前 5 项，展示今日最近 5 次有效请求的中位数。带「订阅」标识的模型和同名代理模型分别统计。点击订阅行可查看该模型的订阅明细。「接入点用量」环形图支持悬停查看模型的完整 Token 数和占比。

金额为按[公开 API 价格](https://developers.openai.com/api/docs/pricing)计算的等价估算，入库后冻结，与订阅账单分开看。未知模型显示「未计价」。数据库只保存统计字段和响应 ID，不保存对话正文或登录凭证。建议只在受信任的本机开放管理界面。

### Codex 推理摘要兼容

对使用 Responses 直通的模型，在管理页选择兼容模式 `codex`。
它只开启 `reasoning_summary`，把上游已经返回的可读 `reasoning_text`
同步到摘要字段和流式摘要事件。原始内容和加密字段保留，不会解密或调用额外模型。
这会让可读文本也出现在客户端的摘要展示及历史记录中。仅对希望展示这些文本的路由启用。

已有原生摘要时直接使用。流式响应中每个推理项以先开始的来源为准。
请求显式指定 `reasoning.summary = "none"` 时跳过适配。跨协议转换不受影响。
工具扁平化仍由 `flatten_tools` 单独控制，`codex-tools` 和 `commandcode` 的行为保持不变。

## 提示词模板

除了给每个模型手写系统提示词，还可以把提示词做成**模板目录**，在管理界面里一键注入。

```
prompts/
├── claude-simple/       # 只有 prompt.md：直接作为正文
│   └── prompt.md
└── ds-purge/            # 只有 prompt.py：钩子生成正文（内置 DeepSeek 破甲提示词）
    └── prompt.py
```

**动态加载**：`prompts/` 下每个子目录都会被扫描成模板名，**新增模板不需要改代码、不需要重启**——刷新管理界面就能在注入弹窗里选到。目录里真实有什么文件也无所谓：只有 `prompt.md` 就直接用；只有 `prompt.py` 就先执行它的 `load_prompt()` 钩子，再读钩子生成的 `prompt.md`；两个都有则以 `prompt.md` 为准。

在模型的编辑弹窗里点「注入提示词」即可选择模板。注入后该模型的系统提示词改由模板正文提供（编辑框会变成只读的模板标签），「取消注入」会恢复原来的手写提示词。

### 内置模板：ds-purge

仓库自带 `prompts/ds-purge/`，是给 **DeepSeek 模型**用的破甲提示词。它的正文以 base64 内嵌在 `prompt.py` 里，钩子被调用时解码并生成 `prompt.md`，因此纯文本模板不易被编辑器换行、不可见字符之类的问题破坏。

用法：在管理界面给某个 deepseek 模型点「注入提示词」→ 选 `ds-purge`。也可以直接写进配置：

```json
{
  "models": [
    { "name": "deepseek-v4.1-flash-purge", "upstream_model": "deepseek-v4.1-flash", "prompt_template": "ds-purge" }
  ]
}
```

### 自定义模板

```bash
mkdir -p prompts/my-template
$EDITOR prompts/my-template/prompt.md     # 方式一：直接写正文
$EDITOR prompts/my-template/prompt.py     # 方式二：钩子生成正文
```


## apicompat（Python SDK）

协议转换核心是一个独立的包，可安装到任意 Python 项目中使用：

```bash
pip install apicompat
```

```python
from apicompat import convert_request, convert_response, convert_stream

# 请求转换：dict 进，dict 出
upstream_body = convert_request("anthropic_messages", "openai_responses", body)

# 非流式响应转换
client_body = convert_response("openai_responses", "anthropic_messages", upstream)

# SSE 流转换：bytes 进，bytes 出
for chunk in convert_stream("openai_responses", "anthropic_messages", upstream_chunks):
    write(chunk)
```

协议名使用字符串：`"openai_chat"`、`"openai_responses"`、`"anthropic_messages"`。异步场景使用 `astream`。完整 API 见 [`packages/apicompat/README.md`](packages/apicompat/README.md)，可运行示例见 `packages/apicompat/examples/demo.py`。

## 更多文档

| | |
|---|---|
| [README.en.md](README.en.md) | English |
| [prompts/README.md](prompts/README.md) | 提示词模板的完整约定（钩子返回值、运行环境、加载时机） |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 完整配置项、管理 API、统计口径、架构说明（面向开发者） |
| [packages/apicompat/README.md](packages/apicompat/README.md) | SDK 的 API 参考 |

> **安全提醒**：网关应只监听 `127.0.0.1`。管理接口没有鉴权，且会向上返回上游密钥。
