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

On Windows, a virtual environment may provide only `python.exe`. The tests look for
`python3` before `python`, so another `python3.exe` on `PATH` can take precedence.
Run `where.exe python3` and `where.exe python` to check which interpreter the tests
will use. Make sure that interpreter has the dependencies above.

## License

Apache-2.0
