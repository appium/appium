# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [5.1.1](https://github.com/appium/appium/compare/@appium/fake-plugin@5.1.0...@appium/fake-plugin@5.1.1) (2026-12-29)

**Note:** Version bump only for package @appium/fake-plugin





## [5.1.0](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.2...@appium/fake-plugin@5.1.0) (2026-12-09)

### Features

* **appium:** deliver Appium&#x27;s own BiDi events on forwarded connections ([#23264](https://github.com/appium/appium/issues/23264)) ([7a54ebc](https://github.com/appium/appium/commit/7a54ebcc5cf73f5370587f002a87353d4786a011))


## [5.0.2](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.1...@appium/fake-plugin@5.0.2) (2026-11-27)

**Note:** Version bump only for package @appium/fake-plugin





## [5.0.1](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0...@appium/fake-plugin@5.0.1) (2026-11-23)

**Note:** Version bump only for package @appium/fake-plugin





## [5.0.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.4.3...@appium/fake-plugin@5.0.0) (2026-11-15)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.
* **base-driver:** The protected BaseDriver#commandsQueueGuard beyond promise-based acquire(key, fn) - it is now an asyncbox AsyncLock, so callback-style acquire() and the internal queues field are gone (use getQueueLength() / isBusy()).
* **appium:** Drivers must use base-driver with shared command activity tracking. Custom timeout implementations must delegate timer creation to super.startNewCommandTimeout(); legacy private-counter implementations are no longer protected by method overrides.

* add fake driver/plugin example

* remove from readme

* Remove actions needed for driver updates in migration guide

Removed the section detailing actions needed for driver updates related to shared command activity tracking.

* refactor(base-driver): simplify shutdown promise handling

* Add actions needed for custom startNewCommandTimeout

Updated migration guide to include new requirements for custom command timeout implementations.
* **base-driver:** @appium/base-driver&#x27;s default export (BaseDriver) and @appium/base-driver&#x27;s basedriver/helpers.js default export are removed; use the named exports instead. The appium/driver.js and driver.d.ts re-exports of the default are removed accordingly.
* **base-driver:** BaseDriver.reset() is removed; it was unused, not part of any protocol route or the Driver interface, and had no callers in this monorepo or any driver package that was checked.
* **base-driver:** BaseDriver&#x27;s constructor is removed in favor of inherited DriverCore construction; opts is no longer a required constructor argument (it now defaults to {}, matching DriverCore).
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
* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([421cc21](https://github.com/appium/appium/commit/421cc21a05098a2cd6fc45bd89f09f0e617ead9c))

### Bug Fixes

* **appium:** track idle timeout across plugin commands ([#22946](https://github.com/appium/appium/issues/22946)) ([c128858](https://github.com/appium/appium/commit/c128858a0858c8e1fd0fcd90e716bd379ad6b223))
* **base-driver:** use AsyncLock from asyncbox instead of async-lock ([#23066](https://github.com/appium/appium/issues/23066)) ([942fc70](https://github.com/appium/appium/commit/942fc700e781cd28e759e0ac2662e5f9e0a48d40))
* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([5b06c47](https://github.com/appium/appium/commit/5b06c47bc635c645f2cfe45c01d50caffc944b7a))
* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([65a26f4](https://github.com/appium/appium/commit/65a26f4b812338c53686b0b3c74797c76ed0fd4a))
* use native ESM entrypoint detection ([#22868](https://github.com/appium/appium/issues/22868)) ([393a4f1](https://github.com/appium/appium/commit/393a4f1e15ed22556afab901e37db34a32d69c42))

### Code Refactoring

* **base-driver:** replace command mixin with explicit named exports ([#22741](https://github.com/appium/appium/issues/22741)) ([1f6de6f](https://github.com/appium/appium/commit/1f6de6f1239f60d508aff999941c9876995a437e))


## [5.0.0-beta.8](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.7...@appium/fake-plugin@5.0.0-beta.8) (2026-11-13)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.

### Features

* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([ddc1d55](https://github.com/appium/appium/commit/ddc1d555dbf04d1cdd4dfd79139e48b1b077817b))


## [5.0.0-beta.7](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.6...@appium/fake-plugin@5.0.0-beta.7) (2026-10-31)
## [4.4.3](https://github.com/appium/appium/compare/@appium/fake-plugin@4.4.2...@appium/fake-plugin@4.4.3) (2026-11-14)

**Note:** Version bump only for package @appium/fake-plugin





## [4.4.2](https://github.com/appium/appium/compare/@appium/fake-plugin@4.4.1...@appium/fake-plugin@4.4.2) (2026-10-27)

**Note:** Version bump only for package @appium/fake-plugin





## [5.0.0-beta.6](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.5...@appium/fake-plugin@5.0.0-beta.6) (2026-10-26)

### ⚠ BREAKING CHANGES

* **base-driver:** The protected BaseDriver#commandsQueueGuard beyond promise-based acquire(key, fn) - it is now an asyncbox AsyncLock, so callback-style acquire() and the internal queues field are gone (use getQueueLength() / isBusy()).

### Bug Fixes

* **base-driver:** use AsyncLock from asyncbox instead of async-lock ([#23066](https://github.com/appium/appium/issues/23066)) ([17421ae](https://github.com/appium/appium/commit/17421ae61fa9f9e74a52b116f3ed2ee3c09fbc1f))


## [5.0.0-beta.5](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.4...@appium/fake-plugin@5.0.0-beta.5) (2026-10-18)

### ⚠ BREAKING CHANGES

* **appium:** Drivers must use base-driver with shared command activity tracking. Custom timeout implementations must delegate timer creation to super.startNewCommandTimeout(); legacy private-counter implementations are no longer protected by method overrides.

* add fake driver/plugin example

* remove from readme

* Remove actions needed for driver updates in migration guide

Removed the section detailing actions needed for driver updates related to shared command activity tracking.

* refactor(base-driver): simplify shutdown promise handling

* Add actions needed for custom startNewCommandTimeout

Updated migration guide to include new requirements for custom command timeout implementations.

### Bug Fixes

* **appium:** track idle timeout across plugin commands ([#22946](https://github.com/appium/appium/issues/22946)) ([c10c413](https://github.com/appium/appium/commit/c10c41384cdb4276faaab1a908cf9f80a77464a5))


## [5.0.0-beta.4](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.3...@appium/fake-plugin@5.0.0-beta.4) (2026-10-09)
## [4.4.1](https://github.com/appium/appium/compare/@appium/fake-plugin@4.4.0...@appium/fake-plugin@4.4.1) (2026-09-24)

**Note:** Version bump only for package @appium/fake-plugin





## [5.0.0-beta.3](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.2...@appium/fake-plugin@5.0.0-beta.3) (2026-10-05)

### Bug Fixes

* use native ESM entrypoint detection ([#22868](https://github.com/appium/appium/issues/22868)) ([e391bb2](https://github.com/appium/appium/commit/e391bb249fec5f700a6d63a747ff921a80689fb5))


## [5.0.0-beta.2](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.1...@appium/fake-plugin@5.0.0-beta.2) (2026-09-27)

**Note:** Version bump only for package @appium/fake-plugin





## [5.0.0-beta.1](https://github.com/appium/appium/compare/@appium/fake-plugin@5.0.0-beta.0...@appium/fake-plugin@5.0.0-beta.1) (2026-09-19)

### Bug Fixes

* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([b09efc3](https://github.com/appium/appium/commit/b09efc31c6967bbcf2c4314db9d2a0b6454fa8fb))


## [5.0.0-beta.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.4.0...@appium/fake-plugin@5.0.0-beta.0) (2026-09-19)

### ⚠ BREAKING CHANGES

* **base-driver:** @appium/base-driver&#x27;s default export (BaseDriver) and @appium/base-driver&#x27;s basedriver/helpers.js default export are removed; use the named exports instead. The appium/driver.js and driver.d.ts re-exports of the default are removed accordingly.
* **base-driver:** BaseDriver.reset() is removed; it was unused, not part of any protocol route or the Driver interface, and had no callers in this monorepo or any driver package that was checked.
* **base-driver:** BaseDriver&#x27;s constructor is removed in favor of inherited DriverCore construction; opts is no longer a required constructor argument (it now defaults to {}, matching DriverCore).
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

### Bug Fixes

* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([bcf1c57](https://github.com/appium/appium/commit/bcf1c579997b8dbb8292b1a77583aeef40b11ba4))

### Code Refactoring

* **base-driver:** replace command mixin with explicit named exports ([#22741](https://github.com/appium/appium/issues/22741)) ([506bfee](https://github.com/appium/appium/commit/506bfeeb9aa15c0dd1f481868d347cb9b0d37f86))


## [4.4.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.3.3...@appium/fake-plugin@4.4.0) (2026-08-24)

### Features

* **base-driver:** add httpServer.frontRouter for global extension middleware ([#22632](https://github.com/appium/appium/issues/22632)) ([f06226b](https://github.com/appium/appium/commit/f06226b7bb2fb7ee2f3a61833f4a1d7777d4ef21))


## [4.3.3](https://github.com/appium/appium/compare/@appium/fake-plugin@4.3.2...@appium/fake-plugin@4.3.3) (2026-07-25)


### Bug Fixes

* Typescript references ([#22458](https://github.com/appium/appium/issues/22458)) ([fd70da7](https://github.com/appium/appium/commit/fd70da7ab407bf1f6fec8a3576b9a33f0aef9b69))



## [4.3.2](https://github.com/appium/appium/compare/@appium/fake-plugin@4.3.1...@appium/fake-plugin@4.3.2) (2026-06-18)

**Note:** Version bump only for package @appium/fake-plugin





## [4.3.1](https://github.com/appium/appium/compare/@appium/fake-plugin@4.3.0...@appium/fake-plugin@4.3.1) (2026-06-18)

**Note:** Version bump only for package @appium/fake-plugin





## [4.3.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.2.4...@appium/fake-plugin@4.3.0) (2026-05-31)


### Features

* add IPC channels per session for drivers and plugins to communicate ([#22211](https://github.com/appium/appium/issues/22211)) ([97c879c](https://github.com/appium/appium/commit/97c879cdd02e6fcccaaea45a8d1a7088bed4ae66)), closes [#22206](https://github.com/appium/appium/issues/22206)



## [4.2.4](https://github.com/appium/appium/compare/@appium/fake-plugin@4.2.3...@appium/fake-plugin@4.2.4) (2026-05-07)

**Note:** Version bump only for package @appium/fake-plugin





## [4.2.3](https://github.com/appium/appium/compare/@appium/fake-plugin@4.2.2...@appium/fake-plugin@4.2.3) (2026-05-06)

**Note:** Version bump only for package @appium/fake-plugin





## [4.2.2](https://github.com/appium/appium/compare/@appium/fake-plugin@4.2.1...@appium/fake-plugin@4.2.2) (2026-05-06)

**Note:** Version bump only for package @appium/fake-plugin





## [4.2.1](https://github.com/appium/appium/compare/@appium/fake-plugin@4.2.0...@appium/fake-plugin@4.2.1) (2026-04-23)


### Bug Fixes

* All the rest of linter warnings ([#22183](https://github.com/appium/appium/issues/22183)) ([efe167f](https://github.com/appium/appium/commit/efe167f59a0a19515b78a53346e5d0b3fc4c744c))



## [4.2.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.1.1...@appium/fake-plugin@4.2.0) (2026-04-09)


### Features

* use exact version for dependencies in monorepo packages instead of ^ ([#22090](https://github.com/appium/appium/issues/22090)) ([86c8f23](https://github.com/appium/appium/commit/86c8f23a670d0bbc2d359a8235828606bd36e6aa))



## [4.1.1](https://github.com/appium/appium/compare/@appium/fake-plugin@4.1.0...@appium/fake-plugin@4.1.1) (2026-03-09)

**Note:** Version bump only for package @appium/fake-plugin





## [4.1.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.6...@appium/fake-plugin@4.1.0) (2026-03-08)


### Features

* **fake-plugin:** Migrate to typescript ([#21913](https://github.com/appium/appium/issues/21913)) ([7b139d7](https://github.com/appium/appium/commit/7b139d7e3543381c67191abf253314eb4630b0ac))


### Bug Fixes

* Move @appium/types to dev dependencies for various packages ([#21920](https://github.com/appium/appium/issues/21920)) ([2615935](https://github.com/appium/appium/commit/261593593947bc59e7a937e518fc6f019cafda7a))



## [4.0.6](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.5...@appium/fake-plugin@4.0.6) (2026-01-26)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.5](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.4...@appium/fake-plugin@4.0.5) (2025-12-04)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.4](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.3...@appium/fake-plugin@4.0.4) (2025-11-12)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.3](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.2...@appium/fake-plugin@4.0.3) (2025-10-08)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.2](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.1...@appium/fake-plugin@4.0.2) (2025-09-09)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.1](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.0...@appium/fake-plugin@4.0.1) (2025-08-20)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.0](https://github.com/appium/appium/compare/@appium/fake-plugin@4.0.0-rc.1...@appium/fake-plugin@4.0.0) (2025-08-18)

**Note:** Version bump only for package @appium/fake-plugin





## [4.0.0-rc.1](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.3...@appium/fake-plugin@4.0.0-rc.1) (2025-08-14)


### ⚠ BREAKING CHANGES

* set minimum Node.js version to v20.19.0 (#21394)

### Features

* **base-driver:** Remove deprecated routes ([#21134](https://github.com/appium/appium/issues/21134)) ([4716f40](https://github.com/appium/appium/commit/4716f40226da0a1743f4e570a99c67ce9d581b50))


### Miscellaneous Chores

* set minimum Node.js version to v20.19.0 ([#21394](https://github.com/appium/appium/issues/21394)) ([37e22c4](https://github.com/appium/appium/commit/37e22c4f9c9920cea3f340841ab1b7c60e3147e9))



## [3.2.7](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.6...@appium/fake-plugin@3.2.7) (2025-06-01)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.6](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.5...@appium/fake-plugin@3.2.6) (2025-04-25)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.5](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.4...@appium/fake-plugin@3.2.5) (2025-03-17)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.4](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.3...@appium/fake-plugin@3.2.4) (2025-03-11)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.3](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.2...@appium/fake-plugin@3.2.3) (2025-02-20)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.2](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.1...@appium/fake-plugin@3.2.2) (2025-02-20)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.1](https://github.com/appium/appium/compare/@appium/fake-plugin@3.2.0...@appium/fake-plugin@3.2.1) (2025-02-19)

**Note:** Version bump only for package @appium/fake-plugin





## [3.2.0](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.56...@appium/fake-plugin@3.2.0) (2025-01-08)


### Features

* **appium,base-driver,base-plugin:** allow plugins to define custom bidi commands and emit bidi events ([#20876](https://github.com/appium/appium/issues/20876)) ([8df1c21](https://github.com/appium/appium/commit/8df1c217a15d30300c04b9f59cdbdffa70325828))



## [3.1.56](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.55...@appium/fake-plugin@3.1.56) (2025-01-06)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.55](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.54...@appium/fake-plugin@3.1.55) (2025-01-02)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.54](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.53...@appium/fake-plugin@3.1.54) (2024-12-05)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.53](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.52...@appium/fake-plugin@3.1.53) (2024-12-02)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.52](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.51...@appium/fake-plugin@3.1.52) (2024-11-29)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.51](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.50...@appium/fake-plugin@3.1.51) (2024-10-24)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.50](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.49...@appium/fake-plugin@3.1.50) (2024-10-15)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.49](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.48...@appium/fake-plugin@3.1.49) (2024-09-26)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.48](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.47...@appium/fake-plugin@3.1.48) (2024-09-16)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.47](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.46...@appium/fake-plugin@3.1.47) (2024-08-07)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.46](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.45...@appium/fake-plugin@3.1.46) (2024-07-10)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.45](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.44...@appium/fake-plugin@3.1.45) (2024-06-28)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.44](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.43...@appium/fake-plugin@3.1.44) (2024-06-27)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.43](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.42...@appium/fake-plugin@3.1.43) (2024-06-11)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.42](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.41...@appium/fake-plugin@3.1.42) (2024-06-11)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.41](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.40...@appium/fake-plugin@3.1.41) (2024-06-11)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.40](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.39...@appium/fake-plugin@3.1.40) (2024-06-10)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.39](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.38...@appium/fake-plugin@3.1.39) (2024-06-06)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.38](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.37...@appium/fake-plugin@3.1.38) (2024-06-06)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.37](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.36...@appium/fake-plugin@3.1.37) (2024-06-06)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.36](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.35...@appium/fake-plugin@3.1.36) (2024-05-27)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.35](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.34...@appium/fake-plugin@3.1.35) (2024-04-21)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.34](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.33...@appium/fake-plugin@3.1.34) (2024-04-16)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.33](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.32...@appium/fake-plugin@3.1.33) (2024-04-08)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.32](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.31...@appium/fake-plugin@3.1.32) (2024-02-13)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.31](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.30...@appium/fake-plugin@3.1.31) (2024-02-06)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.30](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.29...@appium/fake-plugin@3.1.30) (2024-01-03)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.29](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.28...@appium/fake-plugin@3.1.29) (2023-12-18)


### Bug Fixes

* **docutils:** remove `@appium/typedoc-plugin-appium` and all other uses of `typedoc` ([#19465](https://github.com/appium/appium/issues/19465)) ([7528fcf](https://github.com/appium/appium/commit/7528fcf890f79f4017f5e718bb1952bf907ee479))



## [3.1.28](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.27...@appium/fake-plugin@3.1.28) (2023-12-04)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.27](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.26...@appium/fake-plugin@3.1.27) (2023-11-14)


### Bug Fixes

* **support:** update definitelytyped ([5ae8df3](https://github.com/appium/appium/commit/5ae8df3c36c7f03fbf3420087b532086f6742348))



## [3.1.26](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.25...@appium/fake-plugin@3.1.26) (2023-10-19)


### Bug Fixes

* **support:** update definitelytyped ([a306ce7](https://github.com/appium/appium/commit/a306ce741a806d21bc44f3b979803b8af5da99aa))



## [3.1.25](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.24...@appium/fake-plugin@3.1.25) (2023-10-18)


### Bug Fixes

* **opencv:** update definitelytyped ([d2a9a99](https://github.com/appium/appium/commit/d2a9a99418af9ce9b569bb9b98ee396faab932bb))
* **support:** update definitelytyped ([b6a76ce](https://github.com/appium/appium/commit/b6a76ce91e2765c22f84e389b93f780e0b4490c0))



## [3.1.24](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.23...@appium/fake-plugin@3.1.24) (2023-08-23)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.23](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.22...@appium/fake-plugin@3.1.23) (2023-08-22)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.22](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.21...@appium/fake-plugin@3.1.22) (2023-08-21)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.21](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.20...@appium/fake-plugin@3.1.21) (2023-08-17)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.20](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.19...@appium/fake-plugin@3.1.20) (2023-07-24)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.19](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.18...@appium/fake-plugin@3.1.19) (2023-07-03)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.18](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.17...@appium/fake-plugin@3.1.18) (2023-06-29)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.17](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.16...@appium/fake-plugin@3.1.17) (2023-06-15)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.16](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.15...@appium/fake-plugin@3.1.16) (2023-06-14)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.15](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.14...@appium/fake-plugin@3.1.15) (2023-06-14)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.14](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.13...@appium/fake-plugin@3.1.14) (2023-05-19)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.13](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.12...@appium/fake-plugin@3.1.13) (2023-05-19)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.12](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.11...@appium/fake-plugin@3.1.12) (2023-05-17)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.11](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.10...@appium/fake-plugin@3.1.11) (2023-04-14)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.10](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.9...@appium/fake-plugin@3.1.10) (2023-04-10)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.9](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.8...@appium/fake-plugin@3.1.9) (2023-04-03)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.8](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.7...@appium/fake-plugin@3.1.8) (2023-03-28)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.7](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.6...@appium/fake-plugin@3.1.7) (2023-03-08)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.6](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.5...@appium/fake-plugin@3.1.6) (2023-02-24)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.5](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.4...@appium/fake-plugin@3.1.5) (2023-02-09)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.4](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.3...@appium/fake-plugin@3.1.4) (2023-01-23)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.3](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.2...@appium/fake-plugin@3.1.3) (2023-01-13)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.2](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.1...@appium/fake-plugin@3.1.2) (2023-01-13)

**Note:** Version bump only for package @appium/fake-plugin





## [3.1.1](https://github.com/appium/appium/compare/@appium/fake-plugin@3.1.0...@appium/fake-plugin@3.1.1) (2023-01-13)

**Note:** Version bump only for package @appium/fake-plugin





# [3.1.0](https://github.com/appium/appium/compare/@appium/fake-plugin@3.0.1...@appium/fake-plugin@3.1.0) (2023-01-13)


### Features

* **typedoc-appium-plugin:** implement cross-referencing of methods ([8b33414](https://github.com/appium/appium/commit/8b334149018f7d49448da9e7982356c72bcd468e))





## [3.0.1](https://github.com/appium/appium/compare/@appium/fake-plugin@3.0.0...@appium/fake-plugin@3.0.1) (2022-12-21)

**Note:** Version bump only for package @appium/fake-plugin

# [3.0.0](https://github.com/appium/appium/compare/@appium/fake-plugin@2.1.3...@appium/fake-plugin@3.0.0) (2022-12-14)

### Bug Fixes

- **fake-plugin,support:** type fixes for DT upgrade ([792e70b](https://github.com/appium/appium/commit/792e70be834330ee6480db3e1b79fbfec6f3f658))
- **opencv:** update definitelytyped ([32557f4](https://github.com/appium/appium/commit/32557f4bca5acc2f89cfd3a70f369cebeb94c588))

- chore!: set engines to minimum Node.js v14.17.0 ([a1dbe6c](https://github.com/appium/appium/commit/a1dbe6c43efe76604943a607d402f4c8b864d652))

### Features

- experimental support for typedoc generation ([4746080](https://github.com/appium/appium/commit/4746080e54ed8bb494cbc7c6ce83db503bf6bb52))

### BREAKING CHANGES

- Appium now supports version range `^14.17.0 || ^16.13.0 || >=18.0.0`

## [2.1.3](https://github.com/appium/appium/compare/@appium/fake-plugin@2.1.2...@appium/fake-plugin@2.1.3) (2022-10-14)

**Note:** Version bump only for package @appium/fake-plugin

## [2.1.2](https://github.com/appium/appium/compare/@appium/fake-plugin@2.1.1...@appium/fake-plugin@2.1.2) (2022-10-13)

**Note:** Version bump only for package @appium/fake-plugin

## [2.1.1](https://github.com/appium/appium/compare/@appium/fake-plugin@2.1.0...@appium/fake-plugin@2.1.1) (2022-09-07)

**Note:** Version bump only for package @appium/fake-plugin

# [2.1.0](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.5...@appium/fake-plugin@2.1.0) (2022-08-10)

### Features

- **appium,base-driver,fake-driver,fake-plugin,test-support,types:** updateServer receives cliArgs param ([d4b9833](https://github.com/appium/appium/commit/d4b983328af21d1e5c27a91e438e7934eb152ab1)), closes [#17304](https://github.com/appium/appium/issues/17304)

## [2.0.5](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.4...@appium/fake-plugin@2.0.5) (2022-08-03)

### Bug Fixes

- **appium,base-driver,base-plugin,doctor,docutils,eslint-config-appium,execute-driver-plugin,fake-driver,fake-plugin,gulp-plugins,images-plugin,opencv,relaxed-caps-plugin,schema,support,test-support,types,universal-xml-plugin:** update engines ([d8d2382](https://github.com/appium/appium/commit/d8d2382327ba7b7db8a4d1cad987c0e60184c92d))

## [2.0.4](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.3...@appium/fake-plugin@2.0.4) (2022-07-28)

### Bug Fixes

- **fake-plugin:** add index.js to published package ([2bd8b41](https://github.com/appium/appium/commit/2bd8b417a4b6bfc6f36b49381bf75f8a86bc0c68))
- moved type packages to deps of specific packages ([f9129df](https://github.com/appium/appium/commit/f9129dfee32fcc3f89ffcfa69fb83b7c2419c24f))

## [2.0.3](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.2...@appium/fake-plugin@2.0.3) (2022-06-04)

**Note:** Version bump only for package @appium/fake-plugin

## [2.0.2](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.1...@appium/fake-plugin@2.0.2) (2022-06-01)

### Bug Fixes

- **execute-driver-plugin,fake-plugin,images-plugin,relaxed-caps-plugin,universal-xml-plugin:** ensure babel runtime is present ([df64612](https://github.com/appium/appium/commit/df64612d98c35fd64219816269f83f628e538fe2))

## [2.0.1](https://github.com/appium/appium/compare/@appium/fake-plugin@2.0.0...@appium/fake-plugin@2.0.1) (2022-05-31)

**Note:** Version bump only for package @appium/fake-plugin

# [2.0.0](https://github.com/appium/appium/compare/@appium/fake-plugin@1.3.4...@appium/fake-plugin@2.0.0) (2022-05-31)

### Bug Fixes

- **appium:** fix extension autoinstall postinstall script ([3e2c05d](https://github.com/appium/appium/commit/3e2c05d8a290072484afde34fe5fd968618f6359)), closes [#16924](https://github.com/appium/appium/issues/16924)

### Features

- **fake-plugin:** use peer deps ([eb460b9](https://github.com/appium/appium/commit/eb460b915aeb7c5eb781b73c2d12e2cde57409b8))

### BREAKING CHANGES

- **fake-plugin:** This now requires a peer dependency on `appium`

## [1.3.4](https://github.com/appium/appium/compare/@appium/fake-plugin@1.3.3...@appium/fake-plugin@1.3.4) (2022-05-02)

**Note:** Version bump only for package @appium/fake-plugin

## [1.3.3](https://github.com/appium/appium/compare/@appium/fake-plugin@1.2.2...@appium/fake-plugin@1.3.3) (2022-04-20)

**Note:** Version bump only for package @appium/fake-plugin

## [1.2.2](https://github.com/appium/appium/compare/@appium/fake-plugin@1.2.1...@appium/fake-plugin@1.2.2) (2022-04-20)

**Note:** Version bump only for package @appium/fake-plugin

## 1.2.1 (2022-04-20)

### Bug Fixes

- **fake-plugin:** fix bad merge ([ac575cc](https://github.com/appium/appium/commit/ac575cc81f39f398a4c3879fd202d027a15ddb01))
- **fake-plugin:** fix scripts ([8bcc143](https://github.com/appium/appium/commit/8bcc143bff5a1a03a38a57b0d448fe0b1ab057e9))
- **fake-plugin:** index.js must be a CJS script ([c29563f](https://github.com/appium/appium/commit/c29563f684e85a17105e5ba6864612264528b412))
