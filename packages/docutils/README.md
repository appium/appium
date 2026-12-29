# @appium/docutils

> Documentation-building utilities for Appium

[![NPM version](https://img.shields.io/npm/v/@appium/docutils.svg)](https://npmjs.org/package/@appium/docutils)
[![Downloads](https://img.shields.io/npm/dm/@appium/docutils.svg)](https://npmjs.org/package/@appium/docutils)

## Setup for Main Appium Docs

This package does not need to be run directly. Instead, execute this command in the
`packages/appium` directory:

```bash
npm run dev:docs:en
```

> [!NOTE]
> This will only build the English docs. See the `scripts` field of the `package.json` for
other languages.

## Setup for Appium Drivers and Plugins

See the Appium docs on [Building Documentation](http://appium.io/docs/en/latest/developing/build-docs/).

## Running the end-to-end tests

The site build tests run MkDocs. From the repository root, activate a Python virtual
environment and install the dependencies once before running the suite.

```bash
python -m pip install -r packages/docutils/requirements.txt
npm run test:e2e -w @appium/docutils
```

Docutils prefers `python` when it resolves on `PATH` to the `Scripts` (Windows)
or `bin` directory under `VIRTUAL_ENV`. It compares directory paths without
resolving symlinks or converting shell-specific paths such as `/c/Users/...`
to Windows paths. If the directories differ or `VIRTUAL_ENV` is unset, Docutils
tries `python3` first, then `python`. This fallback also applies to Conda
environments that set only `CONDA_PREFIX`.

On Windows, Docutils runs Python without a shell, so it cannot launch `.bat`
or `.cmd` wrappers such as pyenv-win's `python3.bat`. For `init` and `validate`,
pass the full path to `python.exe` with `--python-path`. For `build` and the
end-to-end tests, activate a virtual environment so Docutils finds its
`Scripts\python.exe` on `PATH`.

## License

Apache-2.0
