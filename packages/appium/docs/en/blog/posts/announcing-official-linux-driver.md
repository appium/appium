---
authors:
  - mykola
date: 2026-12-29
---

# Announcing the Official Appium Linux Driver

Appium has had dedicated drivers for automating Windows and macOS apps for a long time. However,
there was no official driver for native Linux applications - until now.

<!-- more -->

The demand for automating Linux apps is not new - the earliest third-party Appium driver for Linux
goes back to the Appium 1 days! However, due to the recently growing popularity of Linux, it was
about time that an official driver was created.

As a result, the Appium Linux driver was born! It supports both X11 and Wayland sessions (including
headless sessions), and can drive GTK, Qt and Electron apps.

## Requirements

The driver has the following minimum requirements:

* Linux host machine (x64/arm64) with the AT-SPI2 accessibility bus
* Appium 4.1.0 or later

Importantly, the AT-SPI2 accessibility bus does not support various automation-related features
(e.g. screenshots, window resizing, pointer input), so the driver also provides native helper tools
for certain compositors. These are only supported on Wayland, and are currently available for the
following desktop environments:

* KDE Plasma 6 (KWin 6)
* GNOME 45+ (Mutter 45+) for partial support; GNOME 49+ for full support

It is therefore recommended, but not required, to use one of the above desktop environments in a
driver session.

## Installation and Setup

The driver can be installed through Appium's command-line interface:

=== "Appium 4.2.0+"
    ```
    appium driver install linux
    ```

=== "Appium 4.1.0"
    ```
    appium driver install --source=npm @appium/linux-driver
    ```

Once installed, run the built-in Appium Doctor to check if any additional setup is needed:
```
appium driver doctor linux
```

## Next Steps

For a list of all the driver features and limitations, refer to the dedicated Appium Linux Driver
documentation website: **<https://appium.github.io/appium-linux-driver/>**

As the driver is still new, please also report any issues and feature requests on its GitHub repo:
**<https://github.com/appium/appium-linux-driver/issues>**

Happy testing!
