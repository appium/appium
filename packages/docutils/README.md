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

Docutils uses `python` when it resolves to the active virtual environment on
`PATH`. This also works on Windows when the environment provides only `python.exe`.
Otherwise, Docutils looks for `python3` first and falls back to `python`.

## License

Apache-2.0
