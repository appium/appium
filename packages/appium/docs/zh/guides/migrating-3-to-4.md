---
title: 迁移到 Appium 4
---

本文档面向使用 Appium 3 并希望升级到 Appium 4 的用户。它列出了所有破坏性变更（包括行为修正），以及处理这些变更的建议。

Appium 3 主要致力于清理旧端点，而 Appium 4 的变更范围更广，包括更紧密地与 W3C WebDriver 协议要求对齐、移除不限于端点的已弃用项，以及代码库的整体现代化。

## 安装

Appium 4 的安装方法与 Appium 3 相同。如果要升级，只需在现有安装之上安装 Appium 4 即可：

```bash
# optional: `appium setup reset`
npm install -g appium
```

## 破坏性变更

### 要求 Node 22.22+

Appium 3 要求 Node.js 版本在 `^20.19.0 || ^22.12.0 || >=24.0.0` 范围内。 Appium 4 放弃了对 Node 20 的支持，并将要求范围提升到 `^22.22.2 || ^24.15.0 || >=26.0.0`。最低 `npm` 版本保持不变。

!!! info "需要采取的行动"

    将 Node.js 升级到 `v22.22.2` 或更高版本

### 仅支持 ESM

Appium monorepo 中的每个包（`appium` 及其依赖）现在都只以 ESM 形式发布，不再提供 CommonJS 构建。这些包不再支持 `require()`。

!!! info "需要采取的行动"

    使用 ESM `import` 语法导入 Appium 包，或在 CommonJS 代码中使用动态 `import()`

### JSONWP/MJSONWP 内部代码被移除 { #jsonwpmjsonwp-internals-removed }

Appium 2 的发布移除了对已过时的 JSONWP 和 MJSONWP 协议的通用支持，不过一些在底层使用 JSONWP/MJSONWP 的 Appium 相关包仍可继续工作。

Appium 4 移除了大部分剩余的支持这些协议的内部代码，这意味着仍依赖这些协议的驱动不再与 Appium 4 兼容。最值得注意的是，这包括 Windows 驱动（[见下面专门的小节](#windows-driver-replaced-by-wincore-driver)）。所有其他官方驱动都依赖 W3C 协议，不受此变更影响。

尽管如此，Appium 4 仍临时保留了对少数 JSONWP/MJSONWP 端点的支持（参见[已移除的已弃用端点](#deprecated-endpoints-removed)）。

对于扩展开发者，下面[面向开发者的变更](#jsonwpmjsonwp-removal)小节提供了更详细的说明。

!!! info "需要采取的行动"

    迁移到支持 W3C WebDriver 协议的驱动

### Windows 驱动被 WinCore 驱动取代 { #windows-driver-replaced-by-wincore-driver }

As part of [dropping support for the deprecated JSONWP and MJSONWP protocols](#jsonwpmjsonwp-internals-removed),
Appium 4 is no longer compatible with the Windows driver ([`appium-windows-driver`](https://github.com/appium/appium-windows-driver)),
since the driver cannot support the standard W3C WebDriver protocol. 因此，`appium driver install windows` CLI 命令也不再可用。

其官方替代品是 WinCore 驱动（[`appium-wincore-driver`](https://github.com/appium/appium-wincore-driver)），可以通过新的 `appium driver install wincore` 命令安装。由于 WinCore 驱动也兼容 Appium 3，你可以安全地在使用 Appium 3 的同时从 Windows 驱动迁移过来——不过请注意，该安装快捷方式仅从 Appium 4 起可用。

!!! info "需要采取的行动"

    如果你目前在 Appium 3 上使用 Windows 驱动，可以按以下步骤迁移：

    1. 安装 `appium-wincore-driver` v3：`appium driver install --source=npm appium-wincore-driver@3`
    2. 迁移测试以使用 WinCore 驱动
    3. 卸载 Windows 驱动：`appium driver uninstall windows`
    4. 升级到 Appium 4
    5. 将 WinCore 驱动更新到其 Appium 4 版本：`appium driver update wincore --unsafe`

### 已弃用的端点被移除 { #deprecated-endpoints-removed }

与 Appium 3 类似，Appium 4 也移除了一些以前已弃用的服务器端点，它们全部属于过时的 JSONWP/MJSONWP 协议。与 Appium 3 相比，这次清理规模要小得多（共移除 12 个端点，而 Appium 3 移除了 98 个）。

所有被移除的端点及其替代端点或驱动专属 execute methods 如下：

- `GET /session/:sessionId`
    - :octicons-arrow-right-24: [`GET /session/:sessionId/appium/capabilities`](../reference/api/appium.md#getappiumsessioncapabilities)（用于 capabilities）
    - :octicons-arrow-right-24: [`GET /session/:sessionId/appium/events`](../reference/api/appium.md#getlogevents)（用于事件计时）
- `POST /session/:sessionId/ime/activate`
    - :octicons-check-24: 已移至 [UiAutomator2](https://appium.github.io/appium-uiautomator2-driver/)/[Espresso](https://appium.github.io/appium-espresso-driver/) 驱动
- `GET /session/:sessionId/ime/activated`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
- `GET /session/:sessionId/ime/active_engine`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
- `GET /session/:sessionId/ime/available_engines`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
- `POST /session/:sessionId/ime/deactivate`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
- `GET /session/:sessionId/location`
    - :octicons-check-24: 已移至 [XCUITest](https://appium.github.io/appium-xcuitest-driver/) 驱动
    - :octicons-arrow-right-24: `mobile: getGeolocation`（UiAutomator2/Espresso 驱动）
    - :octicons-arrow-right-24: `mobile: getSimulatedLocation`（XCUITest 驱动）
- `POST /session/:sessionId/location`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso/XCUITest 驱动
    - :octicons-arrow-right-24: `mobile: setGeolocation`（UiAutomator2/Espresso 驱动）
    - :octicons-arrow-right-24: `mobile: setSimulatedLocation`（XCUITest 驱动）
- `GET /session/:sessionId/network_connection`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
    - :octicons-arrow-right-24: `mobile: getConnectivity`（UiAutomator2/Espresso 驱动）
- `POST /session/:sessionId/network_connection`
    - :octicons-check-24: 已移至 UiAutomator2/Espresso 驱动
    - :octicons-arrow-right-24: `mobile: setConnectivity`（UiAutomator2/Espresso 驱动）
- `POST /session/:sessionId/receive_async_response`
    - :octicons-arrow-right-24: [`POST /session/:sessionId/execute/async`](../reference/api/webdriver.md#executeasync)
- `GET /session/:sessionId/element/:elementId`
    - :octicons-no-entry-24: JSONWP 协议命令的空实现，没有直接替代方案

#### 剩余的已弃用项

还有 7 个已弃用端点被有意_保留_在 Appium 4 中。它们是 Appium 支持的最后一批 JSONWP/MJSONWP 端点，列在 [JSONWP](../reference/api/jsonwp.md) 和 [MJSONWP](../reference/api/mjsonwp.md) 参考页面中。

保留这些端点是因为它们使用普遍（用于上下文管理），而且弃用时间较近。因此，它们都计划在下一个 Appium 大版本中移除，以便给用户时间迁移到替代方案。

!!! info "需要采取的行动"

    查看 Appium 客户端文档中受影响的方法，并调整代码以使用它们的替代方案

### `--allow-cors` 标志更名

在 Appium 3 中，`--allow-cors` 服务器参数是唯一一个没有集成到 Appium 默认[不安全功能标志机制](./security.md)中的功能标志。 Appium 4 移除了这个参数，代之以 `cors` 不安全功能名称。这意味着该功能现在可以通过 `--allow-insecure`、`--deny-insecure` 和 `--relaxed-security` 标志来控制。

与 `session_discovery` 功能类似，`cors` 功能也必须加上通配符（`*`）前缀。

!!! info "需要采取的行动"

    将 `--allow-cors` 替换为 `--allow-insecure=*:cors` 或 `--relaxed-security`

### 默认日志级别设为 Info

服务器日志的默认级别已从 `debug` 改为 `info`。 Debug 级别的日志非常冗长，通常只对故障排查有用。

!!! info "需要采取的行动"

    如果你依赖之前的详细程度，请显式传入 `--log-level debug`

### CLI 命令输出流拆分

在 Appium 3 中，Appium CLI 命令（`driver`/`plugin`/`setup`，不含 `server`）的所有非 JSON 输出都写入 `stderr`。 Appium 4 现在将这些命令的 `log`/`ok`/`info`/`warn` 级别消息写入 `stdout`，而 `error` 级别输出仍保留在 `stderr`。

服务器本身（`server` 命令）的日志输出不受影响，因为它原本就已经这样分流。

!!! info "需要采取的行动"

    如果你有脚本捕获 `driver`/`plugin`/`setup` 命令的非 JSON 输出，请确保它们从正确的流读取

### 不再支持 SPDY/HTTP2

在 Appium 3 中，服务器可以通过 SSL/TLS 启动，从而支持 SPDY 和 HTTP/2 协议。此功能依赖于已无人维护的 `spdy` 包。 Appium 4 用 Node 原生的 `https` 模块替换了该包，后者只支持普通 HTTPS（HTTP/1.1）。

!!! info "需要采取的行动"

    依赖对 Appium TLS 监听器使用 SPDY 或 HTTP/2 多路复用的客户端，必须改用普通 HTTPS（HTTP/1.1）或使用代理

### 移除 Selenium Grid 3 支持

对 Selenium Grid 3 hub 的支持已被移除，同时移除的还有其 `--nodeconfig` 服务器参数/配置文件属性。 Selenium Grid 4 仍然受支持。

!!! info "需要采取的行动"

    如果你依赖 Grid 3 注册，请改用 [Selenium Grid 4 的 relay 功能](./grid.md)

### 移除了安装后脚本

Appium 2 和 3 支持一个 postinstall 钩子，允许在安装 Appium 服务器时一并安装驱动/插件：
```
npm install -g appium --drivers=... --plugins=...
```
由于 postinstall 钩子存在供应链安全风险，且较新版本的 `npm` 默认禁用它们，该钩子已在 Appium 4 中移除。

!!! info "需要采取的行动"

    如果你使用 postinstall 钩子安装驱动/插件，请迁移到 Appium 的 [`install`](../reference/cli/extensions.md#install) 命令，或在项目的 `package.json` 文件中声明扩展

### 移除了事件计时 capability

在 Appium 3 中，可以将 `appium:eventTimings` capability 设为 `true`，以便在 `GET /session/:sessionId` 端点的响应中包含事件计时信息。由于 Appium 4 移除了该端点（参见[已移除的已弃用端点](#deprecated-endpoints-removed)），该 capability 已过时，也一并被移除。

!!! info "需要采取的行动"

    删除所有 `appium:eventTimings` capability，改用 [getLogEvents](../reference/api/appium.md#getlogevents) 端点检索事件计时

### 移除了未使用的服务器参数

以下服务器参数长期无效，现已被移除，同时移除的还有配置文件中的对应项：

- `--callback-address` (`-ca`)
- `--callback-port` (`-cp`)
- `--debug-log-spacing`
- `--shell`
- `--strict-caps`
- `--trace-dir`

现在在命令行传入其中任何一个都会因无法识别的参数而失败（除非设置了 [`--allow-unknown-args`](../reference/cli/server.md)），包含这些参数的配置文件也无法通过 schema 验证。

!!! info "需要采取的行动"

    从启动脚本和配置文件中移除这些参数

## 行为修正

以下是一组规模较小的变更，定位为修正而非移除现有功能，根据你的用例，它们可能构成破坏性变更，也可能不构成。大多数变更都与 W3C WebDriver 规范对齐有关，通常不需要用户采取任何行动。

### 会话生命周期

- 如果成功创建的会话初始化失败，Appium 现在会尝试删除新建的会话并移除其注册，同时保留原始的初始化错误 ([#22873](https://github.com/appium/appium/pull/22873))
- 新命令空闲超时 (`appium:newCommandTimeout`) 现在只在完成初始设置和 BiDi 响应的配置后才开始计时，防止会话在初始化期间过期 ([#22881](https://github.com/appium/appium/pull/22881))
- 如果新命令空闲超时到期并开始删除会话，驱动清理失败现在会被记录下来，而不是变成未处理的 rejection 从而终止服务器和无关会话 ([#22964](https://github.com/appium/appium/pull/22964))
- 删除会话时，仍在命令队列中等待的命令现在会以 HTTP `404` / `invalid session id` 被拒绝，而不是无限期挂起 ([#22874](https://github.com/appium/appium/pull/22874))

### Capabilities

- 标准 WebDriver capability 的名称现在必须区分大小写（例如 `platformName`，而不是 `PlatformName`）。这些 capability _值_ 的处理，以及带前缀的 capability 名称（例如 `appium:app`）保持不变 ([#22976](https://github.com/appium/appium/pull/22976))
- 格式错误的 capability 容器和解析失败现在返回 HTTP `400` / `invalid argument`，而不是 HTTP `500` / `session not created` ([#22977](https://github.com/appium/appium/pull/22977))
- 顶层的 `null` capability 在验证和合并前会被忽略，避免误报重复键错误。嵌套的 null（如 `timeouts: {script: null}`）会被保留 ([#22975](https://github.com/appium/appium/pull/22975))
- 在 `appium:options` 中提供的会话设置现在会被采纳 ([#22882](https://github.com/appium/appium/pull/22882))
- 标准 `timeouts` capability 现在使用与 [Set Timeouts](../reference/api/webdriver.md#timeouts) 端点相同的值检查来正确初始化 BaseDriver 的超时状态。后端处理仍由驱动决定 ([#22983](https://github.com/appium/appium/pull/22983))
- 同时将 `appium:noReset` 和 `appium:fullReset` 设为 `true` 现在返回 HTTP `500` / `session not created`，而不是通用错误，并且不再留下部分初始化的会话状态 ([#22861](https://github.com/appium/appium/pull/22861), [#22870](https://github.com/appium/appium/pull/22870))
- 将 `appium:newCommandTimeout` 设为 `null`、空字符串或非有限数值现在会被忽略（保留默认超时值），而不是静默禁用超时 ([#22815](https://github.com/appium/appium/pull/22815), [#23103](https://github.com/appium/appium/pull/23103))。其他无效类型（如负数或非数字字符串）仍会导致 capability 验证失败
- `appium:app` URL 中经过百分号编码的凭据现在会在 Basic 认证前解码一次，完整的 HTTP 压缩下载不再因为解压后文件大小与 `Content-Length` 不符而被拒绝 ([#22887](https://github.com/appium/appium/pull/22887), [#22886](https://github.com/appium/appium/pull/22886))
- 将 `firstMatch` 设为空数组 (`[]`) 现在会以 HTTP `400` / `invalid argument` 被拒绝，而不是被静默替换为单个空条目 ([#22860](https://github.com/appium/appium/pull/22860))
- 每个 `firstMatch` 候选现在都会在选择前先经过验证和合并。任何候选中提供的无效值或重复键都会拒绝请求，即使另一个候选可以匹配；缺少必需的驱动 capability 和不支持的平台仍允许继续匹配 ([#22982](https://github.com/appium/appium/pull/22982))
- 默认 capabilities（可通过 `--default-capabilities` 设置）现在分别应用于每个 `firstMatch` 候选。 `alwaysMatch` 或当前候选设置的值仍然优先 ([#22988](https://github.com/appium/appium/pull/22988))。示例参见[默认 Capabilities](../reference/cli/server.md#default-capabilities)
- 会话设置现在从选定的 `firstMatch` 候选中应用，而不会被之后未选中的候选覆盖。默认值和 `alwaysMatch` 设置仍会先应用 ([#22882](https://github.com/appium/appium/pull/22882))
- 标准 `timeouts` capability 的值现在也会在 `alwaysMatch` 和每个 `firstMatch` 候选中验证 ([#23062](https://github.com/appium/appium/pull/23062))。格式错误的 timeout 对象或无效的标准 timeout 值会以 HTTP `400` / `invalid argument` 被拒绝，即使较早的 `firstMatch` 候选可以匹配。顶层 `timeouts: null` 仍会被忽略，嵌套的 null timeout 值会被保留，未知的 timeout 属性在验证时会被忽略

### HTTP 响应

- 所有 WebDriver HTTP 响应现在都包含 `Cache-Control: no-cache` 头。缓存必须在重用这些响应前重新验证 ([#22971](https://github.com/appium/appium/pull/22971))
- 任何 WebDriver 错误 `data`（例如 alert 文本）现在都会在驱动和代理响应中保留 ([#22974](https://github.com/appium/appium/pull/22974))
- 任何 `POST` 命令的请求体现在必须是 JSON 对象；请求体为空或设为空 JSON 数组 (`[]`) 会返回 HTTP `400` 和 `invalid argument` ([#23007](https://github.com/appium/appium/pull/23007))。仍接受 `{}` 值，包括不接收参数的命令。设置了 `payloadParams.wrap` 的路由仍可能接受空数组
- 对服务器根路由的 `GET` 请求（例如默认基础路径下的 `GET /`）现在返回 HTTP `404` / `unknown command`，而不是 Express 的 HTML 404 页面。扩展仍可注册自己的根路由 ([#22969](https://github.com/appium/appium/pull/22969))
- 对任意 `GET` 命令 URL 的 `HEAD` 请求现在返回 HTTP `405`，不会执行 `GET` 命令。自定义服务器路由和 `HEAD` 请求处理器保持原有行为 ([#22992](https://github.com/appium/appium/pull/22992))
- 以 `null` 或 `undefined` 拒绝的驱动命令现在返回 HTTP `500` / `unknown error`，而不会导致错误处理器自身失败 ([#22869](https://github.com/appium/appium/pull/22869))
- `TimeoutError` 和 `ScriptTimeoutError` 现在映射为 HTTP `500`，而不是 HTTP `408` ([#22686](https://github.com/appium/appium/pull/22686))
- `detached shadow root` 错误现在保留为 HTTP `404`，而不是被转换为 HTTP `500` / `unknown error` ([#22968](https://github.com/appium/appium/pull/22968))

### 特定端点

- [New Session](../reference/api/webdriver.md#createsession)：如果没有已安装的驱动匹配请求的平台/自动化组合，或匹配的驱动无法加载或未导出其类，现在会抛出 `session not created` 错误，而不是 `unknown error`。缺少 `platformName`/`appium:automationName` 的验证未变 ([#22970](https://github.com/appium/appium/pull/22970))
- [Get Timeouts](../reference/api/webdriver.md#gettimeouts)：现在除了原有的 `implicit` 和 Appium 特有的 `command` 值外，还返回 `script` 和 `pageLoad` ([#22776](https://github.com/appium/appium/pull/22776))
- [Set Timeouts](../reference/api/webdriver.md#timeouts)：`script`、`pageLoad` 和 `implicit` 现在只接受 null 或整数值；字符串和小数会返回 HTTP `400` / `invalid argument` ([#22961](https://github.com/appium/appium/pull/22961))
- Set Timeouts：`null` 值现在能正确禁用指定的超时 ([#22961](https://github.com/appium/appium/pull/22961))
- Set Timeouts：省略 `script`、`pageLoad` 或 `implicit` 不再失败：省略的字段保持原值，`{}` 成功且不做任何更改。无效的更新不会改变任何值 ([#22960](https://github.com/appium/appium/pull/22960), [#22961](https://github.com/appium/appium/pull/22961))
- Set Timeouts：旧参数 `type` 的未知值现在返回 HTTP `400` / `invalid argument`，而不是 HTTP `500` / `unknown error` ([#22987](https://github.com/appium/appium/pull/22987))
- [getLog](../reference/api/others.md#getlog)：不支持的 `type` 值现在返回 HTTP `400` / `invalid argument`，而不是 HTTP `500` / `unknown error` ([#22986](https://github.com/appium/appium/pull/22986))

### BiDi 协议

- 没有 `contexts` 的订阅现在会收到携带 context 的事件，因此像 `events: ["log"]` 这样的模块订阅可以匹配 `log.entryAdded` 等事件。重叠的订阅对每个事件只投递一次 ([#22883](https://github.com/appium/appium/pull/22883))
- [`session.subscribe`](../reference/api/bidi.md#bidisubscribe) 的实现（尚不支持 `userContexts`）现在会以 HTTP `500` / `unsupported operation` 拒绝 `userContexts`，而不是静默创建无作用域的订阅。格式错误的 `userContexts`，或同时提供 `contexts` 和 `userContexts`，会返回 HTTP `400` / `invalid argument`。实现了用户上下文支持的驱动可以覆盖 `bidiSubscribe` ([#22877](https://github.com/appium/appium/pull/22877))
- BiDi 命令参数中的任何 `sessionId` 或 `id` 键现在会像其他未知参数一样被验证，而不是被静默接受 ([#22771](https://github.com/appium/appium/pull/22771))

### [Storage 插件](https://github.com/appium/appium/tree/master/packages/storage-plugin)

- 所有[端点](../reference/api/plugins.md#storage-plugin)和流/事件 WebSocket 路径现在都遵循自定义的服务器 `--base-path` 值，而不是始终挂载在服务器根目录 ([#22906](https://github.com/appium/appium/pull/22906))
- 以点开头或以 `.filepart` 结尾的文件名现在会被拒绝 ([#22863](https://github.com/appium/appium/pull/22863), [#22959](https://github.com/appium/appium/pull/22959))
- 同一文件的并发 WebSocket 上传现在会被拒绝 ([#22962](https://github.com/appium/appium/pull/22962))
- 待处理的上传 WebSocket 路由现在会在重试之间保留 ([#22948](https://github.com/appium/appium/pull/22948))
- 上传事件套接字上的错误现在会被记录，而不是可能终止服务器 ([#22963](https://github.com/appium/appium/pull/22963))

### 其他修正

- `appium driver`/`appium plugin` CLI 命令现在会在运行期间锁定扩展清单，防止并发 CLI 命令静默互相覆盖更改 ([#22767](https://github.com/appium/appium/pull/22767))
- 在 URL 组装时，IPv6 字面量现在会正确加上方括号，包括 BiDi WebSocket URL 和 [Execute Driver 插件](https://github.com/appium/appium/tree/master/packages/execute-driver-plugin)连接 ([#22872](https://github.com/appium/appium/pull/22872), [#22912](https://github.com/appium/appium/pull/22912), [#22914](https://github.com/appium/appium/pull/22914))

## 面向开发者的变更

以下变更主要影响 Appium 客户端、驱动、插件的开发者，或直接导入 Appium 内部包的工具开发者。它们不影响大多数 Appium 最终用户。

### 扩展开发

- 使用 Appium CLI 的 `install` 命令配合 `--source=local` 标志安装本地可用的驱动/插件时，Appium 现在直接从提供的本地目录安装扩展，而不再先创建一个中间性的全局 `npm` 链接 ([#23086](https://github.com/appium/appium/pull/23086))。本地安装仍会链接到源目录，因此源代码更改无需重新安装扩展。如果你使用的工具依赖该包被链接到 `npm` 的全局前缀，请单独管理该全局链接。
- 扩展清单和 `extensions.yaml` 现在使用 `ajv`/JSON Schema 进行验证；损坏的 `extensions.yaml` 现在会重置为空清单并给出警告，而不是之后以一个令人困惑的错误崩溃 ([#22732](https://github.com/appium/appium/pull/22732))
- `ExecuteMethodMap` 类型声明现在会在编译时根据目标方法的签名检查 `params`，从而在驱动代码中捕获必需/可选 execute method 参数不匹配的问题 ([#22754](https://github.com/appium/appium/pull/22754))
- 当插件拦截了原本会被代理到下游的命令时，Appium 不再验证其字段或值 ([#23060](https://github.com/appium/appium/pull/23060))。这与直接代理的行为一致，即由下游远端负责这些检查。以前依赖 Appium 验证这些参数的插件现在可能收到缺失或无效的值（在调用插件之前仍会进行 JSON 对象请求体检查）。如果你的插件处理这类命令而不调用 `next()`，请自行验证它使用的输入。透传插件仍可以调用 `next()`，将验证交给下游远端。

### `@appium/base-driver`

#### JSONWP/MJSONWP 移除 { #jsonwpmjsonwp-removal }

如上面[破坏性变更一节](#jsonwpmjsonwp-internals-removed)所列，负责 JSONWP/MJSONWP 协议支持的内部代码已被移除 ([#22681](https://github.com/appium/appium/pull/22681))。这包括以下项目：

- `ProtocolError` 实例不再携带 `jsonwpCode` 属性，错误响应也不再包含旧的数字 `status` 代码（`errorFromMJSONWPStatusCode`（别名为 `errorFromCode`）已被移除；请使用 `errorFromW3CJsonCode`）
- 响应不再在旧版 `ELEMENT` 键下重复元素引用；只保留 W3C 的 `element-6066-11e4-a52e-4f735466cecf` 键
- `WebDriverProxy`（原名 `JWProxy`，该名称现已移除）不再转换来自使用旧版 MJSONWP 的下游自动化服务器的响应；下游服务器必须使用 W3C WebDriver
- `determineProtocol`、`DriverCore#setProtocolMJSONWP()` 和 `DriverCore#isMjsonwpProtocol()` 已被移除；驱动不再能生成旧版 `{sessionId, status, value}` 响应结构
- `statusCodes` 和 `getSummaryByCode` 不再可用（`jsonwp-status` 模块已被移除）
- `{protocol, value}` 结构的命令结果不再被解包。它会作为命令值发送给客户端，因此返回 `{protocol: 'W3C', value: 5}` 的脚本会拿回该对象。 `{protocol, error}` 结构中 `protocol` 为 `W3C` 或 `MJSONWP` 且 `error` 是 `Error` 时仍会被抛出

#### HTTP 服务器移到独立包

HTTP/Express 服务器代码已从 `@appium/base-driver` 提取到新的 `@appium/http-server` 包 ([#22800](https://github.com/appium/appium/pull/22800))。因此，以下项目不再从 `@appium/base-driver` 或 `appium/driver.js` 导出：

- 方法：`server`、`normalizeBasePath`、`configureServer`
- 类型：`ServerOpts`、`ConfigureServerOpts`、`ConfigureHttpOpts`、`StartServerOpts`

如果你使用这些项目，请改为从 `@appium/http-server` 导入。

#### 其他变更

- 默认类导出已被移除 ([#22741](https://github.com/appium/appium/pull/22741))。请使用具名导出 `{BaseDriver}`
- `basedriver/helpers.js` 的默认导出已被移除 ([#22741](https://github.com/appium/appium/pull/22741))。请使用具名导出
- `BaseDriver` 的构造函数不再考虑命令 mixin 机制 ([#22741](https://github.com/appium/appium/pull/22741))
- `createSession()` 不再接受旧版多参数形式 (`jwpCaps, reqCaps, w3cCaps`)；现在只支持单个 `w3cCapabilities` 参数 ([#22730](https://github.com/appium/appium/pull/22730))
- 已弃用的 `driverData` 机制（`Core.driverData`、`createSession`/`deleteSession` 上的 `driverData` 参数，以及 `DriverData` 类型）已被移除 ([#22716](https://github.com/appium/appium/pull/22716))。请迁移到 `IAppiumIpc`
- `server()` 和 `configureServer()` 方法（现由 `@appium/http-server` 导出）现在默认 `allowCors: false` ([#22990](https://github.com/appium/appium/pull/22990))
- `ipc.unsubscribe(topic, subscriber)` 和 `subscription.unsubscribe()` 现在都会等待异步迭代器完成并只通知观察者一次 ([#22955](https://github.com/appium/appium/pull/22955))。抛出异常的观察者仍会将错误传播给调用方，但不再阻止等待中的迭代器完成
- 未使用的 `reset()` 方法已被移除 ([#22741](https://github.com/appium/appium/pull/22741))
- `generateDriverLogPrefix()` 辅助函数不再支持已弃用的 `sessionId` 参数 ([#22764](https://github.com/appium/appium/pull/22764))
- 新命令空闲超时现在会在 HTTP/BiDi 插件链中保持暂停，包括 `next()` 之后的工作，以及被代理的 BiDi 命令等待响应期间 ([#22946](https://github.com/appium/appium/pull/22946), [#22947](https://github.com/appium/appium/pull/22947))。自定义 `startNewCommandTimeout` 实现必须将计时器创建委托给 `super.startNewCommandTimeout()` 以遵守共享活动状态，自定义命令执行必须委托给 `super.executeCommand()` 或用 `runWithCommandTimeout` 包装整个命令
- `appium:autoLaunch`、`appium:locale`、`appium:language`、`appium:autoWebview`、`appium:orientation` 和 `appium:udid` capability 不再作为标准 capability 约束的一部分进行验证 ([#22950](https://github.com/appium/appium/pull/22950), [#22952](https://github.com/appium/appium/pull/22952))。如果你使用它们，请在自己的驱动约束中声明
- 内置测试夹具路由（`/welcome`、`/test/guinea-pig*`、`/produce_error`、`/crash`）、`STATIC_DIR` 导出和 `APPIUM_ENABLE_LEGACY_TEST_PAGES` 环境变量已被移除 ([#22680](https://github.com/appium/appium/pull/22680))。如果你依赖这些夹具，请迁移到使用自己的本地测试服务器

### `@appium/base-plugin`

- 默认类导出已被移除 ([#22718](https://github.com/appium/appium/pull/22718))。请使用具名导出 `{BasePlugin}`
- `Plugin#logger` 已被移除，改用 `Plugin#log` ([#22718](https://github.com/appium/appium/pull/22718))
- `Plugin#name` 和 `Plugin#cliArgs` 现在为只读 ([#22718](https://github.com/appium/appium/pull/22718))

### `@appium/logger`

- 默认类导出已被移除 ([#22719](https://github.com/appium/appium/pull/22719))。请使用具名导出 `{log}` ([#22719](https://github.com/appium/appium/pull/22719))
- 长期禁用的空操作进度/Unicode 方法（`enableProgress`、`disableProgress`、`progressEnabled`、`enableUnicode`、`disableUnicode`）已被移除 ([#22719](https://github.com/appium/appium/pull/22719))

### `@appium/support`

- `env`：该模块已作为内部辅助函数集成到 `appium` 包中 ([#22708](https://github.com/appium/appium/pull/22708))
- `imageUtil`：该模块已被移除 ([#22678](https://github.com/appium/appium/pull/22678))
- `fs`：以下导出已被移除：`readPackageJsonFrom` 和 `findRoot` 方法、`F_OK`/`R_OK`/`W_OK`/`X_OK` 常量、`CopyFileDescriptor` 和 `ReadFn` 类型 ([#22678](https://github.com/appium/appium/pull/22678))
- `fs`：`glob()` 现在依赖 Node 的 `fs.promises.glob`，而不是 `glob` 包，`GlobOptions` 的结构更精简 ([#22735](https://github.com/appium/appium/pull/22735))
- `fs`：`mv()` 现在会保留被移动目录内的符号链接，并移动源符号链接本身而不移动其目标的内容。支持悬空的源链接，Windows 上仅大小写不同的重命名会更新条目的拼写 ([#22880](https://github.com/appium/appium/pull/22880), [#22954](https://github.com/appium/appium/pull/22954), [#22958](https://github.com/appium/appium/pull/22958))
- `fs`：`walkDir()` 现在在遇到 `EACCES` 和 `ELOOP` 等遍历错误时会继续执行，而不是挂起。这些错误会被记录并跳过受影响的条目；`ENOENT` 仍会拒绝返回的 promise ([#22956](https://github.com/appium/appium/pull/22956))
- `fs`：`write()` 现在依赖 Node 的 `promisify`，其 resolve 结果为一个对象 (`{bytesWritten, buffer}`)，而不仅仅是 `bytesWritten` ([#22704](https://github.com/appium/appium/pull/22704))
- `logger`：默认导出已被移除。请使用具名导出 `{log}` ([#22719](https://github.com/appium/appium/pull/22719))
- `logger`：`errorAndThrow` 已被移除，改用 `errorWithException` ([#22719](https://github.com/appium/appium/pull/22719))
- `net`：基于 FTP 的文件上传支持已被移除，同时移除的还有 `FtpUploadOptions` 和 `NotHttpUploadOptions` 类型 ([#22678](https://github.com/appium/appium/pull/22678))
- `net`：新增的 `checkPortStatus()` 和 `getFreePort()` 辅助函数取代了 `portscanner` 包以及驱动/插件中自定义的空闲端口查找 ([#23156](https://github.com/appium/appium/pull/23156))。与 `portscanner` 不同，它们接受一个 options 对象而非位置参数。 `getFreePort()` 还涵盖了 `findAPortNotInUse()`：传入 `port`（单个端口或 `[startPort, endPort]` 范围）可探测指定端口，如果全部被占用则抛出 `NoFreePortError`，而不是 resolve 为 `false`
- `mjpeg`：该模块已被移除 ([#22678](https://github.com/appium/appium/pull/22678))
- `mkdirp`：该模块已被移除 ([#22678](https://github.com/appium/appium/pull/22678))。请改为从 `fs` 模块导入 `mkdirp()`
- `node`：`requirePackage()` 已被移除 ([#22684](https://github.com/appium/appium/pull/22684))
- `npm`：该模块已作为内部辅助函数集成到 `appium` 包中 ([#22721](https://github.com/appium/appium/pull/22721))
- `process`：该模块已被移除 ([#22678](https://github.com/appium/appium/pull/22678))
- `system`：`macOsxVersion()` 已被移除 ([#22684](https://github.com/appium/appium/pull/22684))
- `util`：以下方法已被移除：`uuidV1`、`uuidV3`、`uuidV5`、`localIp`、`cancellableDelay` 和 `multiResolve` ([#22678](https://github.com/appium/appium/pull/22678))
- `zip`：`extractAllTo()` 现在始终使用内置的 JS 提取器，因此 `useSystemUnzip` 选项已被移除 ([#23091](https://github.com/appium/appium/pull/23091))。该提取器只支持 stored 和 deflate 条目，并验证每个条目的 CRC32。未被归档标记为 UTF-8 的文件名默认按 `utf8` 解码，不再支持旧版 `cp437` 解码。可以通过 `fileNamesEncoding` 选择 Node.js 支持的其他单字节编码。包含加密条目或其他压缩方法的归档会被拒绝，并抛出 `ZipStreamUnsupportedError`

### `@appium/tsconfig`

- `noImplicitOverride` 现在设为 `true`，这意味着扩展该配置的 TypeScript 驱动和插件必须用 `override` 修饰符标记每一个覆盖基类成员的成员（例如 `BaseDriver` 或 `BasePlugin` 的方法，以及 `newMethodMap` 等 `static` 字段）([#23143](https://github.com/appium/appium/pull/23143))。也可以通过在自己的 `tsconfig.json` 中将 `noImplicitOverride` 设为 `false` 来选择退出。

### 客户端开发

- 带有 `Origin` 头的、会改变状态的 HTTP 请求现在返回 HTTP `403`，除非 Appium 服务器上启用了 CORS 不安全功能 ([#23102](https://github.com/appium/appium/pull/23102))。请移除 `Origin` 头，或指导用户启用 CORS。

## 新特性

### App URL 规则

新增的 `--app-url-rules` 服务器 CLI 标志（及其对应的配置文件属性）允许服务器主机限制 `appium:app` 等 capability 中允许的主机/IP 值。可配置的属性包括允许/拒绝列表、仅 HTTPS、凭据和重定向次数限制。

更多细节请参阅[安全指南](./security.md#restricting-remote-app-urls)。

### CLI 更新命令会检查服务器要求

继 Appium 3.9 将 Appium CLI [`install`](../reference/cli/extensions.md#install) 命令的默认行为改为安装与当前服务器兼容的最新扩展版本（而不是在最新版本扩展的服务器要求不兼容时抛出错误）之后，Appium 4 调整了 [`update`](../reference/cli/extensions.md#update) 命令，现在也实现了这一行为。

这使得 `install` 和 `update` 的默认用法都是安全的，即使未来扩展的大版本提高了对服务器的要求也是如此。

### 命令可以绕过队列

驱动命令（端点）现在允许绕过默认命令队列，使该命令可以在另一个长时间运行的命令执行期间运行。

默认情况下，只有标准的 [Status](../reference/api/webdriver.md#getstatus) 端点不受队列限制，但驱动开发者也可以通过覆盖 `queueExemptCommands` getter 来自定义豁免命令列表。

空闲计时器（由 `appium:newCommandTimeout` 设置）的行为也做了调整，现在只有在没有命令执行时才会重置。

### 新的 Set Timeouts 参数

标准的 [Set Timeouts](../reference/api/webdriver.md#timeouts) 端点已扩展，可额外接受 Appium 特有的 `command` 参数。这使其处理方式与已经返回该参数的 [Get Timeouts](../reference/api/webdriver.md#gettimeouts) 保持一致。该参数本身映射到 `appium:newCommandTimeout` capability。

因此，非标准的 `type`/`ms` 参数（以前是在会话中更改此超时的唯一方式）已被弃用。

### Universal XML 插件可切换

[Universal XML 插件](https://github.com/appium/appium/tree/master/packages/universal-xml-plugin)现在提供 [`universalXml: setEnabled` 和 `universalXml: isEnabled` execute methods](../reference/api/plugins.md#universal-xml-plugin)，允许在会话中切换转换功能，例如获取原始页面源代码。
