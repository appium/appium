---
title: 迁移到 Appium 2
---

本文档面向使用 Appium 1 并希望迁移到 Appium 2 的用户。它列出了所有破坏性变更，以及如何迁移你的环境或测试套件以确保与 Appium 2 兼容。

Appium 2 是 5 年多来最大的一次 Appium 发布。它_并不_专注于改变任何特定平台的自动化行为，而是将 Appium 重新构想为一个自动化工具的_生态系统_：

- 核心 Appium 模块只保留与平台无关的功能
- 自动化特定平台的功能被移到独立的_驱动_模块中
- 改变/扩展 Appium 的功能被移到独立的_插件_模块中

同时，Appium 项目也借此机会移除了许多旧的、已弃用的功能。

由于 Appium 2 是一次重大的架构变更，^^我们不建议直接将 Appium 1 安装升级到 Appium 2^^。相反，请先卸载 Appium 1，然后再安装 Appium 2。

## 破坏性变更

### 驱动需单独安装

安装 Appium 1 时，所有可用的驱动都会与主 Appium 服务器一起安装。在 Appium 2 中，由于其模块化结构，情况不再如此——默认情况下，安装它只会安装核心 Appium 服务器，不带任何驱动。

在安装 Appium 2 驱动时，可以采用几种方式：

- 使用 [Appium 扩展 CLI](../reference/cli/extensions.md)，例如：

```bash
appium driver install uiautomator2
```

- 使用 [Appium Setup CLI 命令](../reference/cli/setup.md)（Appium `2.6` 新增），例如：

```bash
appium setup mobile
```

更多信息请查看[管理驱动和插件指南](./managing-exts.md)。

!!! info "需要采取的行动"

```
安装 Appium 2 时，请使用上述方法之一安装你需要的驱动
```

### 驱动安装路径变更

安装 Appium 1 时，所有可用的驱动都作为主 Appium 服务器的依赖安装在 `/path/to/appium/node_modules` 中。例如，`appium-webdriveragent` 位于 `/path/to/appium/node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent`。

在 Appium 2 中，驱动（和插件）安装在 `APPIUM_HOME` 环境变量定义的路径下，其默认值为 `~/.appium`。因此，`appium-webdriveragent` 现在位于 `$APPIUM_HOME/node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent`。

!!! info "需要采取的行动"

```
如果你的代码使用了指向 Appium 驱动文件的路径，请更新为使用 `APPIUM_HOME` 环境变量
```

### 驱动单独更新

在 Appium 1 中，要获取驱动的更新，只需等待这些更新被合并进新的 Appium 版本，然后更新 Appium 版本即可。而在 Appium 2 中，由于服务器和驱动是独立的包，它们可以彼此独立地发布新版本——这意味着你不再需要等待新的 Appium 服务器版本，而是可以立即安装最新的驱动版本。

使用 [Appium 扩展 CLI](../reference/cli/extensions.md) 检查驱动更新：

```bash
appium driver list --updates
```

如果有可用更新，可以对任意给定驱动运行 `update` 命令：

```bash
appium driver update xcuitest
```

更新 Appium 服务器本身与之前一样：

```bash
npm update -g appium
```

不过，在 Appium 2 中这个过程快得多，因为驱动不再与服务器包捆绑在一起。

!!! info "需要采取的行动"

```
请务必使用 [Appium 扩展 CLI](../reference/cli/extensions.md) 管理你的驱动
```

### 不再支持已弃用的包

Appium 1 生态中包含一些后来已被弃用并被更新的包取代的驱动、客户端和其他包。 Appium 2 不再支持这些包，建议迁移到以下替代方案：

| Appium 1 的包        | Appium 2 中的替代品                                                       |
| ------------------ | -------------------------------------------------------------------- |
| iOS Driver         | [XCUITest Driver](https://appium.github.io/appium-xcuitest-driver/)  |
| UiAutomator Driver | [UiAutomator2](https://appium.github.io/appium-uiautomator2-driver/) |
| `wd` 客户端           | [WebdriverIO Client](https://webdriver.io/)                          |
| Appium Desktop     | [Appium Inspector](https://appium.github.io/appium-inspector/)       |

!!! info "需要采取的行动"

```
如果你正在使用上述任何包，请迁移到推荐的替代品
```

### 服务器默认基础路径变更

在 Appium 1 中，默认的 Appium 服务器 URL 是 `http://localhost:4723/wd/hub`，其中 `/wd/hub` 部分（基础路径）是 Selenium 1 遗留的惯例。 Appium 2 将默认基础路径改为 `/`，因此现在默认服务器 URL 是 `http://localhost:4723/`。

!!! info "需要采取的行动"

```
在测试脚本中，将目标服务器 URL 的基础路径从 `/wd/hub` 改为 `/`。
或者，你可以通过 `--base-path=/wd/hub` [命令行参数](../reference/cli/server.md)启动 Appium 来保留 Appium 1 的基础路径。
```

### 不再支持服务器端口 0

在 Appium 1 中，可以在服务器启动时指定 `--port 0`，其效果是在随机空闲端口上启动 Appium。 Appium 2 不再允许这样做，要求端口值为 `1` 或更高。如果希望在随机端口启动 Appium，现在必须在启动服务器之前自行处理这一点。

!!! info "需要采取的行动"

```
如果你使用 `--port 0` 启动 Appium，请将端口号改为 `1` 或更高
```

### 驱动专属 CLI 选项变更

在 Appium 1 中，特定驱动的命令行选项都托管在主 Appium 服务器上。例如，`--chromedriver-executable` 是一个 CLI 参数，可用于为 UiAutomator2 驱动设置 Chromedriver 的位置。

在 Appium 2 中，所有驱动专属的 CLI 选项都已移到驱动本身。不过，根据驱动的不同，这些选项现在可能需要以其他方式传入：

- 有些选项仍然可以作为不同的 CLI 标志传入，例如：

```bash
appium --webdriveragent-port=5000                 # Appium 1
appium --driver-xcuitest-webdriveragent-port=5000 # Appium 2
```

- 有些选项现在可以作为环境变量传入，例如：

```bash
appium --chromedriver-version=100 # Appium 1
CHROMEDRIVER_VERSION=100 appium   # Appium 2
```

- 有些选项现在可以作为 [capabilities](./caps.md) 传入，例如：

```
appium --chromedriver-executable=/path/to/chromedriver      # Appium 1
{"appium:chromedriverExecutable": "/path/to/chromedriver"}  # Appium 2
```

!!! info "需要采取的行动"

```
如果你正在使用驱动专属的 CLI 选项，请参阅该驱动的文档，了解如何在 Appium 2 中应用它们
```

### 部分 CLI 选项不再支持文件路径

在 Appium 1 中，某些服务器命令行选项可以通过传入文件路径作为其值来调用，然后 Appium 会将该文件内容解析为该选项的实际值。有四个选项支持这种做法：

- `--nodeconfig`
- `--nodeconfig` / `--default-capabilities`：JSON 字符串
- `--allow-insecure`
- `--allow-insecure` / `--deny-insecure`：逗号分隔的列表

Appium 2 不再尝试解析传给这些选项的文件路径内容，并提供了两种指定这些选项值的方式：

- 作为字符串，直接在命令行上
  - `--nodeconfig` / `--default-capabilities`：JSON 字符串
  - `--allow-insecure` / `--deny-insecure`：逗号分隔的列表
- 在 [Appium 配置文件](./config.md)中

!!! info "需要采取的行动"

```
如果你使用上述任何 CLI 选项并传入文件路径值，请更新代码，改为直接传入文件内容，或通过 Appium 配置文件传入
```

### 旧协议被移除

Appium 的 API 基于 [W3C WebDriver 协议](https://www.w3.org/TR/webdriver/)，并且多年来一直支持该协议。在该协议被设计成 Web 标准之前，使用的是 [JSON Wire Protocol](https://www.selenium.dev/documentation/legacy/json_wire_protocol/)（JSONWP）和 [Mobile JSON Wire Protocol](https://github.com/SeleniumHQ/mobile-spec/blob/master/spec-draft.md)（MJSONWP）。

在 Appium 1 中，所有这些协议都受支持，因此较旧的 Selenium/Appium 客户端仍能与较新的 Appium 服务器通信。 Appium 2 移除了对 JSONWP/MJSONWP 的支持（包括旧版 `TouchAction` 和 `MultiAction` 端点），现在只兼容 W3C WebDriver 协议。多点触控和指针手势应使用 W3C [Perform Actions](../reference/api/webdriver.md#performactions) API（参见[自动化手势](./gestures.md)指南）或驱动专属的 [Execute Methods](./execute-methods.md) 来执行。

!!! info "需要采取的行动"

```
确保你使用的是与 W3C WebDriver 协议兼容的 Selenium/Appium 客户端
```

### Capabilities 需要供应商前缀

在 Appium 1 中，要创建会话，必须指定某些 desired capabilities，用于指示会话参数，例如你想使用的驱动。 Appium 2 保留了这一行为，继续接受 desired capabilities（现在简称为「capabilities」），但作为 W3C WebDriver 协议规范的一部分，所有非标准 capability 现在都需要使用供应商前缀。

标准 capability 的列表在 [WebDriver 协议规范](https://www.w3.org/TR/webdriver/#capabilities)中有描述，包括 `browserName` 和 `platformName` 等几个常用 capability。所有其他 capability 现在必须以供应商名称和冒号开头（即供应商前缀），例如 `moz:` 或 `goog:`。由于 Appium 的大多数 capability 都超出了标准的 W3C capability，因此它们都必须包含 `appium:` 前缀（除非另有说明）：

```
deviceName        # Appium 1
appium:deviceName # Appium 2
```

这项要求对你的测试套件来说可能构成破坏性变更，也可能不构成。最新版本的 Appium 官方客户端和 Appium Inspector 会自动为所有非标准 capability 添加 `appium:` 前缀，基于云的 Appium 服务商也可能这样做。

此外，如果你用多个 Appium 特有的 capability 启动会话（很可能如此），为每个 capability 添加 `appium:` 前缀会显得重复。为避免这种情况，你可以选择把所有 capability 归组到单个对象 capability `appium:options` 下，例如：

\=== "默认方式"

````
```json
{
  "platformName": "iOS",
  "browserName": "Safari",
  "appium:platformVersion": "14.4",
  "appium:deviceName": "iPhone 11",
  "appium:automationName": "XCUITest"
}
```
````

\=== "使用 `appium:options`"

````
```json
{
  "platformName": "iOS",
  "browserName": "Safari",
  "appium:options": {
    "platformVersion": "14.4",
    "deviceName": "iPhone 11",
    "automationName": "XCUITest"
  }
}
```
````

!!! warning !!! warning

```
`appium:options` 对象中包含的 capability 会覆盖该对象外部使用的同名 capability。注意，云服务商对 `appium:options` 语法的支持可能有所不同。
```

关于 capabilities 的更多信息，请查看 [Capabilities 指南](./caps.md)。

!!! info "需要采取的行动"

```
为测试中所有 Appium 特有的 capability 添加 `appium:` 前缀，或将它们包在 `appium:options` 对象中
```

### 高级功能移到插件中

Appium 2 的设计目标之一是将非核心功能提取到称为[插件](../ecosystem/plugins.md)的特殊扩展中。 Appium 1 的两项此类功能已被移到插件中，不再与 Appium 2 捆绑：

| 功能                       | 插件名称                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| 图像相关功能（比较、按图像搜索等）        | [`images`](https://github.com/appium/appium/tree/master/packages/images-plugin)                 |
| Execute Driver Script 功能 | [`execute-driver`](https://github.com/appium/appium/tree/master/packages/execute-driver-plugin) |

!!! info "需要采取的行动"

````
如果你在 Appium 1 中使用过图像相关功能和/或 execute driver script 功能，请先安装对应的插件：

```
appium plugin install images 
appium plugin install execute-driver
```

然后，务必在启动 Appium 服务器时激活这些插件：

```
appium --use-plugins=images,execute-driver
```
````

### 端点变更

Appium 1 中使用的少数服务器端点接受旧的或未使用的参数。 Appium 2 移除了对这些参数的支持。以下是这些变更端点的列表，以及它们不再接受的参数和在 Appium 2 中继续接受的参数。

- `POST /session/:sessionId/appium/device/gsm_signal`
  - :octicons-x-24: `signalStrengh`
  - :octicons-check-24: `signalStrength`
- `POST /session/:sessionId/appium/element/:elementId/value`
  - :octicons-x-24: `value`
  - :octicons-check-24: `text`
- `POST /session/:sessionId/appium/element/:elementId/replace_value`
  - :octicons-x-24: `value`
  - :octicons-check-24: `text`

!!! info "需要采取的行动"

```
查看 Appium 客户端文档中有关使用这些端点的方法，并调整代码，只使用仍被接受的参数
```

### 内部包重命名

在 Appium 1 中，内部依赖包各自位于自己的仓库中。 Appium 2 改用 monorepo 结构，因此重命名了其中许多包，例如：

```
appium-base-driver  # Appium 1
@appium/base-driver # Appium 2
```

!!! info "需要采取的行动"

```
如果你没有在代码中直接导入 Appium 包——无需任何操作！不过，如果确实导入了，请务必更新 Appium 包导入的名称！
```

## 主要新特性

除了上面提到的破坏性变更，以下是你可能希望在 Appium 2 中利用的一些主要新特性：

### 第三方驱动和插件

你不再局限于官方驱动或插件，甚至不再局限于 Appium 团队了解的驱动或插件！开发者现在可以创建自己的自定义驱动或插件，并通过 Appium 的[扩展 CLI](../reference/cli/extensions.md)从 `npm`、`git`、GitHub 甚至本地文件系统安装。有兴趣构建驱动或插件吗？请查看[构建驱动](../developing/build-drivers.md)和[构建插件](../developing/build-plugins.md)指南。

### 配置文件

除了命令行参数，Appium 现在还支持_配置文件_。 Appium 1 中几乎所有必须在 CLI 上指定的选项或标志，现在都可以在配置文件中提供。文件可以是 JSON、JS 或 YAML 格式。更多信息请参阅[配置文件指南](./config.md)。

## 云服务商特别说明

本指南的大部分内容适用于 Appium 最终用户或开发者，但 Appium 2 中的一些架构变更对不同的 Appium 服务提供商来说将构成破坏性变更。归根结底，Appium 服务器的维护者负责安装并暴露最终用户可能希望使用的各种 Appium 驱动和插件。

我们鼓励云服务商仔细阅读并理解我们的[云服务商 capabilities 建议](./caps.md#special-notes-for-cloud-providers)，以便以行业兼容的方式支持用户需求！
