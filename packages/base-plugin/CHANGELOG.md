# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [4.0.4](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.3...@appium/base-plugin@4.0.4) (2026-12-29)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.3](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.2...@appium/base-plugin@4.0.3) (2026-12-09)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.2](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.1...@appium/base-plugin@4.0.2) (2026-11-27)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.1](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0...@appium/base-plugin@4.0.1) (2026-11-23)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.7...@appium/base-plugin@4.0.0) (2026-11-15)

### ⚠ BREAKING CHANGES

* **base-plugin:** Plugin#logger has been removed; use Plugin#log instead.
* **base-plugin:** @appium/base-plugin no longer exports BasePlugin as the default export; use the named BasePlugin export.
* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0
* require(&#x27;@appium/support&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/base-driver&#x27;) no longer works; drivers extending BaseDriver via require must switch to import.
* require(&#x27;@appium/base-plugin&#x27;) no longer works; plugins extending BasePlugin via require must switch to import.
* require(&#x27;appium&#x27;) no longer works; plugins extending the package via require must switch to import.
* require(&#x27;@appium/fake-plugin&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/fake-driver&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/types&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/logger&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/schema&#x27;) no longer works; consumers must import it instead.

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([8ad9193](https://github.com/appium/appium/commit/8ad9193115129e8bcae9fff7845dd753431ff687))
* convert remaining monorepo packages to ESM-only ([#22674](https://github.com/appium/appium/issues/22674)) ([48452fe](https://github.com/appium/appium/commit/48452fea9e92d52b0d3fa50cb75b4a6b1b01d56e))

### Bug Fixes

* use native ESM entrypoint detection ([#22868](https://github.com/appium/appium/issues/22868)) ([393a4f1](https://github.com/appium/appium/commit/393a4f1e15ed22556afab901e37db34a32d69c42))

### Code Refactoring

* **base-plugin:** remove deprecated legacy logger and default export ([#22718](https://github.com/appium/appium/issues/22718)) ([e4b61b7](https://github.com/appium/appium/commit/e4b61b73bd2ad7d50edd157e47e6cd4147947f53))


## [4.0.0-beta.7](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.6...@appium/base-plugin@4.0.0-beta.7) (2026-11-13)
## [3.3.7](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.6...@appium/base-plugin@3.3.7) (2026-11-14)

**Note:** Version bump only for package @appium/base-plugin





## [3.3.6](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.5...@appium/base-plugin@3.3.6) (2026-10-27)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.6](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.5...@appium/base-plugin@4.0.0-beta.6) (2026-10-31)
## [3.3.5](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.4...@appium/base-plugin@3.3.5) (2026-09-24)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.5](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.4...@appium/base-plugin@4.0.0-beta.5) (2026-10-26)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.4](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.3...@appium/base-plugin@4.0.0-beta.4) (2026-10-18)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.3](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.2...@appium/base-plugin@4.0.0-beta.3) (2026-10-09)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.2](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.1...@appium/base-plugin@4.0.0-beta.2) (2026-10-05)

### Bug Fixes

* use native ESM entrypoint detection ([#22868](https://github.com/appium/appium/issues/22868)) ([e391bb2](https://github.com/appium/appium/commit/e391bb249fec5f700a6d63a747ff921a80689fb5))


## [4.0.0-beta.1](https://github.com/appium/appium/compare/@appium/base-plugin@4.0.0-beta.0...@appium/base-plugin@4.0.0-beta.1) (2026-09-27)

**Note:** Version bump only for package @appium/base-plugin





## [4.0.0-beta.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.4...@appium/base-plugin@4.0.0-beta.0) (2026-09-19)

### ⚠ BREAKING CHANGES

* **base-plugin:** Plugin#logger has been removed; use Plugin#log instead.
* **base-plugin:** @appium/base-plugin no longer exports BasePlugin as the default export; use the named BasePlugin export.
* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0
* require(&#x27;@appium/support&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/base-driver&#x27;) no longer works; drivers extending BaseDriver via require must switch to import.
* require(&#x27;@appium/base-plugin&#x27;) no longer works; plugins extending BasePlugin via require must switch to import.
* require(&#x27;appium&#x27;) no longer works; plugins extending the package via require must switch to import.
* require(&#x27;@appium/fake-plugin&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/fake-driver&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/types&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/logger&#x27;) no longer works; consumers must import it instead.
* require(&#x27;@appium/schema&#x27;) no longer works; consumers must import it instead.

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([9f4a11e](https://github.com/appium/appium/commit/9f4a11e7190290986d01743557e90e6e44f87638))
* convert remaining monorepo packages to ESM-only ([#22674](https://github.com/appium/appium/issues/22674)) ([3516e50](https://github.com/appium/appium/commit/3516e50ce6d022f4c0dc539071c593bf2983325f))

### Code Refactoring

* **base-plugin:** remove deprecated legacy logger and default export ([#22718](https://github.com/appium/appium/issues/22718)) ([62db5f0](https://github.com/appium/appium/commit/62db5f0b20c496b495ce27d490453861ddefb259))


## [3.3.4](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.3...@appium/base-plugin@3.3.4) (2026-08-24)

**Note:** Version bump only for package @appium/base-plugin





## [3.3.3](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.2...@appium/base-plugin@3.3.3) (2026-07-25)


### Bug Fixes

* Typescript references ([#22458](https://github.com/appium/appium/issues/22458)) ([fd70da7](https://github.com/appium/appium/commit/fd70da7ab407bf1f6fec8a3576b9a33f0aef9b69))



## [3.3.2](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.1...@appium/base-plugin@3.3.2) (2026-06-18)

**Note:** Version bump only for package @appium/base-plugin





## [3.3.1](https://github.com/appium/appium/compare/@appium/base-plugin@3.3.0...@appium/base-plugin@3.3.1) (2026-06-18)

**Note:** Version bump only for package @appium/base-plugin





## [3.3.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.2.4...@appium/base-plugin@3.3.0) (2026-05-31)


### Features

* add IPC channels per session for drivers and plugins to communicate ([#22211](https://github.com/appium/appium/issues/22211)) ([97c879c](https://github.com/appium/appium/commit/97c879cdd02e6fcccaaea45a8d1a7088bed4ae66)), closes [#22206](https://github.com/appium/appium/issues/22206)



## [3.2.4](https://github.com/appium/appium/compare/@appium/base-plugin@3.2.3...@appium/base-plugin@3.2.4) (2026-05-07)

**Note:** Version bump only for package @appium/base-plugin





## [3.2.3](https://github.com/appium/appium/compare/@appium/base-plugin@3.2.2...@appium/base-plugin@3.2.3) (2026-05-06)

**Note:** Version bump only for package @appium/base-plugin





## [3.2.2](https://github.com/appium/appium/compare/@appium/base-plugin@3.2.1...@appium/base-plugin@3.2.2) (2026-05-06)

**Note:** Version bump only for package @appium/base-plugin





## [3.2.1](https://github.com/appium/appium/compare/@appium/base-plugin@3.2.0...@appium/base-plugin@3.2.1) (2026-04-23)


### Bug Fixes

* All the rest of linter warnings ([#22183](https://github.com/appium/appium/issues/22183)) ([efe167f](https://github.com/appium/appium/commit/efe167f59a0a19515b78a53346e5d0b3fc4c744c))



## [3.2.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.1.1...@appium/base-plugin@3.2.0) (2026-04-09)


### Features

* use exact version for dependencies in monorepo packages instead of ^ ([#22090](https://github.com/appium/appium/issues/22090)) ([86c8f23](https://github.com/appium/appium/commit/86c8f23a670d0bbc2d359a8235828606bd36e6aa))



## [3.1.1](https://github.com/appium/appium/compare/@appium/base-plugin@3.1.0...@appium/base-plugin@3.1.1) (2026-03-09)

**Note:** Version bump only for package @appium/base-plugin





## [3.1.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.6...@appium/base-plugin@3.1.0) (2026-03-08)


### Features

* **base-plugin:** Migrate to typescript ([#21918](https://github.com/appium/appium/issues/21918)) ([07b573d](https://github.com/appium/appium/commit/07b573df270273d26691f77ee80cd415402b1508))



## [3.0.6](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.5...@appium/base-plugin@3.0.6) (2026-01-26)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.5](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.4...@appium/base-plugin@3.0.5) (2025-12-04)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.4](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.3...@appium/base-plugin@3.0.4) (2025-11-12)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.3](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.2...@appium/base-plugin@3.0.3) (2025-10-08)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.2](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.1...@appium/base-plugin@3.0.2) (2025-09-09)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.1](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.0...@appium/base-plugin@3.0.1) (2025-08-20)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.0](https://github.com/appium/appium/compare/@appium/base-plugin@3.0.0-rc.2...@appium/base-plugin@3.0.0) (2025-08-18)

**Note:** Version bump only for package @appium/base-plugin





## [3.0.0-rc.2](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.3...@appium/base-plugin@3.0.0-rc.2) (2025-08-14)


### ⚠ BREAKING CHANGES

* set minimum Node.js version to v20.19.0 (#21394)

### Features

* **base-driver:** Migrate protocol.js to typescript ([#21241](https://github.com/appium/appium/issues/21241)) ([023cd43](https://github.com/appium/appium/commit/023cd43a58f85a66971cfc7aed2656aeeb014032))


### Miscellaneous Chores

* set minimum Node.js version to v20.19.0 ([#21394](https://github.com/appium/appium/issues/21394)) ([37e22c4](https://github.com/appium/appium/commit/37e22c4f9c9920cea3f340841ab1b7c60e3147e9))



## [2.3.7](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.6...@appium/base-plugin@2.3.7) (2025-06-01)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.6](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.5...@appium/base-plugin@2.3.6) (2025-04-25)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.5](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.4...@appium/base-plugin@2.3.5) (2025-03-17)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.4](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.3...@appium/base-plugin@2.3.4) (2025-03-11)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.3](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.2...@appium/base-plugin@2.3.3) (2025-02-20)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.2](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.1...@appium/base-plugin@2.3.2) (2025-02-20)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.1](https://github.com/appium/appium/compare/@appium/base-plugin@2.3.0...@appium/base-plugin@2.3.1) (2025-02-19)

**Note:** Version bump only for package @appium/base-plugin





## [2.3.0](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.52...@appium/base-plugin@2.3.0) (2025-01-08)


### Features

* **appium,base-driver,base-plugin:** allow plugins to define custom bidi commands and emit bidi events ([#20876](https://github.com/appium/appium/issues/20876)) ([8df1c21](https://github.com/appium/appium/commit/8df1c217a15d30300c04b9f59cdbdffa70325828))



## [2.2.52](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.51...@appium/base-plugin@2.2.52) (2025-01-06)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.51](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.50...@appium/base-plugin@2.2.51) (2025-01-02)


### Bug Fixes

* Reduce linter warnings ([#20860](https://github.com/appium/appium/issues/20860)) ([65658cc](https://github.com/appium/appium/commit/65658ccbdde9144c45cb5aad6a9089a5d6f3a0a3))



## [2.2.50](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.49...@appium/base-plugin@2.2.50) (2024-12-05)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.49](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.48...@appium/base-plugin@2.2.49) (2024-12-02)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.48](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.47...@appium/base-plugin@2.2.48) (2024-11-29)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.47](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.46...@appium/base-plugin@2.2.47) (2024-10-24)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.46](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.45...@appium/base-plugin@2.2.46) (2024-10-15)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.45](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.44...@appium/base-plugin@2.2.45) (2024-09-26)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.44](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.43...@appium/base-plugin@2.2.44) (2024-09-16)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.43](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.42...@appium/base-plugin@2.2.43) (2024-08-07)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.42](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.41...@appium/base-plugin@2.2.42) (2024-07-10)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.41](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.40...@appium/base-plugin@2.2.41) (2024-06-28)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.40](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.39...@appium/base-plugin@2.2.40) (2024-06-27)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.39](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.38...@appium/base-plugin@2.2.39) (2024-06-11)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.38](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.37...@appium/base-plugin@2.2.38) (2024-06-11)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.37](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.36...@appium/base-plugin@2.2.37) (2024-06-11)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.36](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.35...@appium/base-plugin@2.2.36) (2024-06-10)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.35](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.34...@appium/base-plugin@2.2.35) (2024-06-06)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.34](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.33...@appium/base-plugin@2.2.34) (2024-06-06)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.33](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.32...@appium/base-plugin@2.2.33) (2024-06-06)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.32](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.31...@appium/base-plugin@2.2.32) (2024-05-27)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.31](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.30...@appium/base-plugin@2.2.31) (2024-04-21)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.30](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.29...@appium/base-plugin@2.2.30) (2024-04-16)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.29](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.28...@appium/base-plugin@2.2.29) (2024-04-08)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.28](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.27...@appium/base-plugin@2.2.28) (2024-02-13)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.27](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.26...@appium/base-plugin@2.2.27) (2024-02-06)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.26](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.25...@appium/base-plugin@2.2.26) (2024-01-03)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.25](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.24...@appium/base-plugin@2.2.25) (2023-12-18)


### Bug Fixes

* **docutils:** remove `@appium/typedoc-plugin-appium` and all other uses of `typedoc` ([#19465](https://github.com/appium/appium/issues/19465)) ([7528fcf](https://github.com/appium/appium/commit/7528fcf890f79f4017f5e718bb1952bf907ee479))



## [2.2.24](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.23...@appium/base-plugin@2.2.24) (2023-12-04)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.23](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.22...@appium/base-plugin@2.2.23) (2023-11-14)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.22](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.21...@appium/base-plugin@2.2.22) (2023-10-19)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.21](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.20...@appium/base-plugin@2.2.21) (2023-10-18)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.20](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.19...@appium/base-plugin@2.2.20) (2023-08-23)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.19](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.18...@appium/base-plugin@2.2.19) (2023-08-22)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.18](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.17...@appium/base-plugin@2.2.18) (2023-08-21)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.17](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.16...@appium/base-plugin@2.2.17) (2023-08-17)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.16](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.15...@appium/base-plugin@2.2.16) (2023-07-24)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.15](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.14...@appium/base-plugin@2.2.15) (2023-07-03)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.14](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.13...@appium/base-plugin@2.2.14) (2023-06-29)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.13](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.12...@appium/base-plugin@2.2.13) (2023-06-15)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.12](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.11...@appium/base-plugin@2.2.12) (2023-06-14)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.11](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.10...@appium/base-plugin@2.2.11) (2023-06-14)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.10](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.9...@appium/base-plugin@2.2.10) (2023-05-19)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.9](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.8...@appium/base-plugin@2.2.9) (2023-05-19)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.8](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.7...@appium/base-plugin@2.2.8) (2023-05-17)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.7](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.6...@appium/base-plugin@2.2.7) (2023-04-14)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.6](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.5...@appium/base-plugin@2.2.6) (2023-04-10)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.5](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.4...@appium/base-plugin@2.2.5) (2023-04-03)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.4](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.3...@appium/base-plugin@2.2.4) (2023-03-28)


### Bug Fixes

* **base-driver,base-plugin,types:** update PluginCommand and DriverCommand types ([0dcd5fa](https://github.com/appium/appium/commit/0dcd5fa371af523c6527e55de4cff6cd472fde22))





## [2.2.3](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.2...@appium/base-plugin@2.2.3) (2023-03-08)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.2](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.1...@appium/base-plugin@2.2.2) (2023-02-24)

**Note:** Version bump only for package @appium/base-plugin





## [2.2.1](https://github.com/appium/appium/compare/@appium/base-plugin@2.2.0...@appium/base-plugin@2.2.1) (2023-02-09)

**Note:** Version bump only for package @appium/base-plugin





# [2.2.0](https://github.com/appium/appium/compare/@appium/base-plugin@2.1.3...@appium/base-plugin@2.2.0) (2023-01-23)


### Features

* **base-plugin:** add ability for plugins to implement execute methods ([84abed9](https://github.com/appium/appium/commit/84abed920a1dc796ff09013ce86079de5a25fe50))





## [2.1.3](https://github.com/appium/appium/compare/@appium/base-plugin@2.1.2...@appium/base-plugin@2.1.3) (2023-01-13)

**Note:** Version bump only for package @appium/base-plugin





## [2.1.2](https://github.com/appium/appium/compare/@appium/base-plugin@2.1.1...@appium/base-plugin@2.1.2) (2023-01-13)

**Note:** Version bump only for package @appium/base-plugin





## [2.1.1](https://github.com/appium/appium/compare/@appium/base-plugin@2.1.0...@appium/base-plugin@2.1.1) (2023-01-13)

**Note:** Version bump only for package @appium/base-plugin





# [2.1.0](https://github.com/appium/appium/compare/@appium/base-plugin@2.0.1...@appium/base-plugin@2.1.0) (2023-01-13)


### Features

* **typedoc-appium-plugin:** implement cross-referencing of methods ([8b33414](https://github.com/appium/appium/commit/8b334149018f7d49448da9e7982356c72bcd468e))





## [2.0.1](https://github.com/appium/appium/compare/@appium/base-plugin@2.0.0...@appium/base-plugin@2.0.1) (2022-12-21)

**Note:** Version bump only for package @appium/base-plugin

# [2.0.0](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.5...@appium/base-plugin@2.0.0) (2022-12-14)

### Bug Fixes

- **base-plugin:** do not define a new method ([3cd7950](https://github.com/appium/appium/commit/3cd79509f88714cf371a591e4e0ac000b66d92b6))

- chore!: set engines to minimum Node.js v14.17.0 ([a1dbe6c](https://github.com/appium/appium/commit/a1dbe6c43efe76604943a607d402f4c8b864d652))

### Features

- experimental support for typedoc generation ([4746080](https://github.com/appium/appium/commit/4746080e54ed8bb494cbc7c6ce83db503bf6bb52))

### BREAKING CHANGES

- Appium now supports version range `^14.17.0 || ^16.13.0 || >=18.0.0`

## [1.10.5](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.4...@appium/base-plugin@1.10.5) (2022-10-14)

**Note:** Version bump only for package @appium/base-plugin

## [1.10.4](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.3...@appium/base-plugin@1.10.4) (2022-10-13)

**Note:** Version bump only for package @appium/base-plugin

## [1.10.3](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.2...@appium/base-plugin@1.10.3) (2022-09-07)

**Note:** Version bump only for package @appium/base-plugin

## [1.10.2](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.1...@appium/base-plugin@1.10.2) (2022-08-10)

**Note:** Version bump only for package @appium/base-plugin

## [1.10.1](https://github.com/appium/appium/compare/@appium/base-plugin@1.10.0...@appium/base-plugin@1.10.1) (2022-08-03)

### Bug Fixes

- **appium,base-driver,base-plugin,doctor,docutils,eslint-config-appium,execute-driver-plugin,fake-driver,fake-plugin,gulp-plugins,images-plugin,opencv,relaxed-caps-plugin,schema,support,test-support,types,universal-xml-plugin:** update engines ([d8d2382](https://github.com/appium/appium/commit/d8d2382327ba7b7db8a4d1cad987c0e60184c92d))

# [1.10.0](https://github.com/appium/appium/compare/@appium/base-plugin@1.9.2...@appium/base-plugin@1.10.0) (2022-07-28)

### Features

- **appium,base-driver,base-plugin,test-support,types:** move test fixtures into test-support ([70d88cb](https://github.com/appium/appium/commit/70d88cb86f28354efe313cc6be6a0afef20b38b3))

## [1.9.2](https://github.com/appium/appium/compare/@appium/base-plugin@1.9.1...@appium/base-plugin@1.9.2) (2022-06-04)

**Note:** Version bump only for package @appium/base-plugin

## [1.9.1](https://github.com/appium/appium/compare/@appium/base-plugin@1.9.0...@appium/base-plugin@1.9.1) (2022-05-31)

**Note:** Version bump only for package @appium/base-plugin

# [1.9.0](https://github.com/appium/appium/compare/@appium/base-plugin@1.8.5...@appium/base-plugin@1.9.0) (2022-05-31)

### Bug Fixes

- **appium:** fix extension autoinstall postinstall script ([3e2c05d](https://github.com/appium/appium/commit/3e2c05d8a290072484afde34fe5fd968618f6359)), closes [#16924](https://github.com/appium/appium/issues/16924)
- **types,base-plugin:** fix static prop types for plugins ([2289b45](https://github.com/appium/appium/commit/2289b4527208c595b2758b9b14d86a2ab91ac15f))

### Features

- **base-plugin:** prepare for use by plugins ([5e96a6d](https://github.com/appium/appium/commit/5e96a6d2a7a79e96de03802b05406325765f15ab))

## [1.8.5](https://github.com/appium/appium/compare/@appium/base-plugin@1.8.4...@appium/base-plugin@1.8.5) (2022-05-02)

**Note:** Version bump only for package @appium/base-plugin

## [1.8.4](https://github.com/appium/appium/compare/@appium/base-plugin@1.8.3...@appium/base-plugin@1.8.4) (2022-04-20)

**Note:** Version bump only for package @appium/base-plugin

## [1.8.3](https://github.com/appium/appium/compare/@appium/base-plugin@1.8.2...@appium/base-plugin@1.8.3) (2022-04-20)

**Note:** Version bump only for package @appium/base-plugin

## 1.8.2 (2022-04-20)

### Bug Fixes

- **base-plugin:** correct version ([b438249](https://github.com/appium/appium/commit/b438249583ef7950dc5f23e51049c677de24b716))
- **base-plugin:** use correct 'address' prop instead of 'host' ([dc9fa62](https://github.com/appium/appium/commit/dc9fa6236db7dbaaeccdbe9e8dcb83bde179ed72))
