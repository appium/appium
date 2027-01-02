---
title: Managing Drivers and Plugins
---

To do anything useful with Appium, you need to have at least one [Driver](../intro/drivers.md)
installed, otherwise Appium won't know how to automate anything. There is an entire
[Ecosystem](../ecosystem/index.md) of drivers and plugins out there!

This guide helps explain how to manage these drivers and plugins. There are
two basic strategies: using Appium's extension CLI interface, or managing extensions yourself in an
`npm`-based project.

!!! note

    Other package managers are not currently supported.

## Using Appium's Extension CLI

With Appium's [Extension CLI](../reference/cli/extensions.md), you let Appium manage drivers and plugins for
you.  You will use CLI commands to tell Appium which extensions you would like to install, update,
or remove. Here's an example of how you might install a driver using the CLI:

```bash
appium driver install xcuitest
```

This command will install the latest version of the
[XCUITest Driver](https://appium.github.io/appium-xcuitest-driver/). The Extension CLI comes with a variety
of commands and parameters; see the documentation for that command for all the specifics.

The all-important question when Appium is managing your extensions for you is: where are they installed?
Appium manages extensions in a directory specified by the `APPIUM_HOME` environment variable. You
can set that variable to anything you like, and Appium will manage its extensions there. You can
therefore also use the `APPIUM_HOME` environment variable to manage different sets of extensions,
for example if you want to have the same driver installed at conflicting versions:

```bash
APPIUM_HOME=/path/to/home1 appium driver install xcuitest@4.11.1
APPIUM_HOME=/path/to/home2 appium driver install xcuitest@4.11.2
```

Running these commands will result in two separate `APPIUM_HOME` directories being created and
populated with the corresponding version of the XCUITest driver. You can then use the same
environment variables to direct Appium which version to use on launch:

```bash
APPIUM_HOME=/path/to/home1 appium  # use xcuitest driver 4.11.1
APPIUM_HOME=/path/to/home2 appium  # use xcuitest driver 4.11.2
```

You don't need to set `APPIUM_HOME` if you don't want to! By default, Appium will set `APPIUM_HOME`
to the directory `.appium` in your user home directory.

These installed packages will be managed by `extensions.yaml` in `$APPIUM_HOME/node_modules/.cache/appium/extensions.yaml`.

## Do-It-Yourself with `npm`

Because Appium and Appium drivers are Node.js programs, if you are integrating your Appium scripts
into your own Node.js project, there is an alternative way to manage drivers and plugins: via `npm`,
like any other dependency. Basically, whenever you run Appium, if you have not explicitly set
`APPIUM_HOME`, it will:

1. Try to determine whether the _current directory_ is inside an `npm` package.
1. If so, it will check whether `appium` is a dependency (dev, prod, or peer) in the project's
   `package.json`
1. If so, _unless you have specified `APPIUM_HOME` in your environment_, Appium will load
   drivers and plugins defined in that `package.json` file instead.

This means you are freely able to add Appium drivers and plugins as regular package dependencies or
dev dependencies. For example, if your project has a `package.json` which includes the following:

```json
{
  "devDependencies": {
    "appium": "^2.0.0",
    "appium-xcuitest-driver": "^4.11.1"
  }
}
```

Then, if you run `npx appium` inside your project, Appium will detect that it is a dependency of
the project, and will load the XCUITest driver which is also listed as a dev dependency for the
project.

This strategy is *only* recommended if you are already using `npm` for your project.
Otherwise, it is recommended that you use Appium's Extension CLI and, if necessary, adjust
`APPIUM_HOME` to change the location of stored extensions.

### Monorepos

In a monorepo, the package manager can install the dependencies of a package in the `node_modules`
folder of the workspace root. Appium does not find drivers and plugins there by default. Use the
`--ext-search-root` argument to set the package which has them as dependencies:

```bash
cd packages/my-app
npx appium --ext-search-root .
npx appium driver list --installed --ext-search-root .
```

Appium then also loads the drivers and plugins from the `dependencies`, `devDependencies` and
`optionalDependencies` of that package. It looks for them in the `node_modules` folder of the
package and of each parent folder, like Node.js does.

- Add `appium` to the dependencies of the package too, because the drivers and plugins import it. If
  `APPIUM_HOME` is not set, the package then becomes `APPIUM_HOME` when you run Appium in its folder,
  and Appium does not load the extensions in `~/.appium`. To keep them, set `APPIUM_HOME=~/.appium`.
- The dependencies must be installed in `node_modules` folders. Appium shows a warning if some of the
  `dependencies` or `devDependencies` are missing. Yarn Plug'n'Play does not create these folders. If
  you use it, set `nodeLinker: node-modules` in `.yarnrc.yml`.
- Extensions installed in `APPIUM_HOME` stay available. If an extension of the package has the same
  name, or a driver of the package has the same `automationName`, Appium uses the one of the package
  and shows a message.
- Appium does not save the argument. Set it each time you start the server or list the extensions.
  Use your package manager to install, update or remove the extensions of the package.

## Embedding Appium in an `npm` Package

If you publish a package that starts Appium itself, such as a tool that ships Appium together with
the drivers it needs, the drivers can end up installed in different places depending on the package
manager and the project that uses your package. Programmatic callers can bypass Appium's extension
discovery by importing the driver and passing it directly in `useDrivers`:

```js
import {main} from 'appium';
import XCUITestDriver from 'appium-xcuitest-driver';

await main({
  useDrivers: [XCUITestDriver],
});
```

Appium also accepts an ESM namespace object whose default/named exports identify one driver class.
Directly supplied drivers stay in memory and are not added to `extensions.yaml`. String entries
remain supported: a string can name an installed driver, or be an absolute path/`file:` URL for a
driver package resolved by the embedding package.

For a directly supplied class, Appium uses its static `automationName` string, if present, or its
class name with the trailing `Driver` removed. It does not infer the package's metadata from the
constructor. When those names differ, use the resolved package location so Appium reads the declared
`automationName`, driver name and supported platforms from `package.json`. For example, the
UiAutomator2 package exports `AndroidUiautomator2Driver`, while its declared automation name is
`UiAutomator2`:

```js
import {main} from 'appium';

await main({
  useDrivers: [import.meta.resolve('appium-uiautomator2-driver')],
});
```

Direct classes may also declare a static `platformNames` array, for example
`static platformNames = ['iOS']`. Appium checks that declaration case-insensitively when matching a
session and rejects unsupported platforms. Without a platform declaration, a directly supplied class
is selected by automation name alone; the embedding caller is responsible for choosing a compatible
driver. Use a package location when matching must use the package's declared platforms.

The broader driver inputs are accepted by `main()` only. CLI/config arguments, `init()` results and
driver `updateServer` hooks keep their string-array contract. For installed-only selections,
hooks receive the selected driver names, or an empty array when all installed drivers are selected
by default. When package locations or imported classes are supplied, hooks receive the names of
the active drivers.

When you select a package directory or `file:` URL with `--use-drivers`, `server.use-drivers` in
the config file, or `main({useDrivers: [...]})`, Appium uses the selected package's schema to validate
and supply defaults for its `server.driver.<name>` settings. The CLI also accepts flags declared
by that schema. For an entry point file on the CLI, use a `file:` URL to distinguish it from a CSV
file of driver names.

Each server keeps its directly supplied classes and resolved package locations in its own driver
configuration, even when multiple servers share an `APPIUM_HOME`. A directly supplied class takes
precedence over a package driver with the same `automationName`; a resolved package takes precedence
over an installed driver. Only the preferred driver contributes server hooks and routes. Startup rejects
two selected resolved packages or two embedded classes that claim the same automation name. It also rejects
conflicting derived driver names.
If an installed driver is shadowed by an unselected package with the same automation name, startup
reports the conflicting names instead of silently omitting the requested driver's hooks.
A single constructor must also have one active driver name; mixing a direct class and package metadata
that give it different names is rejected before its hooks run.
Installed-only selection retains its existing behavior; programmatic precedence and collision checks
apply when embedded classes or resolved packages are present.
