---
hide:
  - navigation

title: Contributing to Appium
---

The Appium project would not exist without the many contributions of code, documentation,
maintenance, and support from companies and volunteers. As such, we welcome contributions!

There are a lot of different ways to help the project - see below for everything you can do and the
processes to follow for each contribution method. Note that no matter how you contribute, your
participation is governed by our [Code of Conduct](https://github.com/appium/.github/blob/master/CODE_OF_CONDUCT.md).

## Join the Discussion Forum

You don't need to know the internals of Appium to be able to contribute! If you have experience with
using Appium and feel like sharing your knowledge with others, consider helping out users on the
Appium forums at [discuss.appium.io](https://discuss.appium.io/). Hop on over and see if there are
any questions that you can answer.

## Report Bugs or Feature Requests

If you've encountered a bug, or have a cool feature in mind that you think Appium should support,
make sure to let us know at our [GitHub issue tracker](https://github.com/appium/appium/issues).
Please use the appropriate issue form template when creating your issue.

## Triage Issues

In addition to creating issues, you can also help us investigate already reported issues. All you
need is enough familiarity with Appium to try and reproduce bugs.

You can get started by checking our [GitHub issue tracker](https://github.com/appium/appium/issues)
for issues with labels such as `Needs Triage` or `Needs Info`, and leaving relevant comments:

-   If the issue is a duplicate, drop a link to the original issue
-   If the user has not provided enough information (such as Appium logs), ask them for more details
-   If you can reproduce the problem on your own environment, provide all the information that you think
    would help us track down the cause of the issue

For further information on triaging Appium issues (for any Appium project repository), please contact
any member of the [Technical Committee](https://github.com/appium/appium/blob/master/GOVERNANCE.md#the-technical-committee).

## Contribute Code

We are always open to pull requests for improving the Appium code or documentation!

!!! info

    Developer information may not be kept up to date as frequently as user-facing information, or
    it may be most relevant in its current form on the online repository, not in this published
    version. Make sure to check the repo or discuss with maintainers. We would be glad to help
    new contributors get started!

Start by cloning the repository (we recommend [forking](https://github.com/appium/appium/fork)
it first):
```sh
git clone https://github.com/appium/appium.git
cd appium
```

!!! info

    If you are VS Code user, you can easily check out the project using [Runme](https://runme.dev/).

Install dependencies:
```sh
npm install
```

From here on there are several things you can do.

Build the project:
```sh
npm run build
```

Build the project and watch for changes:
```sh
npm run dev
```

Start the locally built Appium server:
```sh
npm start
```

Run various tests:
```sh
npm run lint
npm run test:unit
npm run test:coverage # unit with a coverage summary
npm run test:types
npm run test:smoke
npm run test:e2e
npm run test:quick # unit and types
npm run test:slow # everything
```

You can also run tests for specific workspaces, e.g.:

```sh
export APPIUM_WORKSPACE=@appium/base-driver
npm run test:unit -w $APPIUM_WORKSPACE
```

### Optional: CodeGraph for local code navigation

If you want a local semantic index for this repository, you can install [CodeGraph](https://github.com/colbymchenry/codegraph) locally and initialize it in the repo:

```bash
curl -fsSL https://raw.githubusercontent.com/colbymchenry/codegraph/1dd70eb2f9987e2110f8962557f467f6107a94ae/install.sh | CODEGRAPH_VERSION=v1.6.7 sh
export PATH="$HOME/.local/bin:$PATH" # add this to your shell profile too
cd "<project folder>"
codegraph init
codegraph --version # expected: 1.6.7
```

CodeGraph builds a local knowledge graph of symbols and call paths so AI coding agents can answer questions and navigate the codebase faster with fewer file reads and reduced token consumption.

The repository already ships the agent configuration, so `codegraph install` is not needed. If your agent does not pick it up, run `codegraph install --print-config <agent-id>` and add the printed snippet to your user config. This writes no files, and an unknown ID lists the supported ones.

### Architecture Check

The `lib` source of every package that has an `architecture/` folder (for example
[`packages/appium/architecture`](https://github.com/appium/appium/tree/master/packages/appium/architecture))
is split into components, and the allowed dependencies between them are written down as a
[C4](https://c4model.com/) model there (`*.c4` files, [LikeC4](https://likec4.dev/) syntax). CI checks the real imports against that model
with [`@appium/archward`](https://github.com/appium/appium/tree/master/packages/archward) and fails
on:

-   an import between components that the model does not allow
-   an import cycle
-   a file that no component owns
-   a package that is imported but not declared in `package.json`
-   a dependency in the model that nothing uses, or a relative import that cannot be resolved

Run the check, and browse the diagrams, with:

```sh
npm run arch:check
npm run arch:preview
```

`arch:preview` opens the diagrams of `packages/appium`. To browse another package, point LikeC4 at its
model, for example `npx likec4 start packages/support/architecture`.

To fix a failure, change the code (for example, move the shared code to a lower component). If the
new dependency is intended, edit the model in the same pull request and explain why in the
description. `architecture/baseline.json` lists tolerated violations, each with a reason; please do
not add to it.

### Code Style

#### JSDoc

Add concise JSDoc to all public class methods and exported functions.

#### Module Ordering

Place exported functions and classes before non-exported functions and classes in each module.
This rule does not apply to constants or variables.

#### Class Member Ordering

When adding or moving class methods, follow these conventions:

- Order methods by visibility: public → protected → private. Methods without an explicit visibility
  modifier belong to the public group.
- Place private helper methods at the end of the class.
- Preserve existing order within each visibility group.
- Before finishing, check the ordering of methods you added or moved.

### Documentation

The documentation for this project is [available in the project repository itself](https://github.com/appium/appium/tree/master/packages/appium/docs).
It is contained in Markdown files, which are built by our documentation system in the
`@appium/docutils` module. This module is based on [MkDocs](https://www.mkdocs.org/) and therefore
requires [Python](https://www.python.org/) to be installed on your system.

Install Python dependencies:
```sh
npm run install-docs-deps
```

After making your changes, you can run the documentation server in dev mode:
```sh
npm run dev:docs
```

You can then view the documentation at `http://127.0.0.1:8000/docs/en`.

## Translating Appium Documentation

The process of Appium documents localization into languages other than English is automated and is done via
the [Crowdin Translations Management System](https://crowdin.com). Do not edit any translated documents
directly in the GitHub Appium repository as they are going to be replaced with ones exported from Crowdin
during an upcoming sync.

### Where To Start

If you would like to contribute to the translation of Appium documents into your language then simply join
the translators group for the [Appium Documentation](https://crowdin.com/project/appium-documentation)
Crowdin project, and start translating documents there. If you see that your language is missing from
the list of available Crowdin languages then simply let us know by creating an
[issue](https://github.com/appium/appium/issues).

### Source Language Updates

Changes in documents are synchronized to Crowdin automatically via the `Update Crowdin English Docs` GitHub action.
This action is triggered automatically as soon as there are any changes under `packages/appium/docs/en/**.md`
or `packages/appium/docs/mkdocs-en.yml`.

### Fetching Translated Documents

In order to fetch translated files from Crowdin to the GitHub repository it is necessary to trigger
the `Sync Crowdin Docs Translations` action. This action should also automatically create a PR with
corresponding translated resources included.
