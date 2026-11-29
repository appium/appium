---
title: 迁移到 Appium 3
---
<style>
    .md-typeset .grid {
        grid-template-columns: repeat(auto-fit,minmax(min(100%,11rem),1fr));
    }
</style>

本文档面向使用 Appium 2 并希望升级到 Appium 3 的用户。它列出了所有破坏性变更，以及处理这些变更的建议。

虽然 Appium 2 是对整个 Appium 架构的一次重大改造，但 Appium 3 是一次较小的升级，破坏性变更更少，迁移过程应该会简单得多。

## 安装

Appium 3 的安装方法与 Appium 2 相同。如果要升级，只需在现有安装之上安装 Appium 3 即可：

```bash
# optional: `appium setup reset`
npm install -g appium
```

## 破坏性变更

### 要求 Node 20+

在 Appium 2 中，最低要求的 Node 版本是 `14.17.0`。对 Node 14 的支持在 Appium 2 发布之前就已结束，这意味着即使使用过时 Node 版本的用户也能使用它。

Appium 3 放弃了对过时 Node 版本的支持，并将最低要求提升到 Node `20.19.0`（semver 范围 `^20.19.0 || ^22.12.0 || >=24.0.0`），同时将最低 `npm` 版本提升到 `10`。

!!! info "需要采取的行动"

    将 Node.js 升级到 `v20.19.0` 或更高版本，将 `npm` 升级到 `v10` 或更高版本

### 已弃用的端点被移除

Appium 3 移除了许多以前已弃用的服务器端点。其中一些端点现在变成了某个或多个驱动专属的功能，而大多数其他端点在其他端点中都有直接或近乎直接的替代。所有被移除的端点及其替代方案（如适用）都列在[**已移除的端点**部分](#removed)。

Appium 中使用的一些 W3C 端点也存在于旧的 JSONWP 标准中，但要求不同的参数。在 Appium 2 中，这些端点同时支持两种标准。Appium 3 通过移除对 JSONWP 参数的支持、只接受 W3C 参数来更改这些端点。这些端点列在[**修改的端点**部分](#modified)。

!!! info "需要采取的行动"

    查看 Appium 客户端文档中受影响的方法，并调整代码以使用它们的替代方案

### 需要功能标志前缀

在 Appium 2 中，可以在服务器启动时选择启用某些[不安全功能](./security.md)，使用 `--allow-insecure` 或 `--relaxed-security` 标志即可启用。Appium `2.13` 增加了为特定功能可选地提供作用域前缀的能力，确保它们只对指定的驱动（或所有驱动）启用。

Appium 3 将作用域前缀设为强制要求，如果在指定功能时没有作用域，将抛出错误。注意，`--relaxed-security` 标志的行为保持不变。

!!! info "需要采取的行动"

    如果你使用 `--allow-insecure` 服务器标志，请在每个功能名称前添加作用域前缀。
    例如，如果你使用 UiAutomator2 的 `adb_shell` 功能，在 Appium 2 中这样启用：
    ```
    appium --allow-insecure=adb_shell
    ```
    在 Appium 3 中，要确保该功能仅对 UiAutomator2 激活，可以这样运行：
    ```
    appium --allow-insecure=uiautomator2:adb_shell
    ```
    或者，如果你希望保持 Appium 2 的行为，对_所有_支持该功能的驱动启用它，可以使用通配符（`*`）前缀：
    ```
    appium --allow-insecure=*:adb_shell
    ```
    诸如 `session_discovery` 这样的服务器作用域功能也需要通配符前缀。

### 会话发现需要功能标志

在 Appium 2 中，可以通过 `GET /sessions` 端点检索所有活动的服务器会话。这些信息随后可用于例如 Appium Inspector 中，以附加到现有会话，而不是创建新会话。

Appium 3 对会话发现过程做了两处更改：

* `GET /sessions` 端点被替换为 `GET /appium/sessions`（参见[已移除的端点部分](#removed)）
* 使用新端点需要 `session_discovery` [功能标志](./security.md)

`GET /appium/sessions` 的返回值与 `GET /sessions` 基本相同，但每个会话条目额外包含 `created` 字段，以 Unix 时间戳指示会话创建时间。其余结果格式保持不变。

为减少迁移工作量，该端点（受上述功能标志锁定）在 Appium `2.19` 中也可用，使你能够在升级到 Appium 3 之前调整代码。至于 Appium Inspector，从 `2025.3.1` 版本开始支持这个新端点。

!!! info "需要采取的行动"

    * 如果你的代码使用了会话检索，请将端点从 `GET /sessions` 改为 `GET /appium/sessions`
    * 如果你使用 Appium Inspector 的 Attach to Session 功能，请升级到 `2025.3.1` 或更高版本
    * 在这两种情况下，请确保 Appium 服务器启动时带有 `session_discovery` [功能标志](./security.md)

### 自定义解压逻辑被移除

Appium 3 移除了处理应用包等文件时使用的自定义解压逻辑。这类文件通常只与特定平台相关，因此处理这些操作的功能已移到相应的驱动中。

!!! info "需要采取的行动"

    确保你使用的是驱动的最新版本

### Express 5

Appium 3 将内部使用的 `express` 依赖从 `v4` 升级到 `v5`。这应该不会影响直接使用 Appium 的用户，但将 Appium 部分功能集成到自己项目中的开发者可能需要查看 [Express 5 迁移指南](https://expressjs.com/en/guide/migrating-5.html)。

!!! info "需要采取的行动"

    无需操作！（希望如此）

## 端点变更

### 已移除 { #removed }

以下是 Appium 3 中移除的所有 Appium 服务器端点的列表。为便于迁移，每个端点都提供了额外信息：仍支持该端点的驱动、建议的替代端点，或者在极少数情况下没有任何可用替代。

图标用于指示端点是否在某些驱动中受支持，或在核心 Appium 服务器中受支持（适用于所有驱动）：

<div class="grid cards" markdown>

-   :simple-appium:{ .lg } - Appium 服务器
-   :material-apple:{ .lg } - [XCUITest 驱动](https://appium.github.io/appium-xcuitest-driver/latest/)
-   :material-android:{ .lg } - [UiAutomator2 驱动](https://appium.github.io/appium-uiautomator2-driver/)
-   :material-coffee:{ .lg } - [Espresso 驱动](https://appium.github.io/appium-espresso-driver/)
-   :material-apple-finder:{ .lg } - [Mac2 驱动](https://appium.github.io/appium-mac2-driver/)
-   :material-microsoft-windows:{ .lg } - [Windows 驱动](https://github.com/appium/appium-windows-driver)

</div>

* `GET /sessions`
    * :octicons-arrow-right-24: `GET /appium/sessions` :simple-appium:
* `POST /session/:sessionId/accept_alert`
    * :octicons-arrow-right-24: `POST /session/:sessionId/alert/accept` :simple-appium:
    * :octicons-arrow-right-24: `mobile: alert` [execute method](./execute-methods.md) :material-apple:
    * :octicons-arrow-right-24: `mobile: acceptAlert` execute method :material-android:
* `GET /session/:sessionId/alert_text`
    * :octicons-arrow-right-24: `GET /session/:sessionId/alert/text` :simple-appium:
* `POST /session/:sessionId/alert_text`
    * :octicons-arrow-right-24: `POST /session/:sessionId/alert/text` :simple-appium:
* `POST /session/:sessionId/appium/app/background`
    * :octicons-arrow-right-24: `mobile: backgroundApp` execute method :material-apple: :material-android: :material-coffee:
* `POST /session/:sessionId/appium/app/close`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `mobile: terminateApp` execute method :material-apple: :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: terminateApp` execute method :material-apple-finder:
    * :octicons-arrow-right-24: `windows: closeApp` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/app/end_test_coverage`
    * :octicons-arrow-right-24: `mobile: shell` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/app/launch`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `mobile: launchApp` execute method :material-apple:
    * :octicons-arrow-right-24: `mobile: activateApp` 或 `mobile: startActivity` execute methods :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: launchApp` 或 `macos: activateApp` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: launchApp` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/app/reset`
    * :octicons-arrow-right-24: `mobile: clearApp` execute method :material-apple: [^sim] :material-android: :material-coffee:
* `POST /session/:sessionId/appium/app/strings`
    * :octicons-arrow-right-24: `mobile: getAppStrings` execute method :material-apple: :material-android: :material-coffee:
* `GET /session/:sessionId/appium/device/app_state`
    * :octicons-arrow-right-24: `POST /session/:sessionId/appium/device/app_state` :simple-appium:
    * :octicons-arrow-right-24: `mobile: queryAppState` execute method :material-apple: :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: queryAppState` execute method :material-apple-finder:
* `GET /session/:sessionId/appium/device/current_activity`
    * :octicons-arrow-right-24: `mobile: getCurrentActivity` execute method :material-android: :material-coffee:
* `GET /session/:sessionId/appium/device/current_package`
    * :octicons-arrow-right-24: `mobile: getCurrentPackage` execute method :material-android: :material-coffee:
* `GET /session/:sessionId/appium/device/display_density`
    * :octicons-arrow-right-24: `mobile: getDisplayDensity` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/finger_print`
    * :octicons-arrow-right-24: `mobile: fingerPrint` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/get_clipboard`
    * :octicons-check-24: 已移至驱动: :material-android: :material-coffee:
    * :octicons-arrow-right-24: `mobile: getClipboard` execute method :material-apple: :material-android: :material-coffee:
    * :octicons-arrow-right-24: `mobile: getPasteboard` execute method :material-apple: [^sim]
    * :octicons-arrow-right-24: `windows: getClipboard` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/device/gsm_call`
    * :octicons-arrow-right-24: `mobile: gsmCall` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/gsm_signal`
    * :octicons-arrow-right-24: `mobile: gsmSignal` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/gsm_voice`
    * :octicons-arrow-right-24: `mobile: gsmVoice` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/is_locked`
    * :octicons-arrow-right-24: `mobile: isLocked` execute method :material-apple: :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/keyevent`
    * :octicons-arrow-right-24: `mobile: keys` execute method :material-apple: (仅 iPadOS)
    * :octicons-arrow-right-24: `mobile: pressKey` execute method :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: keys` execute method :material-apple-finder:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/device/lock`
    * :octicons-arrow-right-24: `mobile: lock` execute method :material-apple: :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/long_press_keycode`
    * :octicons-arrow-right-24: `mobile: pressKey` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/network_speed`
    * :octicons-arrow-right-24: `mobile: networkSpeed` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/open_notifications`
    * :octicons-arrow-right-24: `mobile: statusBar` execute method :material-android: :material-coffee:
    * :octicons-arrow-right-24: `mobile: openNotifications` execute method :material-android:
* `POST /session/:sessionId/appium/device/power_ac`
    * :octicons-arrow-right-24: `mobile: powerAC` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/power_capacity`
    * :octicons-arrow-right-24: `mobile: powerCapacity` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/press_keycode`
    * :octicons-arrow-right-24: `mobile: keys` execute method :material-apple: (仅 iPadOS)
    * :octicons-arrow-right-24: `mobile: pressKey` execute method :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: keys` execute method :material-apple-finder:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/device/send_sms`
    * :octicons-arrow-right-24: `mobile: sendSms` execute method :material-android: [^sim] :material-coffee: [^sim]
* `POST /session/:sessionId/appium/device/set_clipboard`
    * :octicons-arrow-right-24: `mobile: setClipboard` execute method :material-apple: :material-android: :material-coffee:
    * :octicons-arrow-right-24: `mobile: setPasteboard` execute method :material-apple: [^sim]
    * :octicons-arrow-right-24: `windows: setClipboard` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/device/shake`
    * :octicons-arrow-right-24: `mobile: shake` execute method :material-apple: [^sim]
* `POST /session/:sessionId/appium/device/start_activity`
    * :octicons-arrow-right-24: `mobile: startActivity` execute method :material-android: :material-coffee:
* `GET /session/:sessionId/appium/device/system_bars`
    * :octicons-arrow-right-24: `mobile: deviceScreenInfo` execute method :material-apple:
    * :octicons-arrow-right-24: `mobile: getSystemBars` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/toggle_airplane_mode`
    * :octicons-arrow-right-24: `mobile: setConnectivity` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/toggle_data`
    * :octicons-arrow-right-24: `mobile: setConnectivity` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/toggle_location_services`
    * :octicons-arrow-right-24: `mobile: toggleGps` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/toggle_wifi`
    * :octicons-arrow-right-24: `mobile: setConnectivity` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/device/unlock`
    * :octicons-arrow-right-24: `mobile: unlock` execute method :material-apple: :material-android: :material-coffee:
* `POST /session/:sessionId/appium/element/:elementId/value`
    * :octicons-arrow-right-24: `POST /session/:sessionId/element/:elementId/value` :simple-appium:
* `POST /session/:sessionId/appium/element/:elementId/replace_value`
    * :octicons-arrow-right-24: `POST /session/:sessionId/element/:elementId/value` :simple-appium:
* `POST /session/:sessionId/appium/getPerformanceData`
    * :octicons-arrow-right-24: `mobile: getPerformanceData` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/performanceData/types`
    * :octicons-arrow-right-24: `mobile: getPerformanceDataTypes` execute method :material-android: :material-coffee:
* `POST /session/:sessionId/appium/receive_async_response`
    * :octicons-arrow-right-24: `POST /session/:sessionId/execute/async` :simple-appium:
* `POST /session/:sessionId/appium/simulator/toggle_touch_id_enrollment`
    * :octicons-arrow-right-24: `mobile: enrollBiometric` execute method :material-apple: [^sim]
* `POST /session/:sessionId/appium/simulator/touch_id`
    * :octicons-arrow-right-24: `mobile: sendBiometricMatch` execute method :material-apple: [^sim]
* `POST /session/:sessionId/appium/start_recording_screen`
    * :octicons-check-24: 已移至驱动: :material-apple: :material-android: :material-coffee: :material-apple-finder: :material-microsoft-windows:
    * :octicons-arrow-right-24: `mobile: startXCTestScreenRecording` execute method :material-apple:
    * :octicons-arrow-right-24: `mobile: startMediaProjectionRecording` execute method :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: startRecordingScreen` 或 `macos: startNativeScreenRecording` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: startRecordingScreen` execute method :material-microsoft-windows:
* `POST /session/:sessionId/appium/stop_recording_screen`
    * :octicons-check-24: 已移至驱动: :material-apple: :material-android: :material-coffee: :material-apple-finder: :material-microsoft-windows:
    * :octicons-arrow-right-24: `mobile: stopXCTestScreenRecording` execute method :material-apple:
    * :octicons-arrow-right-24: `mobile: stopMediaProjectionRecording` execute method :material-android: :material-coffee:
    * :octicons-arrow-right-24: `macos: stopRecordingScreen` 或 `macos: stopNativeScreenRecording` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: stopRecordingScreen` execute method :material-microsoft-windows:
* `GET /session/:sessionId/application_cache/status`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/buttondown`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: [W3C Actions API](https://www.selenium.dev/documentation/webdriver/actions_api/) (`pointerDown`) :simple-appium:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `POST /session/:sessionId/buttonup`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerUp`) :simple-appium:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `POST /session/:sessionId/click`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown` 和 `pointerUp`) :simple-appium:
* `POST /session/:sessionId/dismiss_alert`
    * :octicons-arrow-right-24: `POST /session/:sessionId/alert/dismiss` :simple-appium:
* `POST /session/:sessionId/doubleclick`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown` 和 `pointerUp`) :simple-appium:
* `POST /session/:sessionId/element/active`
    * :octicons-arrow-right-24: `GET /session/:sessionId/element/active` :simple-appium:
* `GET /session/:sessionId/element/:elementId/equals/:otherId`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
* `GET /session/:sessionId/element/:elementId/location`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `GET /session/:sessionId/element/:elementId/rect` :simple-appium:
* `GET /session/:sessionId/element/:elementId/location_in_view`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
* `GET /session/:sessionId/element/:elementId/pageIndex`
    * :octicons-no-entry-24: MJSONWP 协议命令，没有直接替代方案
* `GET /session/:sessionId/element/:elementId/size`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `GET /session/:sessionId/element/:elementId/rect` :simple-appium:
* `POST /session/:sessionId/element/:elementId/submit`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/execute`
    * :octicons-arrow-right-24: `POST /session/:sessionId/execute/sync` :simple-appium:
* `POST /session/:sessionId/execute_async`
    * :octicons-arrow-right-24: `POST /session/:sessionId/execute/async` :simple-appium:
* `POST /session/:sessionId/keys`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`keyDown` 和 `keyUp`) :simple-appium:
        * 基于 Selenium 的客户端也可以使用 [Send Keys](https://www.selenium.dev/documentation/webdriver/actions_api/keyboard/#send-keys)
* `GET /session/:sessionId/local_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/local_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `DELETE /session/:sessionId/local_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `GET /session/:sessionId/local_storage/key/:key`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `DELETE /session/:sessionId/local_storage/key/:key`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `GET /session/:sessionId/local_storage/size`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/log`
    * :octicons-arrow-right-24: `POST /session/:sessionId/se/log` :simple-appium:
* `GET /session/:sessionId/log/types`
    * :octicons-arrow-right-24: `GET /session/:sessionId/se/log/types` :simple-appium:
* `POST /session/:sessionId/moveto`
    * :octicons-arrow-right-24: W3C Actions API (`pointerMove`) :simple-appium:
        * 基于 Selenium 的客户端也可以使用 [Move by Offset](https://www.selenium.dev/documentation/webdriver/actions_api/mouse/#move-by-offset)
* `GET /session/:sessionId/screenshot/:elementId`
    * :octicons-arrow-right-24: `GET /session/:sessionId/element/:elementId/screenshot` :simple-appium:
* `GET /session/:sessionId/session_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/session_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `DELETE /session/:sessionId/session_storage`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `GET /session/:sessionId/session_storage/key/:key`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `DELETE /session/:sessionId/session_storage/key/:key`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `GET /session/:sessionId/session_storage/size`
    * :octicons-no-entry-24: JSONWP 协议命令，没有直接替代方案
* `POST /session/:sessionId/timeouts/async_script`
    * :octicons-arrow-right-24: `POST /session/:sessionId/timeouts` :simple-appium:
* `POST /session/:sessionId/timeouts/implicit_wait`
    * :octicons-arrow-right-24: `POST /session/:sessionId/timeouts` :simple-appium:
* `POST /session/:sessionId/touch/click`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown` 和 `pointerUp`) :simple-appium:
        * 基于 Selenium 的客户端也可以使用 [Click and Release](https://www.selenium.dev/documentation/webdriver/actions_api/mouse/#click-and-release)
    * :octicons-arrow-right-24: `mobile: tap` 或 `mobile: tapWithNumberOfTaps` execute methods :material-apple:
    * :octicons-arrow-right-24: `mobile: clickGesture` execute method :material-android:
    * :octicons-arrow-right-24: `mobile: clickAction` execute method :material-coffee:
    * :octicons-arrow-right-24: `macos: click`、`macos: rightClick`、`macos: press` 或 `macos: tap` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: click` execute method :material-microsoft-windows:
* `POST /session/:sessionId/touch/doubleclick`
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown` 和 `pointerUp`) :simple-appium:
        * 基于 Selenium 的客户端也可以使用 [Double Click](https://www.selenium.dev/documentation/webdriver/actions_api/mouse/#double-click)
    * :octicons-arrow-right-24: `mobile: doubleTap` 或 `mobile: tapWithNumberOfTaps` execute methods :material-apple:
    * :octicons-arrow-right-24: `mobile: doubleClickGesture` execute method :material-android:
    * :octicons-arrow-right-24: `mobile: clickAction` execute method :material-coffee:
    * :octicons-arrow-right-24: `macos: doubleClick` 或 `macos: doubleTap` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: click` execute method :material-microsoft-windows:
* `POST /session/:sessionId/touch/down`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown`) :simple-appium:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `POST /session/:sessionId/touch/flick`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown`、`pointerMove` 和 `pointerUp`) :simple-appium:
    * :octicons-arrow-right-24: `mobile: flingGesture` execute method :material-android:
* `POST /session/:sessionId/touch/longclick`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown`、`pause` 和 `pointerUp`) :simple-appium:
    * :octicons-arrow-right-24: `mobile: touchAndHold` execute method :material-apple:
    * :octicons-arrow-right-24: `mobile: longClickGesture` execute method :material-android:
    * :octicons-arrow-right-24: `mobile: clickAction` execute method :material-coffee:
    * :octicons-arrow-right-24: `macos: press` execute method :material-apple-finder:
    * :octicons-arrow-right-24: `windows: click` execute method :material-microsoft-windows:
* `POST /session/:sessionId/touch/multi/perform`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `POST /session/:sessionId/actions` :simple-appium:
* `POST /session/:sessionId/touch/move`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerMove`) :simple-appium:
        * 基于 Selenium 的客户端也可以使用 [Move by Offset](https://www.selenium.dev/documentation/webdriver/actions_api/mouse/#move-by-offset)
* `POST /session/:sessionId/touch/perform`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `POST /session/:sessionId/actions` :simple-appium:
* `POST /session/:sessionId/touch/scroll`
    * :octicons-arrow-right-24: W3C Actions API (`pointerDown`、`pointerMove` 和 `pointerUp`) :simple-appium:
    * :octicons-arrow-right-24: `mobile: scroll` 或 `mobile: swipe` execute methods :material-apple:
    * :octicons-arrow-right-24: `mobile: scrollGesture` 或 `mobile: swipeGesture` execute methods :material-android:
    * :octicons-arrow-right-24: `mobile: swipe` execute method :material-coffee:
    * :octicons-arrow-right-24: `macos: scroll` 或 `macos: swipe` execute methods :material-apple-finder:
    * :octicons-arrow-right-24: `windows: scroll` execute method :material-microsoft-windows:
* `POST /session/:sessionId/touch/up`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: W3C Actions API (`pointerUp`) :simple-appium:
    * :octicons-arrow-right-24: `windows: keys` execute method :material-microsoft-windows:
* `GET /session/:sessionId/window_handle`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `GET /session/:sessionId/window` :simple-appium:
* `GET /session/:sessionId/window_handles`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `GET /session/:sessionId/window/handles` :simple-appium:
* `GET /session/:sessionId/window/handle`
    * :octicons-arrow-right-24: `GET /session/:sessionId/window` :simple-appium:
* `POST /session/:sessionId/window/:windowhandle/maximize`
    * :octicons-arrow-right-24: `POST /session/:sessionId/window/maximize` :simple-appium:
        * :fontawesome-solid-triangle-exclamation: 仅当前窗口支持
* `GET /session/:sessionId/window/:windowhandle/position`
    * :octicons-arrow-right-24: `GET /session/:sessionId/window/rect` :simple-appium:
        * :fontawesome-solid-triangle-exclamation: 仅当前窗口支持
* `POST /session/:sessionId/window/:windowhandle/position`
    * :octicons-arrow-right-24: `POST /session/:sessionId/window/rect` :simple-appium:
        * :fontawesome-solid-triangle-exclamation: 仅当前窗口支持
* `GET /session/:sessionId/window/:windowhandle/size`
    * :octicons-check-24: 已移至驱动: :material-microsoft-windows:
    * :octicons-arrow-right-24: `GET /session/:sessionId/window/rect` :simple-appium:
        * :fontawesome-solid-triangle-exclamation: 仅当前窗口支持

### 已修改 { #modified }

以下是 Appium 3 中所有被修改的端点，通过移除对旧参数或未使用参数的处理实现（注意没有添加新参数）。每个端点都列出了它不再接受的参数，以及在 Appium 3 中继续接受的参数。

* `POST /session`
    * :octicons-x-24: `desiredCapabilities`、`requiredCapabilities`
    * :octicons-check-24: `capabilities`
* `POST /session/:sessionId/alert/text`
    * :octicons-x-24: `value`
    * :octicons-check-24: `text`
* `GET /session/:sessionId/appium/device/system_time`
    * :octicons-x-24: `format`
    * :octicons-check-24: 无
* `POST /session/:sessionId/element/:elementId/value`
    * :octicons-x-24: `value`
    * :octicons-check-24: `text`
* `POST /session/:sessionId/window`
    * :octicons-x-24: `name`
    * :octicons-check-24: `handle`

[^sim]: 仅在模拟器/仿真器中支持
