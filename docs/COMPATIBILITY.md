# 兼容规则入门

先看 [compatibility.json](../compatibility.json)。网关在加载配置时为每个模型算出一份能力配置，请求和流式事件直接使用这份结果。单独使用 [apicompat](../packages/apicompat/README.md) 时，直接传入 Python 对象即可。

## 给一个模型添加规则

假设某个上游的模型使用自适应思考，同时要求所有工具名唯一。在 `rules` 数组中增加下面的对象。

~~~json
{
  "match": {
    "base_url": "https://example.org/*",
    "model": ["my-model", "my-model-*"]
  },
  "capabilities": {
    "thinking_mode": "adaptive",
    "flatten_tools": true
  }
}
~~~

保存文件后，在管理页点 **重载兼容规则**，或执行下面的命令。

~~~bash
curl -X POST http://127.0.0.1:8088/admin/api/compatibility/reload
~~~

重载成功后，新请求使用新规则。正在执行的请求继续使用原来的配置。重载失败时网关保留上一份配置，管理页会提示原因。网关启动和保存主配置时也会读取规则文件。

## 哪条规则生效

1. `model` 匹配真实上游模型名，未指定 `upstream_model` 时使用客户端模型名。网关把模型名转成小写，也尝试将点换成短横线，所以 `4-7` 可以匹配 `4.7`。模型规则请使用小写。
2. `base_url` 匹配去掉末尾斜线的地址。两个条件都要满足，省略的条件匹配全部。数组内任意一个匹配即可。支持通配符 `*`、`?` 和字符范围。
3. 按文件顺序合并。后面规则覆盖同名字段，`effort_map` 和 `thinking_budget` 也按整张表替换。
4. 管理页模型编辑框里的「兼容策略」来自 `profiles`。它最后生效。例如现有的 `"compatibility": "commandcode"` 会额外启用工具展开、原生预算补充和结构化输出降级。选择「默认」只使用自动规则。

## 读代码时从哪里开始

| 想做的事 | 入口 |
|---|---|
| 改某个模型或供应商的行为 | [compatibility.json](../compatibility.json) |
| 理解规则匹配 | [RuleBook.resolve](../gateway/compat/rules.py) |
| 调整通用协议能力 | [ModelCapabilities](../packages/apicompat/src/apicompat/capabilities.py) 和 [thinking.py](../packages/apicompat/src/apicompat/thinking.py) |
| 理解工具还原和输出校验 | [ResponseAdapter](../gateway/compat/adapter.py) 和 [StructuredOutput](../gateway/compat/structured.py) |
| 跟踪完整转发流程 | [app.py](../gateway/app.py) 的 `proxy_request` 和 [convert.py](../gateway/convert.py) |

## 跟踪一次工具调用

客户端有两个名为 `js` 的工具，分别在 `browser` 和 `notebook` 组里。

1. 开启 `flatten_tools` 后，[ToolMap](../packages/apicompat/src/apicompat/tools.py) 在协议转换前把两个工具改成不同的名字，同时更新工具选择和历史调用。映射表只属于本次请求。
2. SDK 根据能力参数转换请求。网关应用提示词和 `extra_body` 后，再按最终的 `max_tokens` 补手动预算。原生 Messages 请求只有开启 `fill_native_budget` 才会补缺失预算。
3. 上游选择浏览器工具。网关还原 `namespace=browser` 和 `name=js`。跨协议流直接修改编码前的事件，同协议流只在需要处理时读取数据行。
4. 客户端回传工具结果时应带上上一轮的 `reasoning.encrypted_content`，其中保留了签名和隐藏思考块。只有摘要时无法恢复签名。

`structured_output: "prompt"` 将格式要求写入提示词，并缓冲完整答案后校验 JSON。校验失败返回 502。工具调用是中间步骤，跳过最终校验。普通对话继续实时转发。

## 验证

~~~bash
uv run pytest tests/test_capabilities.py tests/test_compat.py tests/test_thinking.py -v
~~~
