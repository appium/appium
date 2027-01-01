# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [4.0.4](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.3...@appium/plugin-test-support@4.0.4) (2026-12-29)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.3](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.2...@appium/plugin-test-support@4.0.3) (2026-12-09)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.1...@appium/plugin-test-support@4.0.2) (2026-11-27)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0...@appium/plugin-test-support@4.0.1) (2026-11-23)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@3.0.2...@appium/plugin-test-support@4.0.0) (2026-11-15)

### ⚠ BREAKING CHANGES

* **base-driver:** The protected BaseDriver#commandsQueueGuard beyond promise-based acquire(key, fn) - it is now an asyncbox AsyncLock, so callback-style acquire() and the internal queues field are gone (use getQueueLength() / isBusy()).
* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([8ad9193](https://github.com/appium/appium/commit/8ad9193115129e8bcae9fff7845dd753431ff687))

### Bug Fixes

* **base-driver:** use AsyncLock from asyncbox instead of async-lock ([#23066](https://github.com/appium/appium/issues/23066)) ([942fc70](https://github.com/appium/appium/commit/942fc700e781cd28e759e0ac2662e5f9e0a48d40))
* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([65a26f4](https://github.com/appium/appium/commit/65a26f4b812338c53686b0b3c74797c76ed0fd4a))


## [4.0.0-beta.7](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.6...@appium/plugin-test-support@4.0.0-beta.7) (2026-11-13)
## [3.0.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@3.0.1...@appium/plugin-test-support@3.0.2) (2026-10-27)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0-beta.6](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.5...@appium/plugin-test-support@4.0.0-beta.6) (2026-10-26)

### ⚠ BREAKING CHANGES

* **base-driver:** The protected BaseDriver#commandsQueueGuard beyond promise-based acquire(key, fn) - it is now an asyncbox AsyncLock, so callback-style acquire() and the internal queues field are gone (use getQueueLength() / isBusy()).

### Bug Fixes

* **base-driver:** use AsyncLock from asyncbox instead of async-lock ([#23066](https://github.com/appium/appium/issues/23066)) ([17421ae](https://github.com/appium/appium/commit/17421ae61fa9f9e74a52b116f3ed2ee3c09fbc1f))


## [4.0.0-beta.5](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.4...@appium/plugin-test-support@4.0.0-beta.5) (2026-10-18)
## [3.0.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@3.0.0...@appium/plugin-test-support@3.0.1) (2026-09-24)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0-beta.4](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.3...@appium/plugin-test-support@4.0.0-beta.4) (2026-10-09)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0-beta.3](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.2...@appium/plugin-test-support@4.0.0-beta.3) (2026-10-05)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0-beta.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.1...@appium/plugin-test-support@4.0.0-beta.2) (2026-09-27)

**Note:** Version bump only for package @appium/plugin-test-support





## [4.0.0-beta.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@4.0.0-beta.0...@appium/plugin-test-support@4.0.0-beta.1) (2026-09-19)

### Bug Fixes

* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([b09efc3](https://github.com/appium/appium/commit/b09efc31c6967bbcf2c4314db9d2a0b6454fa8fb))


## [4.0.0-beta.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@3.0.0...@appium/plugin-test-support@4.0.0-beta.0) (2026-09-19)

### ⚠ BREAKING CHANGES

* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([9f4a11e](https://github.com/appium/appium/commit/9f4a11e7190290986d01743557e90e6e44f87638))


## [3.0.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@2.0.1...@appium/plugin-test-support@3.0.0) (2026-08-24)

### ⚠ BREAKING CHANGES

* **plugin-test-support:** @appium/plugin-test-support is now an ESM-only package. It can no longer be loaded via CommonJS require(); consumers must use import or dynamic import(). Deep imports into the package&#x27;s internals are no longer possible — only the public entry point is exposed via exports.

### Features

* **plugin-test-support:** Migrate to ESM ([#22592](https://github.com/appium/appium/issues/22592)) ([ae549c8](https://github.com/appium/appium/commit/ae549c8613fcc6ece0d767588f96b9cf83fb5117))


## [2.0.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.2.4...@appium/plugin-test-support@2.0.1) (2026-07-25)


### Bug Fixes

* typescript config ([#22540](https://github.com/appium/appium/issues/22540)) ([ea6a2e1](https://github.com/appium/appium/commit/ea6a2e117f56c1d7ff459378700494407c51608e))



## [2.0.0]

### ⚠ BREAKING CHANGES

* Update the interface `E2ESetupOpts`. It does not accept `before` and `after` arguments anymore,
  as well as it does not do any assumptions about the used test framework anymore.
* Update the returned result of `pluginE2EHarness`. Instead of implicitly adding `before` and `after`
  mocha callbacks it returns `setup` and `teardown` callbacks, that could be explicitly invoked at appropriate
  test/suite stages.
* Remove dependencies on mocha.





## [1.2.4](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.2.3...@appium/plugin-test-support@1.2.4) (2026-06-18)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.2.3](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.2.2...@appium/plugin-test-support@1.2.3) (2026-05-31)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.2.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.2.1...@appium/plugin-test-support@1.2.2) (2026-05-06)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.2.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.2.0...@appium/plugin-test-support@1.2.1) (2026-04-23)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.2.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.1.0...@appium/plugin-test-support@1.2.0) (2026-04-09)


### Features

* use exact version for dependencies in monorepo packages instead of ^ ([#22090](https://github.com/appium/appium/issues/22090)) ([86c8f23](https://github.com/appium/appium/commit/86c8f23a670d0bbc2d359a8235828606bd36e6aa))



## [1.1.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.5...@appium/plugin-test-support@1.1.0) (2026-03-08)


### Features

* **plugin-test-support:** Migrate to typescript ([#21911](https://github.com/appium/appium/issues/21911)) ([27e7e5a](https://github.com/appium/appium/commit/27e7e5a4e2a95320aa681ed6fe106f71d2211e27))


### Bug Fixes

* Move @appium/types to dev dependencies for various packages ([#21920](https://github.com/appium/appium/issues/21920)) ([2615935](https://github.com/appium/appium/commit/261593593947bc59e7a937e518fc6f019cafda7a))



## [1.0.5](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.4...@appium/plugin-test-support@1.0.5) (2026-01-26)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.4](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.3...@appium/plugin-test-support@1.0.4) (2025-12-04)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.3](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.2...@appium/plugin-test-support@1.0.3) (2025-11-12)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.1...@appium/plugin-test-support@1.0.2) (2025-10-08)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.0...@appium/plugin-test-support@1.0.1) (2025-09-09)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@1.0.0-rc.1...@appium/plugin-test-support@1.0.0) (2025-08-18)

**Note:** Version bump only for package @appium/plugin-test-support





## [1.0.0-rc.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.51...@appium/plugin-test-support@1.0.0-rc.1) (2025-08-14)


### ⚠ BREAKING CHANGES

* set minimum Node.js version to v20.19.0 (#21394)

### Miscellaneous Chores

* set minimum Node.js version to v20.19.0 ([#21394](https://github.com/appium/appium/issues/21394)) ([37e22c4](https://github.com/appium/appium/commit/37e22c4f9c9920cea3f340841ab1b7c60e3147e9))



## [0.3.54](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.53...@appium/plugin-test-support@0.3.54) (2025-06-01)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.53](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.52...@appium/plugin-test-support@0.3.53) (2025-04-25)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.52](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.51...@appium/plugin-test-support@0.3.52) (2025-03-11)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.51](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.50...@appium/plugin-test-support@0.3.51) (2025-02-20)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.50](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.49...@appium/plugin-test-support@0.3.50) (2025-02-19)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.49](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.48...@appium/plugin-test-support@0.3.49) (2025-01-08)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.48](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.47...@appium/plugin-test-support@0.3.48) (2025-01-06)


### Bug Fixes

* **support:** update dependency teen_process to v2.2.3 ([#20882](https://github.com/appium/appium/issues/20882)) ([488e5de](https://github.com/appium/appium/commit/488e5dea82d3c525acf483952570e32f319f3722))



## [0.3.47](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.46...@appium/plugin-test-support@0.3.47) (2025-01-02)


### Bug Fixes

* Reduce linter warnings ([#20860](https://github.com/appium/appium/issues/20860)) ([65658cc](https://github.com/appium/appium/commit/65658ccbdde9144c45cb5aad6a9089a5d6f3a0a3))



## [0.3.46](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.45...@appium/plugin-test-support@0.3.46) (2024-12-05)


### Bug Fixes

* **support:** update dependency teen_process to v2.2.2 ([#20808](https://github.com/appium/appium/issues/20808)) ([c91683f](https://github.com/appium/appium/commit/c91683f50feea937ff8568eab6366465a6cf9a3e))



## [0.3.45](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.44...@appium/plugin-test-support@0.3.45) (2024-12-02)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.44](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.43...@appium/plugin-test-support@0.3.44) (2024-11-29)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.43](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.42...@appium/plugin-test-support@0.3.43) (2024-10-15)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.42](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.41...@appium/plugin-test-support@0.3.42) (2024-09-16)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.41](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.40...@appium/plugin-test-support@0.3.41) (2024-08-07)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.40](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.39...@appium/plugin-test-support@0.3.40) (2024-07-10)


### Bug Fixes

* **support:** update dependency teen_process to v2.1.10 ([86f843b](https://github.com/appium/appium/commit/86f843b9e1fc56576d7a08bf95838a58971e98b3))
* **support:** update dependency teen_process to v2.1.7 ([5226fa8](https://github.com/appium/appium/commit/5226fa897b90e9fec9be3e79a7d48fc7b4e0016d))
* **support:** update dependency teen_process to v2.2.0 ([06607da](https://github.com/appium/appium/commit/06607da92e93d015747fd6d6d5bdabe1b3ac58d2))



## [0.3.39](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.38...@appium/plugin-test-support@0.3.39) (2024-06-27)


### Bug Fixes

* **support:** update dependency teen_process to v2.1.5 ([bc388db](https://github.com/appium/appium/commit/bc388db1116f411f4b241105f5feae30418c9a27))
* **support:** update dependency teen_process to v2.1.6 ([5412461](https://github.com/appium/appium/commit/541246184dc7521c825ec1902775e681ea6f0db3))



## [0.3.38](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.37...@appium/plugin-test-support@0.3.38) (2024-06-11)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.37](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.36...@appium/plugin-test-support@0.3.37) (2024-06-11)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.36](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.35...@appium/plugin-test-support@0.3.36) (2024-06-11)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.35](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.34...@appium/plugin-test-support@0.3.35) (2024-06-10)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.34](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.33...@appium/plugin-test-support@0.3.34) (2024-06-06)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.33](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.32...@appium/plugin-test-support@0.3.33) (2024-06-06)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.32](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.31...@appium/plugin-test-support@0.3.32) (2024-06-06)


### Bug Fixes

* **support:** update dependency teen_process to v2.1.4 ([96a7a3f](https://github.com/appium/appium/commit/96a7a3f23bead7c1d18700550138cd2d70ce5e3c))



## [0.3.31](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.30...@appium/plugin-test-support@0.3.31) (2024-05-27)


### Bug Fixes

* **support:** update dependency teen_process to v2.1.3 ([b34ce3c](https://github.com/appium/appium/commit/b34ce3cff0279be5bb5dcb9228f7e058d27a5e72))



## [0.3.30](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.29...@appium/plugin-test-support@0.3.30) (2024-04-21)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.29](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.28...@appium/plugin-test-support@0.3.29) (2024-04-08)


### Bug Fixes

* **docutils:** update dependency typescript to v5.4.2 ([#19876](https://github.com/appium/appium/issues/19876)) ([2448fa0](https://github.com/appium/appium/commit/2448fa0145620657ccc72b5637f1b7737fe52580))



## [0.3.28](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.27...@appium/plugin-test-support@0.3.28) (2024-02-06)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.27](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.26...@appium/plugin-test-support@0.3.27) (2024-01-03)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.26](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.25...@appium/plugin-test-support@0.3.26) (2023-12-18)


### Bug Fixes

* **docutils:** remove `@appium/typedoc-plugin-appium` and all other uses of `typedoc` ([#19465](https://github.com/appium/appium/issues/19465)) ([7528fcf](https://github.com/appium/appium/commit/7528fcf890f79f4017f5e718bb1952bf907ee479))
* **support:** update dependency teen_process to v2.0.109 ([85dce4a](https://github.com/appium/appium/commit/85dce4a72b21e017b4661ddf997c096817e5fd7f))
* **support:** update dependency teen_process to v2.0.110 ([b602693](https://github.com/appium/appium/commit/b60269371662de4c42ccd7586512c9d685d95d52))
* **support:** update dependency teen_process to v2.0.112 ([#19491](https://github.com/appium/appium/issues/19491)) ([d2d8ea7](https://github.com/appium/appium/commit/d2d8ea7a105eb93f59793fbc4d3438a66a191cd8))
* **support:** update dependency teen_process to v2.1.1 ([b79ed2b](https://github.com/appium/appium/commit/b79ed2bed5329b904b15fa5b1fbde7885087c9ad))



## [0.3.25](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.24...@appium/plugin-test-support@0.3.25) (2023-12-04)


### Bug Fixes

* **support:** update dependency teen_process to v2.0.100 ([e50b53f](https://github.com/appium/appium/commit/e50b53fbea4aa3709adc3df4baf4945124d6a217))
* **support:** update dependency teen_process to v2.0.101 ([b837f8c](https://github.com/appium/appium/commit/b837f8ce14bd48edb6af62bca718a708d2b65f09))
* **support:** update dependency teen_process to v2.0.87 ([4df1712](https://github.com/appium/appium/commit/4df1712d9b0c3155e95e38a1aa552f036d37dcfe))
* **support:** update dependency teen_process to v2.0.89 ([c129111](https://github.com/appium/appium/commit/c1291116989159eb7e08d303354bc00262a9e784))
* **support:** update dependency teen_process to v2.0.91 ([6cedd48](https://github.com/appium/appium/commit/6cedd485d7007455151c6efc03dd6172d4a31259))
* **support:** update teen_process-related packages ([c637b05](https://github.com/appium/appium/commit/c637b052f45e0ae7ce68d29b9739718549302756))



## [0.3.24](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.23...@appium/plugin-test-support@0.3.24) (2023-11-14)


### Bug Fixes

* **support:** update dependency teen_process to v2.0.57 ([1fbd503](https://github.com/appium/appium/commit/1fbd503a66b965a9b32bbb6702062861a8480333))
* **support:** update dependency teen_process to v2.0.63 ([fa57192](https://github.com/appium/appium/commit/fa571925b7ac980cc99c8d23f659420eacd8546c))
* **support:** update dependency teen_process to v2.0.64 ([332bb59](https://github.com/appium/appium/commit/332bb59ee3fdd14c03f6b3c4fd6587a30319d568))
* **support:** update dependency teen_process to v2.0.66 ([3205b5d](https://github.com/appium/appium/commit/3205b5d06f073f1e5c7735c6e36ad08fdf091182))
* **support:** update dependency teen_process to v2.0.67 ([3b5ae2a](https://github.com/appium/appium/commit/3b5ae2ab17c74c9890b53c081aec146152f11c7a))
* **support:** update dependency teen_process to v2.0.73 ([8e453be](https://github.com/appium/appium/commit/8e453bed3f440c1dcf82f016f7d4431365b9cdff))
* **support:** update dependency teen_process to v2.0.75 ([fbb6fd9](https://github.com/appium/appium/commit/fbb6fd9a2780eb00c15584abeaf644a1fcdecb4d))
* **support:** update teen_process-related packages ([84d96db](https://github.com/appium/appium/commit/84d96dbae45dfe56218d32330f8ff2d26b750fb7))
* **support:** update teen_process-related packages ([3d0b97c](https://github.com/appium/appium/commit/3d0b97cae76c616da0aea5b92cebcd38d59263b7))



## [0.3.23](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.22...@appium/plugin-test-support@0.3.23) (2023-10-19)


### Bug Fixes

* **appium:** Make sure type definitions are always in sync across modules ([#19323](https://github.com/appium/appium/issues/19323)) ([de39013](https://github.com/appium/appium/commit/de39013ae501d4fc11988435737efb862cc1d820))



## [0.3.22](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.21...@appium/plugin-test-support@0.3.22) (2023-10-18)


### Bug Fixes

* **support:** update dependency teen_process to v2.0.10 ([bc1b56a](https://github.com/appium/appium/commit/bc1b56a3c162ed8686d3d7956c30eb1f7682b1a7))
* **support:** update dependency teen_process to v2.0.12 ([c5d6df7](https://github.com/appium/appium/commit/c5d6df7a000d64e8591a56ce5ef65baa2071a36b))
* **support:** update dependency teen_process to v2.0.13 ([a0c4b84](https://github.com/appium/appium/commit/a0c4b84fb7d3977b7a4ca0a07fadd49ee355791a))
* **support:** update dependency teen_process to v2.0.18 ([ffeebc7](https://github.com/appium/appium/commit/ffeebc74b72e5eadf658325e67708ae6ed5b8346))
* **support:** update dependency teen_process to v2.0.19 ([2ef40fe](https://github.com/appium/appium/commit/2ef40febdc717f54ea618ecfe1058b858fe2daf9))
* **support:** update dependency teen_process to v2.0.23 ([1b0459e](https://github.com/appium/appium/commit/1b0459edd656514d8706aab8e21cd4d40de2ec5d))
* **support:** update dependency teen_process to v2.0.24 ([bc72c66](https://github.com/appium/appium/commit/bc72c6676a5412b60e74bb143a223738ce059977))
* **support:** update dependency teen_process to v2.0.27 ([03b2aa6](https://github.com/appium/appium/commit/03b2aa6b6e45fa0ea24c4691b039255bc4399733))
* **support:** update dependency teen_process to v2.0.30 ([7cdb142](https://github.com/appium/appium/commit/7cdb1429a1104ad3699547f2a2dd9b237135891a))
* **support:** update dependency teen_process to v2.0.34 ([#19218](https://github.com/appium/appium/issues/19218)) ([c28fcef](https://github.com/appium/appium/commit/c28fcefa725fbce5a0464e57946051e3cb023d85))
* **support:** update dependency teen_process to v2.0.37 ([6d894be](https://github.com/appium/appium/commit/6d894bef6f377ebfdffdeb1adde7a72624844414))
* **support:** update dependency teen_process to v2.0.38 ([a32dc11](https://github.com/appium/appium/commit/a32dc1110125d0f1fac9c66c17f1309145a634c7))
* **support:** update dependency teen_process to v2.0.40 ([2837bcd](https://github.com/appium/appium/commit/2837bcdeb19532fe973a2902db5c8d730252d962))
* **support:** update dependency teen_process to v2.0.41 ([1a34396](https://github.com/appium/appium/commit/1a34396339f71d40353d323feaf78afcf2269fc9))
* **support:** update dependency teen_process to v2.0.42 ([e2a670e](https://github.com/appium/appium/commit/e2a670e1c4a0f061b0bfb08a6b534d9deb7bdd9c))
* **support:** update dependency teen_process to v2.0.45 ([ea731bf](https://github.com/appium/appium/commit/ea731bf117d680496fce453ac42cfee7f05ada60))
* **support:** update dependency teen_process to v2.0.48 ([eebc651](https://github.com/appium/appium/commit/eebc651f31c282baa7e77a6384d3ee8efc0072d6))
* **support:** update dependency teen_process to v2.0.50 ([ca3e5d9](https://github.com/appium/appium/commit/ca3e5d90e4c51fc1dda32154e1d77e65cb44fb54))
* **support:** update dependency teen_process to v2.0.9 ([6c7f3ef](https://github.com/appium/appium/commit/6c7f3ef670d441bdc4b693948a19dcbdc54e4764))



## [0.3.21](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.20...@appium/plugin-test-support@0.3.21) (2023-08-22)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.20](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.19...@appium/plugin-test-support@0.3.20) (2023-08-17)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.19](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.18...@appium/plugin-test-support@0.3.19) (2023-07-24)


### Bug Fixes

* **support:** update dependency teen_process to v2.0.4 ([151c19c](https://github.com/appium/appium/commit/151c19c1c3b4c9b94aba10033c2d863f567d849b))



## [0.3.18](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.17...@appium/plugin-test-support@0.3.18) (2023-07-03)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.17](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.16...@appium/plugin-test-support@0.3.17) (2023-06-29)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.16](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.15...@appium/plugin-test-support@0.3.16) (2023-06-15)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.15](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.14...@appium/plugin-test-support@0.3.15) (2023-06-14)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.14](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.13...@appium/plugin-test-support@0.3.14) (2023-05-17)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.13](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.12...@appium/plugin-test-support@0.3.13) (2023-04-14)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.12](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.11...@appium/plugin-test-support@0.3.12) (2023-04-10)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.11](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.10...@appium/plugin-test-support@0.3.11) (2023-04-03)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.10](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.9...@appium/plugin-test-support@0.3.10) (2023-03-28)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.9](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.8...@appium/plugin-test-support@0.3.9) (2023-03-08)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.8](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.7...@appium/plugin-test-support@0.3.8) (2023-02-24)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.7](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.6...@appium/plugin-test-support@0.3.7) (2023-02-09)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.6](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.5...@appium/plugin-test-support@0.3.6) (2023-01-23)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.5](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.4...@appium/plugin-test-support@0.3.5) (2023-01-13)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.4](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.3...@appium/plugin-test-support@0.3.4) (2023-01-13)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.3](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.2...@appium/plugin-test-support@0.3.3) (2023-01-13)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.2](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.1...@appium/plugin-test-support@0.3.2) (2023-01-13)

**Note:** Version bump only for package @appium/plugin-test-support





## [0.3.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.3.0...@appium/plugin-test-support@0.3.1) (2022-12-21)

**Note:** Version bump only for package @appium/plugin-test-support

# [0.3.0](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.2.1...@appium/plugin-test-support@0.3.0) (2022-12-14)

- chore!: set engines to minimum Node.js v14.17.0 ([a1dbe6c](https://github.com/appium/appium/commit/a1dbe6c43efe76604943a607d402f4c8b864d652))

### BREAKING CHANGES

- Appium now supports version range `^14.17.0 || ^16.13.0 || >=18.0.0`

## [0.2.1](https://github.com/appium/appium/compare/@appium/plugin-test-support@0.2.0...@appium/plugin-test-support@0.2.1) (2022-10-13)

**Note:** Version bump only for package @appium/plugin-test-support

# 0.2.0 (2022-09-07)

### Features

- **plugin-test-support:** create @appium/plugin-test-support ([108b8c0](https://github.com/appium/appium/commit/108b8c0209dc3f5755de82f1b6e622c76ece5ac3))
