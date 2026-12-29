# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [5.0.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@5.0.0...@appium/universal-xml-plugin@5.0.1) (2026-12-29)

### Bug Fixes

* **universal-xml-plugin:** locate nodes by position when the source skips hidden siblings ([#23365](https://github.com/appium/appium/issues/23365)) ([d0d2f43](https://github.com/appium/appium/commit/d0d2f43371af6f6d404ed9cbd7c916867a7656b7))
* **universal-xml-plugin:** skip non-element nodes in transformQuery ([#23391](https://github.com/appium/appium/issues/23391)) ([b423311](https://github.com/appium/appium/commit/b4233111071d255b5747e436ad3d854aa2e3ac35))


## [5.0.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.2...@appium/universal-xml-plugin@5.0.0) (2026-12-09)

### ⚠ BREAKING CHANGES

* **universal-xml-plugin:** the universal page source now keeps siblings in the native device order instead of grouping them by tag name. XPath locators that use positions (&#x60;//Button[2]&#x60;, &#x60;last()&#x60;), sibling axes, or rely on which element &#x60;findElement&#x60; returns first when several match can now select different elements. Re-check such locators against the new page source.

### Bug Fixes

* **universal-xml-plugin:** keep sibling order when translating page source ([#23238](https://github.com/appium/appium/issues/23238)) ([953c315](https://github.com/appium/appium/commit/953c315c5de14c65c4e613d14a3afe7e64fd46e9))


## [4.0.2](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.1...@appium/universal-xml-plugin@4.0.2) (2026-11-27)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [4.0.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0...@appium/universal-xml-plugin@4.0.1) (2026-11-23)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [4.0.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@3.0.3...@appium/universal-xml-plugin@4.0.0) (2026-11-15)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.
* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([8ad9193](https://github.com/appium/appium/commit/8ad9193115129e8bcae9fff7845dd753431ff687))
* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([421cc21](https://github.com/appium/appium/commit/421cc21a05098a2cd6fc45bd89f09f0e617ead9c))
* **universal-xml-plugin:** add execute methods to toggle translation ([#22862](https://github.com/appium/appium/issues/22862)) ([35d9128](https://github.com/appium/appium/commit/35d912825dbeb40c3207e2177129291660877ce2)), closes [#21630](https://github.com/appium/appium/issues/21630)

### Bug Fixes

* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([5b06c47](https://github.com/appium/appium/commit/5b06c47bc635c645f2cfe45c01d50caffc944b7a))
* **deps:** bump fast-xml-parser and nx undici for security advisories ([e39c23d](https://github.com/appium/appium/commit/e39c23db57e81996ee19e80e50678913ab02178b))
* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([65a26f4](https://github.com/appium/appium/commit/65a26f4b812338c53686b0b3c74797c76ed0fd4a))
* **universal-xml-plugin:** keep the enabled attribute in transformed source ([#22911](https://github.com/appium/appium/issues/22911)) ([adc2dbd](https://github.com/appium/appium/commit/adc2dbdc29465d2e1f9aec8affe8afc26a689db0))
* **universal-xml-plugin:** report a malformed XPath as invalid selector ([#23108](https://github.com/appium/appium/issues/23108)) ([1afcac1](https://github.com/appium/appium/commit/1afcac1eed2e24af596282f7de83ed068ce3d0b2))
* **universal-xml-plugin:** skip XML transformation when context is not NATIVE_APP ([#23095](https://github.com/appium/appium/issues/23095)) ([a2ce7a2](https://github.com/appium/appium/commit/a2ce7a2dee6a847fe084d4cce20a456539ddfb50))


## [4.0.0-beta.8](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.7...@appium/universal-xml-plugin@4.0.0-beta.8) (2026-11-13)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.

### Features

* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([ddc1d55](https://github.com/appium/appium/commit/ddc1d555dbf04d1cdd4dfd79139e48b1b077817b))


## [4.0.0-beta.7](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.6...@appium/universal-xml-plugin@4.0.0-beta.7) (2026-10-31)

### Bug Fixes

* **universal-xml-plugin:** report a malformed XPath as invalid selector ([#23108](https://github.com/appium/appium/issues/23108)) ([bb93a07](https://github.com/appium/appium/commit/bb93a07c1ce384f2073978898aa4640cd7708b90))
* **universal-xml-plugin:** skip XML transformation when context is not NATIVE_APP ([#23095](https://github.com/appium/appium/issues/23095)) ([84ad401](https://github.com/appium/appium/commit/84ad4014ba83481fa8a9d5eb78fef6ef58eed0d3))


## [4.0.0-beta.6](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.5...@appium/universal-xml-plugin@4.0.0-beta.6) (2026-10-26)
## [3.0.3](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@3.0.2...@appium/universal-xml-plugin@3.0.3) (2026-11-14)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [3.0.2](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@3.0.1...@appium/universal-xml-plugin@3.0.2) (2026-10-27)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [4.0.0-beta.5](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.4...@appium/universal-xml-plugin@4.0.0-beta.5) (2026-10-18)
## [3.0.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@3.0.0...@appium/universal-xml-plugin@3.0.1) (2026-09-24)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [4.0.0-beta.4](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.3...@appium/universal-xml-plugin@4.0.0-beta.4) (2026-10-09)

### Bug Fixes

* **universal-xml-plugin:** keep the enabled attribute in transformed source ([#22911](https://github.com/appium/appium/issues/22911)) ([3063ec9](https://github.com/appium/appium/commit/3063ec99175454125cf4f277272b97de866fcbe2))


## [4.0.0-beta.3](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.2...@appium/universal-xml-plugin@4.0.0-beta.3) (2026-10-05)

### Features

* **universal-xml-plugin:** add execute methods to toggle translation ([#22862](https://github.com/appium/appium/issues/22862)) ([b95aaac](https://github.com/appium/appium/commit/b95aaac60bed065ce0a0d1e4f7baf9c5e60572b1)), closes [#21630](https://github.com/appium/appium/issues/21630)


## [4.0.0-beta.2](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.1...@appium/universal-xml-plugin@4.0.0-beta.2) (2026-09-27)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [4.0.0-beta.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@4.0.0-beta.0...@appium/universal-xml-plugin@4.0.0-beta.1) (2026-09-19)

### Bug Fixes

* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([b09efc3](https://github.com/appium/appium/commit/b09efc31c6967bbcf2c4314db9d2a0b6454fa8fb))


## [4.0.0-beta.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@3.0.0...@appium/universal-xml-plugin@4.0.0-beta.0) (2026-09-19)

### ⚠ BREAKING CHANGES

* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([9f4a11e](https://github.com/appium/appium/commit/9f4a11e7190290986d01743557e90e6e44f87638))

### Bug Fixes

* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([bcf1c57](https://github.com/appium/appium/commit/bcf1c579997b8dbb8292b1a77583aeef40b11ba4))


## [3.0.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.7...@appium/universal-xml-plugin@3.0.0) (2026-08-24)

### ⚠ BREAKING CHANGES

* **universal-xml-plugin:** @appium/universal-xml-plugin is now an ESM-only package. It can no longer be loaded via CommonJS require(); consumers must use import or dynamic import(). Appium&#x27;s own extension loader already loads plugins via dynamic import(), so appium plugin install/use universal-xml is unaffected. Deep imports into the package&#x27;s internals are no longer possible — only the public entry point is exposed via exports.

### Features

* **universal-xml-plugin:** Migrate package to ESM ([#22557](https://github.com/appium/appium/issues/22557)) ([5c87032](https://github.com/appium/appium/commit/5c870329a376a63ee49c8f884efd048f32b33d81))

### Bug Fixes

* **universal-xml-plugin:** iOS findElements drops matches after the first one ([#22644](https://github.com/appium/appium/issues/22644)) ([1f94571](https://github.com/appium/appium/commit/1f945716a02efdbce8872d7c8d073f07f8642454))


## [2.1.7](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.6...@appium/universal-xml-plugin@2.1.7) (2026-07-25)


### Bug Fixes

* Typescript references ([#22458](https://github.com/appium/appium/issues/22458)) ([fd70da7](https://github.com/appium/appium/commit/fd70da7ab407bf1f6fec8a3576b9a33f0aef9b69))



## [2.1.6](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.5...@appium/universal-xml-plugin@2.1.6) (2026-06-18)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.1.5](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.4...@appium/universal-xml-plugin@2.1.5) (2026-06-18)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.1.4](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.3...@appium/universal-xml-plugin@2.1.4) (2026-05-31)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.1.3](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.2...@appium/universal-xml-plugin@2.1.3) (2026-05-06)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.1.2](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.1...@appium/universal-xml-plugin@2.1.2) (2026-04-23)


### Bug Fixes

* All the rest of linter warnings ([#22183](https://github.com/appium/appium/issues/22183)) ([efe167f](https://github.com/appium/appium/commit/efe167f59a0a19515b78a53346e5d0b3fc4c744c))



## [2.1.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.1.0...@appium/universal-xml-plugin@2.1.1) (2026-04-09)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.1.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.4...@appium/universal-xml-plugin@2.1.0) (2026-03-08)


### Features

* **universal-xml-plugin:** Migrate to typescript ([#21894](https://github.com/appium/appium/issues/21894)) ([75ae614](https://github.com/appium/appium/commit/75ae6145c2462c2ae3a087ce076008f1ea17d452))



## [2.0.4](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.3...@appium/universal-xml-plugin@2.0.4) (2026-01-26)


### Bug Fixes

* apply npm run lint:fix ([#21867](https://github.com/appium/appium/issues/21867)) ([5e28714](https://github.com/appium/appium/commit/5e28714442cf59ee35b085e01e82c3f5483891fd))



## [2.0.3](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.2...@appium/universal-xml-plugin@2.0.3) (2025-12-04)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.0.2](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.1...@appium/universal-xml-plugin@2.0.2) (2025-11-12)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.0.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.0...@appium/universal-xml-plugin@2.0.1) (2025-10-08)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.0.0](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@2.0.0-rc.1...@appium/universal-xml-plugin@2.0.0) (2025-08-18)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [2.0.0-rc.1](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.30...@appium/universal-xml-plugin@2.0.0-rc.1) (2025-08-14)


### ⚠ BREAKING CHANGES

* set minimum Node.js version to v20.19.0 (#21394)

### Miscellaneous Chores

* set minimum Node.js version to v20.19.0 ([#21394](https://github.com/appium/appium/issues/21394)) ([37e22c4](https://github.com/appium/appium/commit/37e22c4f9c9920cea3f340841ab1b7c60e3147e9))



## [1.0.34](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.33...@appium/universal-xml-plugin@1.0.34) (2025-06-01)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.33](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.32...@appium/universal-xml-plugin@1.0.33) (2025-04-25)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.32](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.31...@appium/universal-xml-plugin@1.0.32) (2025-03-17)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.31](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.30...@appium/universal-xml-plugin@1.0.31) (2025-03-11)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.30](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.29...@appium/universal-xml-plugin@1.0.30) (2025-02-20)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.29](https://github.com/appium/appium/compare/@appium/universal-xml-plugin@1.0.28...@appium/universal-xml-plugin@1.0.29) (2025-02-20)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.28](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.27...@appium/universal-xml-plugin@1.0.28) (2025-02-19)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.7 ([#20918](https://github.com/appium/appium-plugins/issues/20918)) ([7e1f1e5](https://github.com/appium/appium-plugins/commit/7e1f1e5aad19d709a48cd4d06196fa4db792400f))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.5.2 ([#21002](https://github.com/appium/appium-plugins/issues/21002)) ([c7900f4](https://github.com/appium/appium-plugins/commit/c7900f4a164aea9b3e654119522925973fcb727e))
* **universal-xml-plugin:** update dependency fast-xml-parser to v5 ([#21006](https://github.com/appium/appium-plugins/issues/21006)) ([c8ac9c4](https://github.com/appium/appium-plugins/commit/c8ac9c40bb09d0ecc3990c9948a4683c2d413ebd))



## [1.0.27](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.26...@appium/universal-xml-plugin@1.0.27) (2025-01-02)


### Bug Fixes

* Reduce linter warnings ([#20860](https://github.com/appium/appium-plugins/issues/20860)) ([65658cc](https://github.com/appium/appium-plugins/commit/65658ccbdde9144c45cb5aad6a9089a5d6f3a0a3))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.5.1 ([#20841](https://github.com/appium/appium-plugins/issues/20841)) ([aaef1d6](https://github.com/appium/appium-plugins/commit/aaef1d696290b035802b436d4f0fe91d79e6dc8a))



## [1.0.26](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.25...@appium/universal-xml-plugin@1.0.26) (2024-12-05)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.6 ([#20819](https://github.com/appium/appium-plugins/issues/20819)) ([228b091](https://github.com/appium/appium-plugins/commit/228b091edc6f16dfc081642bfc313b66d07bd370))



## [1.0.25](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.24...@appium/universal-xml-plugin@1.0.25) (2024-11-29)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.5 ([#20699](https://github.com/appium/appium-plugins/issues/20699)) ([7860c05](https://github.com/appium/appium-plugins/commit/7860c05285392732308e5bb6a6426b4b0fc45bc7))



## [1.0.24](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.23...@appium/universal-xml-plugin@1.0.24) (2024-10-15)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.4 ([#20663](https://github.com/appium/appium-plugins/issues/20663)) ([b56b180](https://github.com/appium/appium-plugins/commit/b56b180f3465d14e36b2bb8e7fa831954e0fc4c6))



## [1.0.23](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.22...@appium/universal-xml-plugin@1.0.23) (2024-09-26)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.3 ([#20599](https://github.com/appium/appium-plugins/issues/20599)) ([f344504](https://github.com/appium/appium-plugins/commit/f344504f15a08eb1f92f2d742f32d3f48f494e02))



## [1.0.22](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.21...@appium/universal-xml-plugin@1.0.22) (2024-09-16)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.0 ([#20513](https://github.com/appium/appium-plugins/issues/20513)) ([da3f9ff](https://github.com/appium/appium-plugins/commit/da3f9ff8812be0c25841734293bd852d3a181c36))
* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.9.2 ([#20537](https://github.com/appium/appium-plugins/issues/20537)) ([3d674d0](https://github.com/appium/appium-plugins/commit/3d674d0085d22959fcf62a195af42ab2f9ba6d3a))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.5.0 ([75710ab](https://github.com/appium/appium-plugins/commit/75710ab8230a80bf693944b66c84440a86d26b5e))



## [1.0.21](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.20...@appium/universal-xml-plugin@1.0.21) (2024-08-07)


### Bug Fixes

* **universal-xml-plugin:** update dependency fast-xml-parser to v4.4.1 ([61276f2](https://github.com/appium/appium-plugins/commit/61276f2e7c2643aa9628446afa62ff8e3d6b5f7a))



## [1.0.20](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.19...@appium/universal-xml-plugin@1.0.20) (2024-06-06)


### Bug Fixes

* **universal-xml-plugin:** add checks to disable the plguin in webview ([#20179](https://github.com/appium/appium-plugins/issues/20179)) ([7492c33](https://github.com/appium/appium-plugins/commit/7492c3357e72b76d301924fdf35a42d228c09175))



## [1.0.19](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.18...@appium/universal-xml-plugin@1.0.19) (2024-05-27)


### Bug Fixes

* **universal-xml-plugin:** update dependency fast-xml-parser to v4.4.0 ([#20126](https://github.com/appium/appium-plugins/issues/20126)) ([c805155](https://github.com/appium/appium-plugins/commit/c8051558636fd808b560a3e19a3a3448b6ce9104))



## [1.0.18](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.17...@appium/universal-xml-plugin@1.0.18) (2024-04-08)


### Bug Fixes

* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.5 ([f59e84e](https://github.com/appium/appium-plugins/commit/f59e84e24c3f4a47df891ea369d010a05fab59dd))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.6 ([111b05c](https://github.com/appium/appium-plugins/commit/111b05c922de668be2f3332298e49f13c0a41b9c))



## [1.0.17](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.16...@appium/universal-xml-plugin@1.0.17) (2024-02-06)


### Bug Fixes

* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.3 ([40873fb](https://github.com/appium/appium-plugins/commit/40873fb65525073c93f3f8e593f882cdee2368db))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.4 ([569db83](https://github.com/appium/appium-plugins/commit/569db839f1c207d604948aefd0a7800b2d568573))



## [1.0.16](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.15...@appium/universal-xml-plugin@1.0.16) (2023-12-18)


### Bug Fixes

* **docutils:** remove `@appium/typedoc-plugin-appium` and all other uses of `typedoc` ([#19465](https://github.com/appium/appium-plugins/issues/19465)) ([7528fcf](https://github.com/appium/appium-plugins/commit/7528fcf890f79f4017f5e718bb1952bf907ee479))
* **universal-xml-plugin:** update dependency xpath to v0.0.34 ([#19540](https://github.com/appium/appium-plugins/issues/19540)) ([cdd8a65](https://github.com/appium/appium-plugins/commit/cdd8a65887d1718af0d520bc7ad25add6e6466fb))



## [1.0.15](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.14...@appium/universal-xml-plugin@1.0.15) (2023-11-14)


### Bug Fixes

* **support:** update definitelytyped ([5ae8df3](https://github.com/appium/appium-plugins/commit/5ae8df3c36c7f03fbf3420087b532086f6742348))



## [1.0.14](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.13...@appium/universal-xml-plugin@1.0.14) (2023-10-19)


### Bug Fixes

* **support:** update definitelytyped ([a306ce7](https://github.com/appium/appium-plugins/commit/a306ce741a806d21bc44f3b979803b8af5da99aa))



## [1.0.13](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.12...@appium/universal-xml-plugin@1.0.13) (2023-10-18)


### Bug Fixes

* **support:** update definitelytyped ([81b077f](https://github.com/appium/appium-plugins/commit/81b077fdc9300d2dbcd6b6a6a49dc5a84982c84c))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.0 ([8c9cce0](https://github.com/appium/appium-plugins/commit/8c9cce09c8aa483e8fca1e7fa6e07d7800195940))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.1 ([a662b7d](https://github.com/appium/appium-plugins/commit/a662b7d90e3b3a577b6f6b668983368fde35dace))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4.3.2 ([c013d78](https://github.com/appium/appium-plugins/commit/c013d78572a0cc5fa4013397abedc07285bed605))



## [1.0.12](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.11...@appium/universal-xml-plugin@1.0.12) (2023-08-22)


### Bug Fixes

* **universal-xml-plugin:** actually export plugin using correct CJS syntax ([#19032](https://github.com/appium/appium-plugins/issues/19032)) ([b2560b5](https://github.com/appium/appium-plugins/commit/b2560b5c1dbd3ba5104439c25454bec2275dcccf))



## [1.0.11](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.10...@appium/universal-xml-plugin@1.0.11) (2023-08-21)


### Bug Fixes

* **universal-xml-plugin:** update dependency xpath to v0.0.33 ([#18952](https://github.com/appium/appium-plugins/issues/18952)) ([f2cff24](https://github.com/appium/appium-plugins/commit/f2cff24685e96578f17549454de7b7931c13df83))



## [1.0.10](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.9...@appium/universal-xml-plugin@1.0.10) (2023-08-17)


### Bug Fixes

* **universal-xml-plugin:** actually export plugin ([#18985](https://github.com/appium/appium-plugins/issues/18985)) ([c933732](https://github.com/appium/appium-plugins/commit/c933732089a69658b864d9cf6b12c61b46619dd9))
* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.8.10 ([#18949](https://github.com/appium/appium-plugins/issues/18949)) ([12147d5](https://github.com/appium/appium-plugins/commit/12147d518fc3ac86b01c3401b9e462b5dca99ca4))
* **universal-xml-plugin:** update dependency fast-xml-parser to v4 ([#16781](https://github.com/appium/appium-plugins/issues/16781)) ([fc01fb9](https://github.com/appium/appium-plugins/commit/fc01fb958a4e22c8c56ba6daf5a0e8a48538c4aa))



## [1.0.9](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.8...@appium/universal-xml-plugin@1.0.9) (2023-06-14)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.8.8 ([3bf4060](https://github.com/appium/appium-plugins/commit/3bf406015eb9854abbf6cf024e3bd724468c924d))



## [1.0.8](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.7...@appium/universal-xml-plugin@1.0.8) (2023-04-03)


### Bug Fixes

* **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.8.7 ([b9d339e](https://github.com/appium/appium-plugins/commit/b9d339eaf3527a0642f4fd904f447c80e2c2165b))





## [1.0.7](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.6...@appium/universal-xml-plugin@1.0.7) (2023-03-28)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.6](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.5...@appium/universal-xml-plugin@1.0.6) (2023-02-24)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.5](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.4...@appium/universal-xml-plugin@1.0.5) (2023-02-09)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.4](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.3...@appium/universal-xml-plugin@1.0.4) (2023-01-13)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.3](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.2...@appium/universal-xml-plugin@1.0.3) (2023-01-13)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.2](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.1...@appium/universal-xml-plugin@1.0.2) (2023-01-13)

**Note:** Version bump only for package @appium/universal-xml-plugin





## [1.0.1](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.16...@appium/universal-xml-plugin@1.0.1) (2023-01-13)


### Bug Fixes

* **images-plugin,universal-xml-plugin,typedoc-plugin-appium:** add missing lodash dependency ([696c94f](https://github.com/appium/appium-plugins/commit/696c94f1abf1da15fb9e3a4d60b95cd2d69d9e7c))





# [1.0.0-beta.16](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.15...@appium/universal-xml-plugin@1.0.0-beta.16) (2022-12-14)

### Bug Fixes

- **universal-xml-plugin:** update dependency @xmldom/xmldom to v0.8.6 ([a33e6b0](https://github.com/appium/appium-plugins/commit/a33e6b0438dc3044c0beee246a1d8a3abacea779))
- **universal-xml-plugin:** use @xmldom/xmldom instead of xmldom ([3f047cc](https://github.com/appium/appium-plugins/commit/3f047cc56f5510fe364705bcbb843995dd0b87a7))

- chore!: set engines to minimum Node.js v14.17.0 ([a1dbe6c](https://github.com/appium/appium-plugins/commit/a1dbe6c43efe76604943a607d402f4c8b864d652))

### Features

- experimental support for typedoc generation ([4746080](https://github.com/appium/appium-plugins/commit/4746080e54ed8bb494cbc7c6ce83db503bf6bb52))

### BREAKING CHANGES

- Appium now supports version range `^14.17.0 || ^16.13.0 || >=18.0.0`

# [1.0.0-beta.15](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.14...@appium/universal-xml-plugin@1.0.0-beta.15) (2022-10-13)

**Note:** Version bump only for package @appium/universal-xml-plugin

# [1.0.0-beta.14](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.13...@appium/universal-xml-plugin@1.0.0-beta.14) (2022-09-07)

**Note:** Version bump only for package @appium/universal-xml-plugin

# [1.0.0-beta.13](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.12...@appium/universal-xml-plugin@1.0.0-beta.13) (2022-08-03)

### Bug Fixes

- **appium,base-driver,base-plugin,doctor,docutils,eslint-config-appium,execute-driver-plugin,fake-driver,fake-plugin,gulp-plugins,images-plugin,opencv,relaxed-caps-plugin,schema,support,test-support,types,universal-xml-plugin:** update engines ([d8d2382](https://github.com/appium/appium-plugins/commit/d8d2382327ba7b7db8a4d1cad987c0e60184c92d))

# [1.0.0-beta.12](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.11...@appium/universal-xml-plugin@1.0.0-beta.12) (2022-07-28)

### Bug Fixes

- moved type packages to deps of specific packages ([f9129df](https://github.com/appium/appium-plugins/commit/f9129dfee32fcc3f89ffcfa69fb83b7c2419c24f))

# [1.0.0-beta.11](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.10...@appium/universal-xml-plugin@1.0.0-beta.11) (2022-06-01)

### Bug Fixes

- **execute-driver-plugin,fake-plugin,images-plugin,relaxed-caps-plugin,universal-xml-plugin:** ensure babel runtime is present ([df64612](https://github.com/appium/appium-plugins/commit/df64612d98c35fd64219816269f83f628e538fe2))

# [1.0.0-beta.10](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.9...@appium/universal-xml-plugin@1.0.0-beta.10) (2022-05-31)

**Note:** Version bump only for package @appium/universal-xml-plugin

# [1.0.0-beta.9](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.8...@appium/universal-xml-plugin@1.0.0-beta.9) (2022-05-31)

### Bug Fixes

- **appium:** fix extension autoinstall postinstall script ([3e2c05d](https://github.com/appium/appium-plugins/commit/3e2c05d8a290072484afde34fe5fd968618f6359)), closes [#16924](https://github.com/appium/appium-plugins/issues/16924)

### Features

- **universal-xml-plugin:** use peer deps ([9196238](https://github.com/appium/appium-plugins/commit/91962384c9f39d1605215dadf04917b6ffd5477f))

### BREAKING CHANGES

- **universal-xml-plugin:** `@appium/universal-xml-plugin` now expects to be installed alongside `appium`.

# Conflicts:

# packages/universal-xml-plugin/lib/logger.js

# packages/universal-xml-plugin/lib/plugin.js

# packages/universal-xml-plugin/test/unit/plugin.spec.js

# Conflicts:

# packages/universal-xml-plugin/test/unit/plugin.spec.js

# [1.0.0-beta.8](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.7...@appium/universal-xml-plugin@1.0.0-beta.8) (2022-05-02)

**Note:** Version bump only for package @appium/universal-xml-plugin

# [1.0.0-beta.7](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.6...@appium/universal-xml-plugin@1.0.0-beta.7) (2022-04-20)

**Note:** Version bump only for package @appium/universal-xml-plugin

# [1.0.0-beta.6](https://github.com/appium/appium-plugins/compare/@appium/universal-xml-plugin@1.0.0-beta.5...@appium/universal-xml-plugin@1.0.0-beta.6) (2022-04-20)

**Note:** Version bump only for package @appium/universal-xml-plugin

# 1.0.0-beta.5 (2022-04-20)

### Bug Fixes

- **universal-xml-plugin:** fix ref to appium-support ([a53258c](https://github.com/appium/appium-plugins/commit/a53258c3129c9f4b99af3f4dee8e67d168b415fe))
