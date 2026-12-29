# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [6.2.0](https://github.com/appium/appium/compare/@appium/images-plugin@6.1.0...@appium/images-plugin@6.2.0) (2026-12-29)

### Features

* **images-plugin:** add the elementsCacheOverflowPolicy setting ([#23380](https://github.com/appium/appium/issues/23380)) ([f7c4091](https://github.com/appium/appium/commit/f7c40911127f03647bc1041d2b105461751672cf))

### Bug Fixes

* **images-plugin:** do not scale the template again before a click ([#23423](https://github.com/appium/appium/issues/23423)) ([cc86733](https://github.com/appium/appium/commit/cc86733d5ca69d550e5692c47bbae5b0350ac0d7))
* **images-plugin:** return only the image elements that fit into the cache ([#23374](https://github.com/appium/appium/issues/23374)) ([857714c](https://github.com/appium/appium/commit/857714ca0515353aed167b00f4a67ac1841237aa))


## [6.1.0](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.2...@appium/images-plugin@6.1.0) (2026-12-09)

### Features

* **images-plugin:** support finding by image inside native elements ([#23263](https://github.com/appium/appium/issues/23263)) ([46e0e29](https://github.com/appium/appium/commit/46e0e29f21d52294d41ef24a81dd7371db916fcb))


## [6.0.2](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.1...@appium/images-plugin@6.0.2) (2026-11-27)

**Note:** Version bump only for package @appium/images-plugin





## [6.0.1](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0...@appium/images-plugin@6.0.1) (2026-11-23)

### Bug Fixes

* **images-plugin:** match asyncbox condition-unmet errors by code ([#23195](https://github.com/appium/appium/issues/23195)) ([2890b29](https://github.com/appium/appium/commit/2890b294299eb737a1451f14d1968f8ef8b543ca))


## [6.0.0](https://github.com/appium/appium/compare/@appium/images-plugin@5.0.2...@appium/images-plugin@6.0.0) (2026-11-15)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.
* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([8ad9193](https://github.com/appium/appium/commit/8ad9193115129e8bcae9fff7845dd753431ff687))
* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([421cc21](https://github.com/appium/appium/commit/421cc21a05098a2cd6fc45bd89f09f0e617ead9c))

### Bug Fixes

* Address several TODOs ([#22762](https://github.com/appium/appium/issues/22762)) ([0b440da](https://github.com/appium/appium/commit/0b440da7450418e3354c9e8f9bc63600e4f9c091))
* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([5b06c47](https://github.com/appium/appium/commit/5b06c47bc635c645f2cfe45c01d50caffc944b7a))
* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([65a26f4](https://github.com/appium/appium/commit/65a26f4b812338c53686b0b3c74797c76ed0fd4a))
* **images-plugin:** find an image element inside its container when a better match is outside ([#23135](https://github.com/appium/appium/issues/23135)) ([0834281](https://github.com/appium/appium/commit/08342813351c5f8a9b9983698f62547957f46d3d))
* **images-plugin:** rethrow feature comparison errors besides a missing match ([#23107](https://github.com/appium/appium/issues/23107)) ([f04f087](https://github.com/appium/appium/commit/f04f08725d834a28485fd28f0bc193f60bfd91cb))
* **images-plugin:** return every image match from findElements ([#22926](https://github.com/appium/appium/issues/22926)) ([9035a0b](https://github.com/appium/appium/commit/9035a0b769a08c250cd4595d99e7865044f8c6b4))


## [6.0.0-beta.8](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.7...@appium/images-plugin@6.0.0-beta.8) (2026-11-13)

### ⚠ BREAKING CHANGES

* @appium/tsconfig now sets noImplicitOverride: true. Extensions extending this config must mark overriding members with override, otherwise tsc fails with TS4114.

### Features

* enable noImplicitOverride in the shared tsconfig ([#23143](https://github.com/appium/appium/issues/23143)) ([ddc1d55](https://github.com/appium/appium/commit/ddc1d555dbf04d1cdd4dfd79139e48b1b077817b))

### Bug Fixes

* **images-plugin:** find an image element inside its container when a better match is outside ([#23135](https://github.com/appium/appium/issues/23135)) ([082b4ce](https://github.com/appium/appium/commit/082b4ce92efb746e19497486633866fed47ee303))


## [6.0.0-beta.7](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.6...@appium/images-plugin@6.0.0-beta.7) (2026-10-31)

### Bug Fixes

* **images-plugin:** rethrow feature comparison errors besides a missing match ([#23107](https://github.com/appium/appium/issues/23107)) ([9bf6c13](https://github.com/appium/appium/commit/9bf6c13163d02240175c97a58bcfa31711c6b5ef))


## [6.0.0-beta.6](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.5...@appium/images-plugin@6.0.0-beta.6) (2026-10-26)
## [5.0.2](https://github.com/appium/appium/compare/@appium/images-plugin@5.0.1...@appium/images-plugin@5.0.2) (2026-10-27)

**Note:** Version bump only for package @appium/images-plugin





## [6.0.0-beta.5](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.4...@appium/images-plugin@6.0.0-beta.5) (2026-10-18)

### Bug Fixes

* **images-plugin:** return every image match from findElements ([#22926](https://github.com/appium/appium/issues/22926)) ([b0b2ce9](https://github.com/appium/appium/commit/b0b2ce903caa48def6ed28984aaec59afe26519a))


## [6.0.0-beta.4](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.3...@appium/images-plugin@6.0.0-beta.4) (2026-10-09)
## [5.0.1](https://github.com/appium/appium/compare/@appium/images-plugin@5.0.0...@appium/images-plugin@5.0.1) (2026-09-24)

**Note:** Version bump only for package @appium/images-plugin





## [6.0.0-beta.3](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.2...@appium/images-plugin@6.0.0-beta.3) (2026-10-05)

**Note:** Version bump only for package @appium/images-plugin





## [6.0.0-beta.2](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.1...@appium/images-plugin@6.0.0-beta.2) (2026-09-27)

**Note:** Version bump only for package @appium/images-plugin





## [6.0.0-beta.1](https://github.com/appium/appium/compare/@appium/images-plugin@6.0.0-beta.0...@appium/images-plugin@6.0.0-beta.1) (2026-09-19)

### Bug Fixes

* **deps:** catch up peerDependencies to published beta.0; drop bootstrap_packages ([#22793](https://github.com/appium/appium/issues/22793)) ([b09efc3](https://github.com/appium/appium/commit/b09efc31c6967bbcf2c4314db9d2a0b6454fa8fb))


## [6.0.0-beta.0](https://github.com/appium/appium/compare/@appium/images-plugin@5.0.0...@appium/images-plugin@6.0.0-beta.0) (2026-09-19)

### ⚠ BREAKING CHANGES

* the minimum supported Node.js engine is set to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0

### Features

* backport diff from master ([#22749](https://github.com/appium/appium/issues/22749)) ([6323df1](https://github.com/appium/appium/commit/6323df1d7354f85cc631508f5cb6a3e35270d4bd))
* bump minimum supported Node.js engine to ^22.22.2 || ^24.15.0 || &gt;&#x3D;26.0.0 ([#22685](https://github.com/appium/appium/issues/22685)) ([9f4a11e](https://github.com/appium/appium/commit/9f4a11e7190290986d01743557e90e6e44f87638))

### Bug Fixes

* Address several TODOs ([#22762](https://github.com/appium/appium/issues/22762)) ([d6ef7e3](https://github.com/appium/appium/commit/d6ef7e3f1240f161df622c850aea06637f9d1078))
* declare dependencies that were only resolving via hoisting ([#22758](https://github.com/appium/appium/issues/22758)) ([bcf1c57](https://github.com/appium/appium/commit/bcf1c579997b8dbb8292b1a77583aeef40b11ba4))


## [5.0.0](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.8...@appium/images-plugin@5.0.0) (2026-08-24)

### ⚠ BREAKING CHANGES

* **images-plugin:** @appium/images-plugin is now an ESM-only package. It can no longer be loaded via CommonJS require(); consumers must use import or dynamic import(). Deep imports into the package&#x27;s internals are no longer possible — only the public entry point is exposed via exports.

### Features

* **images-plugin:** Migrate to ESM ([#22574](https://github.com/appium/appium/issues/22574)) ([d2a981a](https://github.com/appium/appium/commit/d2a981a45f5d07d3eff0598065aa3e9a4ad90963))

### Bug Fixes

* **images-plugin:** avoid NaN coordinates when an action offset is unset ([#22568](https://github.com/appium/appium/issues/22568)) ([77d1598](https://github.com/appium/appium/commit/77d159838f72b6690ed68a8c4da6c55084fd87e0))
* **images-plugin:** compare yScale with the same float precision as xScale ([#22634](https://github.com/appium/appium/issues/22634)) ([3345970](https://github.com/appium/appium/commit/33459705edc049dc5a175a1950e2a22d08c8ae4f))


## [4.2.8](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.7...@appium/images-plugin@4.2.8) (2026-07-25)


### Bug Fixes

* typescript config ([#22540](https://github.com/appium/appium/issues/22540)) ([ea6a2e1](https://github.com/appium/appium/commit/ea6a2e117f56c1d7ff459378700494407c51608e))
* Typescript references ([#22458](https://github.com/appium/appium/issues/22458)) ([fd70da7](https://github.com/appium/appium/commit/fd70da7ab407bf1f6fec8a3576b9a33f0aef9b69))



## [4.2.7](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.6...@appium/images-plugin@4.2.7) (2026-06-18)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.6](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.5...@appium/images-plugin@4.2.6) (2026-06-18)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.5](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.4...@appium/images-plugin@4.2.5) (2026-05-31)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.4](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.3...@appium/images-plugin@4.2.4) (2026-05-07)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.3](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.2...@appium/images-plugin@4.2.3) (2026-05-06)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.2](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.1...@appium/images-plugin@4.2.2) (2026-05-06)

**Note:** Version bump only for package @appium/images-plugin





## [4.2.1](https://github.com/appium/appium/compare/@appium/images-plugin@4.2.0...@appium/images-plugin@4.2.1) (2026-04-23)


### Bug Fixes

* All the rest of linter warnings ([#22183](https://github.com/appium/appium/issues/22183)) ([efe167f](https://github.com/appium/appium/commit/efe167f59a0a19515b78a53346e5d0b3fc4c744c))



## [4.2.0](https://github.com/appium/appium/compare/@appium/images-plugin@4.1.1...@appium/images-plugin@4.2.0) (2026-04-09)


### Features

* use exact version for dependencies in monorepo packages instead of ^ ([#22090](https://github.com/appium/appium/issues/22090)) ([86c8f23](https://github.com/appium/appium/commit/86c8f23a670d0bbc2d359a8235828606bd36e6aa))



## [4.1.1](https://github.com/appium/appium/compare/@appium/images-plugin@4.1.0...@appium/images-plugin@4.1.1) (2026-03-08)


### Bug Fixes

* Type imports ([#22025](https://github.com/appium/appium/issues/22025)) ([2f27425](https://github.com/appium/appium/commit/2f27425ea300ca1af1c1da6e4be68d48e7a94346))



## [4.1.0](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.4...@appium/images-plugin@4.1.0) (2026-01-26)


### Features

* **images-plugin:** Migrate to typescript ([#21865](https://github.com/appium/appium/issues/21865)) ([1450737](https://github.com/appium/appium/commit/14507371f7cb3c5e468f58ebc3b303109dcff3d7))


### Bug Fixes

* apply npm run lint:fix ([#21867](https://github.com/appium/appium/issues/21867)) ([5e28714](https://github.com/appium/appium/commit/5e28714442cf59ee35b085e01e82c3f5483891fd))



## [4.0.4](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.3...@appium/images-plugin@4.0.4) (2025-12-04)

**Note:** Version bump only for package @appium/images-plugin





## [4.0.3](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.2...@appium/images-plugin@4.0.3) (2025-11-12)

**Note:** Version bump only for package @appium/images-plugin





## [4.0.2](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.1...@appium/images-plugin@4.0.2) (2025-10-08)

**Note:** Version bump only for package @appium/images-plugin





## [4.0.1](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.0...@appium/images-plugin@4.0.1) (2025-09-09)

**Note:** Version bump only for package @appium/images-plugin





## [4.0.0](https://github.com/appium/appium/compare/@appium/images-plugin@4.0.0-rc.1...@appium/images-plugin@4.0.0) (2025-08-18)

**Note:** Version bump only for package @appium/images-plugin





## [4.0.0-rc.1](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.30...@appium/images-plugin@4.0.0-rc.1) (2025-08-14)


### ⚠ BREAKING CHANGES

* set minimum Node.js version to v20.19.0 (#21394)

### Features

* **base-driver:** Make extension name prefix mandatory ([#21110](https://github.com/appium/appium/issues/21110)) ([9402291](https://github.com/appium/appium/commit/9402291f1c634bcb376ff69aef7a7b4d0628cbd4))


### Miscellaneous Chores

* set minimum Node.js version to v20.19.0 ([#21394](https://github.com/appium/appium/issues/21394)) ([37e22c4](https://github.com/appium/appium/commit/37e22c4f9c9920cea3f340841ab1b7c60e3147e9))



## [3.1.3](https://github.com/appium/appium/compare/@appium/images-plugin@3.1.2...@appium/images-plugin@3.1.3) (2025-06-01)

**Note:** Version bump only for package @appium/images-plugin





## [3.1.2](https://github.com/appium/appium/compare/@appium/images-plugin@3.1.1...@appium/images-plugin@3.1.2) (2025-04-25)

**Note:** Version bump only for package @appium/images-plugin





## [3.1.1](https://github.com/appium/appium/compare/@appium/images-plugin@3.1.0...@appium/images-plugin@3.1.1) (2025-03-17)

**Note:** Version bump only for package @appium/images-plugin





## [3.1.0](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.30...@appium/images-plugin@3.1.0) (2025-03-11)


### Features

* **images-plugin:** supports image elements included in actions. ([#21055](https://github.com/appium/appium/issues/21055)) ([0c50504](https://github.com/appium/appium/commit/0c50504266eb5553dafd08bfb6161f643357114f))



## [3.0.30](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.29...@appium/images-plugin@3.0.30) (2025-02-20)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.29](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.28...@appium/images-plugin@3.0.29) (2025-02-20)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.28](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.27...@appium/images-plugin@3.0.28) (2025-02-19)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.27](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.26...@appium/images-plugin@3.0.27) (2025-01-08)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.26](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.25...@appium/images-plugin@3.0.26) (2025-01-06)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.25](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.24...@appium/images-plugin@3.0.25) (2025-01-02)


### Bug Fixes

* Reduce linter warnings ([#20860](https://github.com/appium/appium/issues/20860)) ([65658cc](https://github.com/appium/appium/commit/65658ccbdde9144c45cb5aad6a9089a5d6f3a0a3))



## [3.0.24](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.23...@appium/images-plugin@3.0.24) (2024-12-05)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.23](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.22...@appium/images-plugin@3.0.23) (2024-12-02)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.22](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.21...@appium/images-plugin@3.0.22) (2024-11-29)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.21](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.20...@appium/images-plugin@3.0.21) (2024-10-24)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.20](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.19...@appium/images-plugin@3.0.20) (2024-10-15)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.19](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.18...@appium/images-plugin@3.0.19) (2024-09-16)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.18](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.17...@appium/images-plugin@3.0.18) (2024-08-07)


### Bug Fixes

* **logger:** update dependency lru-cache to v10.4.3 ([#20364](https://github.com/appium/appium/issues/20364)) ([8d79467](https://github.com/appium/appium/commit/8d79467da8a0733ac3e49b9152bd6905989a57ca))



## [3.0.17](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.16...@appium/images-plugin@3.0.17) (2024-07-10)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.16](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.15...@appium/images-plugin@3.0.16) (2024-06-28)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v10.3.0 ([#20306](https://github.com/appium/appium/issues/20306)) ([e43c7a4](https://github.com/appium/appium/commit/e43c7a4dce1f50fbd4d028cbeac5677422210b20))



## [3.0.15](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.14...@appium/images-plugin@3.0.15) (2024-06-27)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.14](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.13...@appium/images-plugin@3.0.14) (2024-06-11)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.13](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.12...@appium/images-plugin@3.0.13) (2024-06-11)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.12](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.11...@appium/images-plugin@3.0.12) (2024-06-11)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.11](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.10...@appium/images-plugin@3.0.11) (2024-06-10)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.10](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.9...@appium/images-plugin@3.0.10) (2024-06-06)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.9](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.8...@appium/images-plugin@3.0.9) (2024-06-06)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.8](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.7...@appium/images-plugin@3.0.8) (2024-06-06)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.7](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.6...@appium/images-plugin@3.0.7) (2024-05-27)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v10.2.1 ([#20039](https://github.com/appium/appium/issues/20039)) ([f645b50](https://github.com/appium/appium/commit/f645b50d9d6008d374bc131be78d8be5d84a7f53))
* **images-plugin:** update dependency lru-cache to v10.2.2 ([#20052](https://github.com/appium/appium/issues/20052)) ([f8d1fb7](https://github.com/appium/appium/commit/f8d1fb7df7b7d093d3664f58830cad5b5dffa244))



## [3.0.6](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.5...@appium/images-plugin@3.0.6) (2024-04-21)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.5](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.4...@appium/images-plugin@3.0.5) (2024-04-16)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.4](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.3...@appium/images-plugin@3.0.4) (2024-04-08)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.3](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.2...@appium/images-plugin@3.0.3) (2024-02-13)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.2](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.1...@appium/images-plugin@3.0.2) (2024-02-06)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v10 ([#19723](https://github.com/appium/appium/issues/19723)) ([202da83](https://github.com/appium/appium/commit/202da83449073ddb3da8fb2cfbcfce482a5ecd40))



## [3.0.1](https://github.com/appium/appium/compare/@appium/images-plugin@3.0.0...@appium/images-plugin@3.0.1) (2024-01-03)

**Note:** Version bump only for package @appium/images-plugin





## [3.0.0](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.8...@appium/images-plugin@3.0.0) (2023-12-18)


### ⚠ BREAKING CHANGES

* **images-plugin,opencv:** Drop support for Node 14 and Node 16

* chore: adjust engine ranges to current LTS

* chore: update package-lock.json

### Bug Fixes

* **docutils:** remove `@appium/typedoc-plugin-appium` and all other uses of `typedoc` ([#19465](https://github.com/appium/appium/issues/19465)) ([7528fcf](https://github.com/appium/appium/commit/7528fcf890f79f4017f5e718bb1952bf907ee479))
* **images-plugin:** update dependency lru-cache to v10 ([#19490](https://github.com/appium/appium/issues/19490)) ([19c30b4](https://github.com/appium/appium/commit/19c30b490b244f52918f72bdeeb957a999fdbcb9))
* **images-plugin:** update dependency lru-cache to v10 ([#19497](https://github.com/appium/appium/issues/19497)) ([4dd95c0](https://github.com/appium/appium/commit/4dd95c096e4e4685c4f464b8251370ea001a562a))


### Miscellaneous Chores

* **images-plugin,opencv:** update dependency sharp to 0.33.0 ([#19498](https://github.com/appium/appium/issues/19498)) ([73d0aa5](https://github.com/appium/appium/commit/73d0aa5d1cd8b3b0e72b879308fd215fb03f428d))



## [2.1.8](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.7...@appium/images-plugin@2.1.8) (2023-12-04)

**Note:** Version bump only for package @appium/images-plugin





## [2.1.7](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.6...@appium/images-plugin@2.1.7) (2023-11-14)


### Bug Fixes

* **images-plugin:** Prevent repeatable template modification ([#19334](https://github.com/appium/appium/issues/19334)) ([63a0b05](https://github.com/appium/appium/commit/63a0b05e1b99d8879ac928ca91111d3c62745133))



## [2.1.6](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.5...@appium/images-plugin@2.1.6) (2023-10-19)

**Note:** Version bump only for package @appium/images-plugin





## [2.1.5](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.4...@appium/images-plugin@2.1.5) (2023-10-18)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v10 ([#19050](https://github.com/appium/appium/issues/19050)) ([72a806b](https://github.com/appium/appium/commit/72a806bec7c3a80747192d24dfd9d8286a751810))



## [2.1.4](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.3...@appium/images-plugin@2.1.4) (2023-08-21)

**Note:** Version bump only for package @appium/images-plugin





## [2.1.3](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.2...@appium/images-plugin@2.1.3) (2023-08-17)

**Note:** Version bump only for package @appium/images-plugin





## [2.1.2](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.1...@appium/images-plugin@2.1.2) (2023-06-14)


### Bug Fixes

* **images-plugin:** Make sure the template is always a buffer ([#18696](https://github.com/appium/appium/issues/18696)) ([0497090](https://github.com/appium/appium/commit/0497090a90e6219a383125543780cd71269a4604))



## [2.1.1](https://github.com/appium/appium/compare/@appium/images-plugin@2.1.0...@appium/images-plugin@2.1.1) (2023-05-19)


### Bug Fixes

* **images-plugin:** Add the missing dependency to support ([#18652](https://github.com/appium/appium/issues/18652)) ([f512e59](https://github.com/appium/appium/commit/f512e596eb54edb5ca8993b3451aa4a22184bc57))



## [2.1.0](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.10...@appium/images-plugin@2.1.0) (2023-05-17)


### Features

* **image-plugin:** Make it possible to find elements inside of other elements ([#18555](https://github.com/appium/appium/issues/18555)) ([2796639](https://github.com/appium/appium/commit/2796639b1183f0efbae8d7adb6d24570d5d4fde4))


### Bug Fixes

* **opencv:** update dependency sharp to v0.32.1 ([add0eaa](https://github.com/appium/appium/commit/add0eaa05f476a5f2708925a43f2bc16cad75872))



## [2.0.10](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.9...@appium/images-plugin@2.0.10) (2023-04-05)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.9](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.8...@appium/images-plugin@2.0.9) (2023-04-03)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.8](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.7...@appium/images-plugin@2.0.8) (2023-03-08)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v7.17.2 ([d1d5ece](https://github.com/appium/appium/commit/d1d5ecef87e70afea6d9d59f69cae465460e930b))
* **images-plugin:** update dependency lru-cache to v7.18.1 ([ed1d3aa](https://github.com/appium/appium/commit/ed1d3aae61539bc136b3f266911331387397b88a))
* **images-plugin:** update dependency lru-cache to v7.18.2 ([48c3311](https://github.com/appium/appium/commit/48c331157f74b238a3fc8dc92775d0af3f9f3134))
* **images-plugin:** update dependency lru-cache to v7.18.3 ([01bff49](https://github.com/appium/appium/commit/01bff49297ca5a1c92259f1f8f11f5944ef15e4d))





## [2.0.7](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.6...@appium/images-plugin@2.0.7) (2023-02-24)


### Bug Fixes

* **images-plugin:** update dependency lru-cache to v7.15.0 ([4cf8dbc](https://github.com/appium/appium/commit/4cf8dbc0d34769e3167bceed65facabe71b9cbde))
* **images-plugin:** update dependency lru-cache to v7.16.0 ([d54901a](https://github.com/appium/appium/commit/d54901a9c3982dd5595ffd54010e5029b60c4754))
* **images-plugin:** update dependency lru-cache to v7.16.1 ([2fa6bf1](https://github.com/appium/appium/commit/2fa6bf1e11e66ba8256d0641e345359bd108bc7d))
* **images-plugin:** update dependency lru-cache to v7.16.2 ([4b10322](https://github.com/appium/appium/commit/4b10322b80e0032dd4585ac7766edd1ddf798139))
* **images-plugin:** update dependency lru-cache to v7.17.0 ([eb73be8](https://github.com/appium/appium/commit/eb73be8303c517dbaa965ae99bac3381522d939a))





## [2.0.6](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.5...@appium/images-plugin@2.0.6) (2023-02-09)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.5](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.4...@appium/images-plugin@2.0.5) (2023-01-13)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.4](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.3...@appium/images-plugin@2.0.4) (2023-01-13)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.3](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.2...@appium/images-plugin@2.0.3) (2023-01-13)

**Note:** Version bump only for package @appium/images-plugin





## [2.0.2](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.1...@appium/images-plugin@2.0.2) (2023-01-13)


### Bug Fixes

* **images-plugin,universal-xml-plugin,typedoc-plugin-appium:** add missing lodash dependency ([696c94f](https://github.com/appium/appium/commit/696c94f1abf1da15fb9e3a4d60b95cd2d69d9e7c))





## [2.0.1](https://github.com/appium/appium/compare/@appium/images-plugin@2.0.0...@appium/images-plugin@2.0.1) (2022-12-21)

**Note:** Version bump only for package @appium/images-plugin

# [2.0.0](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.7...@appium/images-plugin@2.0.0) (2022-12-14)

### Bug Fixes

- Handle the case when error message is undefined ([#17756](https://github.com/appium/appium/issues/17756)) ([bce024a](https://github.com/appium/appium/commit/bce024a72128b2d791da67f5838ef4527522b403))
- **images-plugin:** update dependency lru-cache to v7.14.1 ([0d7c936](https://github.com/appium/appium/commit/0d7c936b11499deb482fc41b0c760d56ad30e1fb))

- chore!: set engines to minimum Node.js v14.17.0 ([a1dbe6c](https://github.com/appium/appium/commit/a1dbe6c43efe76604943a607d402f4c8b864d652))

### Features

- experimental support for typedoc generation ([4746080](https://github.com/appium/appium/commit/4746080e54ed8bb494cbc7c6ce83db503bf6bb52))

### BREAKING CHANGES

- Appium now supports version range `^14.17.0 || ^16.13.0 || >=18.0.0`

## [1.3.7](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.6...@appium/images-plugin@1.3.7) (2022-10-13)

**Note:** Version bump only for package @appium/images-plugin

## [1.3.6](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.5...@appium/images-plugin@1.3.6) (2022-09-07)

**Note:** Version bump only for package @appium/images-plugin

## [1.3.5](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.4...@appium/images-plugin@1.3.5) (2022-08-10)

**Note:** Version bump only for package @appium/images-plugin

## [1.3.4](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.3...@appium/images-plugin@1.3.4) (2022-08-03)

### Bug Fixes

- **appium,base-driver,base-plugin,doctor,docutils,eslint-config-appium,execute-driver-plugin,fake-driver,fake-plugin,gulp-plugins,images-plugin,opencv,relaxed-caps-plugin,schema,support,test-support,types,universal-xml-plugin:** update engines ([d8d2382](https://github.com/appium/appium/commit/d8d2382327ba7b7db8a4d1cad987c0e60184c92d))

## [1.3.3](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.2...@appium/images-plugin@1.3.3) (2022-07-28)

### Bug Fixes

- moved type packages to deps of specific packages ([f9129df](https://github.com/appium/appium/commit/f9129dfee32fcc3f89ffcfa69fb83b7c2419c24f))

## [1.3.2](https://github.com/appium/appium/compare/@appium/images-plugin@1.3.1...@appium/images-plugin@1.3.2) (2022-06-01)

### Bug Fixes

- **execute-driver-plugin,fake-plugin,images-plugin,relaxed-caps-plugin,universal-xml-plugin:** ensure babel runtime is present ([df64612](https://github.com/appium/appium/commit/df64612d98c35fd64219816269f83f628e538fe2))

## [1.3.1](https://github.com/appium/appium/compare/@appium/images-plugin@1.2.0...@appium/images-plugin@1.3.1) (2022-05-31)

**Note:** Version bump only for package @appium/images-plugin

# [1.2.0](https://github.com/appium/appium/compare/@appium/images-plugin@1.1.10...@appium/images-plugin@1.2.0) (2022-05-31)

### Bug Fixes

- **appium:** fix extension autoinstall postinstall script ([3e2c05d](https://github.com/appium/appium/commit/3e2c05d8a290072484afde34fe5fd968618f6359)), closes [#16924](https://github.com/appium/appium/issues/16924)

### Features

- **images-plugin:** use peer deps ([d06ceb5](https://github.com/appium/appium/commit/d06ceb5472349df9e5aa412d8e00c8da5090f70f))

## [1.1.10](https://github.com/appium/appium/compare/@appium/images-plugin@1.1.9...@appium/images-plugin@1.1.10) (2022-05-02)

**Note:** Version bump only for package @appium/images-plugin

## [1.1.9](https://github.com/appium/appium/compare/@appium/images-plugin@1.1.8...@appium/images-plugin@1.1.9) (2022-04-20)

**Note:** Version bump only for package @appium/images-plugin

## [1.1.8](https://github.com/appium/appium/compare/@appium/images-plugin@1.1.7...@appium/images-plugin@1.1.8) (2022-04-20)

**Note:** Version bump only for package @appium/images-plugin

## 1.1.7 (2022-04-20)

### Bug Fixes

- **images-plugin:** fix bad merge and tests ([f7760a2](https://github.com/appium/appium/commit/f7760a2fa689bbf3f1ea27543c2e4d33079e38fc))
