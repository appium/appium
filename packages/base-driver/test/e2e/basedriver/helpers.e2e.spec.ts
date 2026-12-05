import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

import {getTestPort, TEST_HOST} from '@appium/driver-test-support';
import {fs, node, tempDir} from '@appium/support';
import {sleep} from 'asyncbox';

import {appUrlRules} from '../../../lib/basedriver/helpers/app-url-rules.js';
import {configureApp} from '../../../lib/basedriver/helpers/index.js';

const FIXTURE_ROOT = path.resolve(
  node.getModuleRootSync('@appium/base-driver', import.meta.filename)!,
  'test',
  'e2e',
  'fixtures',
);

function getFixture(file: string): string {
  return path.resolve(FIXTURE_ROOT, file);
}

async function findNamedFiles(root: string, fileName: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(root)) {
    const candidate = path.join(root, entry, fileName);
    if (await fs.exists(candidate)) {
      found.push(candidate);
    }
  }
  return found;
}

describe('app download and configuration', function () {
  describe('configureApp', function () {
    it('should get the path for a local .app', async function () {
      const newAppPath = await configureApp(getFixture('FakeIOSApp.app'), '.app');
      assert.ok(newAppPath.includes('FakeIOSApp.app'));
      const contents = await fs.readFile(newAppPath, 'utf8');
      assert.strictEqual(contents, 'this is not really an app\n');
    });
    it('should get the path for a local .apk', async function () {
      const newAppPath = await configureApp(getFixture('FakeAndroidApp.apk'), '.apk');
      assert.ok(newAppPath.includes('FakeAndroidApp.apk'));
      const contents = await fs.readFile(newAppPath, 'utf8');
      assert.strictEqual(contents, 'this is not really an apk\n');
    });
    it('should fail if extensions do not match', async function () {
      await assert.rejects(configureApp(getFixture('FakeIOSApp.app'), '.wrong'), /did not have extension/);
    });
    it('should fail if zip file does not contain an app whose extension matches', async function () {
      await assert.rejects(configureApp(getFixture('FakeIOSApp.app.zip'), '.wrong'), /did not have extension/);
    });
    describe('should download an app from the web', function () {
      let port: number;
      let serverUrl: string;

      before(async function () {
        port = await getTestPort();
        serverUrl = `http://${TEST_HOST}:${port}`;
      });

      describe('server not available', function () {
        it('should handle server not available', async function () {
          await assert.rejects(configureApp(`${serverUrl}/FakeIOSApp.app.zip`, '.app'), /ECONNREFUSED/);
        });
      });
      describe('server available', function () {
        // use a local server so there is no dependency on the internet
        type HttpServerWithAsyncClose = http.Server & {close(): Promise<void>};
        let server: HttpServerWithAsyncClose;

        before(function () {
          const httpServer = http.createServer(function (req, res) {
            if (req.url?.startsWith('/auth-check/')) {
              const receivedAuth = req.headers.authorization ?? '';
              if (!receivedAuth) {
                res.writeHead(401);
                res.end('missing authorization');
                return;
              }
              if (
                req.url.includes('expect-password-only') &&
                receivedAuth !== `Basic ${Buffer.from(':secret-token').toString('base64')}`
              ) {
                res.writeHead(403);
                res.end(`unexpected auth: ${receivedAuth}`);
                return;
              }
              if (
                req.url.includes('expect-percent-password') &&
                receivedAuth !== `Basic ${Buffer.from('user:p%ss').toString('base64')}`
              ) {
                res.writeHead(403);
                res.end(`unexpected auth: ${receivedAuth}`);
                return;
              }
              fs.readFile(getFixture('FakeAndroidApp.apk'))
                .then((data) => {
                  res.writeHead(200);
                  res.end(data);
                })
                .catch(() => {
                  res.writeHead(404);
                  res.end();
                });
              return;
            }
            if (req.url?.startsWith('/raw-percent/')) {
              fs.readFile(getFixture('FakeAndroidApp.apk'))
                .then((data) => {
                  res.writeHead(200);
                  res.end(data);
                })
                .catch(() => {
                  res.writeHead(404);
                  res.end();
                });
              return;
            }
            if (req.url?.includes('/cut/')) {
              res.writeHead(200, {
                'Content-Type': 'application/vnd.android.package-archive',
                'Content-Length': '1000',
                'Content-Disposition': 'attachment; filename="incomplete-download.apk"',
              });
              res.write(Buffer.alloc(64));
              setTimeout(() => res.destroy(), 100);
              return;
            }
            if (req.url?.indexOf('missing') !== -1) {
              res.writeHead(404);
              res.end();
              return;
            }
            // `/redirect-to?url=<url>` redirects to an arbitrary (absolute) URL
            if (req.url?.startsWith('/redirect-to?')) {
              const location = new URL(req.url, 'http://localhost').searchParams.get('url') ?? '/';
              res.writeHead(302, {Location: location});
              res.end();
              return;
            }
            // `/redirect/<n>/<file>` redirects `n` times before serving `<file>`
            const redirectMatch = /^\/redirect\/(\d+)\/(.+)$/.exec(req.url ?? '');
            if (redirectMatch) {
              const hopsLeft = parseInt(redirectMatch[1], 10) - 1;
              const location = hopsLeft > 0 ? `/redirect/${hopsLeft}/${redirectMatch[2]}` : `/${redirectMatch[2]}`;
              res.writeHead(302, {Location: location});
              res.end();
              return;
            }
            const reqUrl = new URL(req.url ?? '', 'http://localhost');
            const contentType = reqUrl.searchParams.get('content-type');
            if (contentType !== null) {
              res.setHeader('content-type', contentType);
            }
            const disposition = reqUrl.searchParams.get('disposition');
            if (disposition !== null) {
              res.setHeader('Content-Disposition', disposition);
            }
            // serve a fixture file directly; no need for a full static file server here
            const filePath = path.join(FIXTURE_ROOT, decodeURIComponent(reqUrl.pathname));
            if (path.relative(FIXTURE_ROOT, filePath).startsWith('..')) {
              res.writeHead(403);
              res.end();
              return;
            }
            fs.readFile(filePath)
              .then((data) => {
                if (!res.getHeader('Content-Disposition')) {
                  res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
                }
                res.writeHead(200);
                res.end(data);
              })
              .catch(() => {
                res.writeHead(404);
                res.end();
              });
          });
          const close = httpServer.close.bind(httpServer);
          // Replace close with async version; type assertion needed for method replacement
          (httpServer as unknown as Record<string, () => Promise<void>>).close = async function () {
            // pause a moment or we get ECONRESET errors
            await sleep(1000);
            return await new Promise<void>((resolve, reject) => {
              httpServer.on('close', resolve);
              close((err: Error | undefined) => {
                if (err) {
                  reject(err);
                }
              });
            });
          };
          httpServer.listen(port);
          server = httpServer as HttpServerWithAsyncClose;
        });
        after(async function () {
          await server.close();
        });

        it('should download apk file with query string', async function () {
          const newAppPath = await configureApp(`${serverUrl}/FakeAndroidApp.apk?sv=abc&sr=def`, '.apk');
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should download an app file', async function () {
          const newAppPath = await configureApp(`${serverUrl}/FakeIOSApp.app`, '.app');
          assert.ok(newAppPath.includes('.app'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an app\n');
        });
        it('should accept multiple extensions', async function () {
          const newAppPath = await configureApp(`${serverUrl}/FakeIOSApp.app`, ['.app', '.aab']);
          assert.ok(newAppPath.includes('FakeIOSApp.app'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an app\n');
        });
        it('should download an apk file', async function () {
          const newAppPath = await configureApp(`${serverUrl}/FakeAndroidApp.apk`, '.apk');
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should use an unquoted Content-Disposition filename', async function () {
          const disposition = encodeURIComponent('attachment; filename=from-header.apk');
          const newAppPath = await configureApp(`${serverUrl}/FakeAndroidApp.apk?disposition=${disposition}`, '.apk');
          assert.ok(newAppPath.includes('from-header.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should use an RFC 5987 filename* parameter', async function () {
          const disposition = encodeURIComponent(`attachment; filename*=UTF-8''from-star.apk`);
          const newAppPath = await configureApp(`${serverUrl}/FakeAndroidApp.apk?disposition=${disposition}`, '.apk');
          assert.ok(newAppPath.includes('from-star.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should remove an incomplete app download', async function () {
          const fileName = 'incomplete-download.apk';
          const originalTmpDir = process.env.APPIUM_TMP_DIR;
          const tempRoot = await tempDir.openDir();
          process.env.APPIUM_TMP_DIR = tempRoot;
          try {
            await assert.rejects(configureApp(`${serverUrl}/cut/${fileName}`, '.apk'), /Cannot fetch the application/);
            assert.deepEqual(await findNamedFiles(tempRoot, fileName), []);
          } finally {
            if (originalTmpDir === undefined) {
              delete process.env.APPIUM_TMP_DIR;
            } else {
              process.env.APPIUM_TMP_DIR = originalTmpDir;
            }
            await fs.rimraf(tempRoot);
          }
        });
        it('should handle zip file that cannot be downloaded', async function () {
          await assert.rejects(configureApp(`${serverUrl}/missing/FakeIOSApp.app.zip`, '.app'));
        });
        it('should handle invalid protocol', async function () {
          await assert.rejects(configureApp('file://C:/missing/FakeIOSApp.app.zip', '.app'), /is not supported/);
          await assert.rejects(
            configureApp(`ftp://${TEST_HOST}:${port}/missing/FakeIOSApp.app.zip`, '.app'),
            /is not supported/,
          );
        });
        it('should handle missing file in Windows path format', async function () {
          await assert.rejects(
            configureApp('C:\\missing\\FakeIOSApp.app.zip', '.app'),
            /does not exist or is not accessible/,
          );
        });
        it('should follow redirects', async function () {
          const newAppPath = await configureApp(`${serverUrl}/redirect/2/FakeAndroidApp.apk`, '.apk');
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        describe('with app URL rules', function () {
          afterEach(function () {
            appUrlRules.configure();
          });

          it('should download an app whose URL satisfies the rules', async function () {
            appUrlRules.configure({allow: [new URL(serverUrl).hostname], maxRedirects: 2});
            const newAppPath = await configureApp(`${serverUrl}/redirect/2/FakeAndroidApp.apk`, '.apk');
            assert.ok(newAppPath.includes('.apk'));
            const contents = await fs.readFile(newAppPath, 'utf8');
            assert.strictEqual(contents, 'this is not really an apk\n');
          });
          it('should apply address rules to dynamically resolved hostnames', async function () {
            appUrlRules.configure({allow: ['127.0.0.0/8']});
            const newAppPath = await configureApp(`http://localhost:${port}/FakeAndroidApp.apk`, '.apk');
            assert.ok(newAppPath.includes('.apk'));
          });
          it('should reject a URL not matching any allow rule', async function () {
            appUrlRules.configure({allow: ['apps.example.com']});
            await assert.rejects(
              configureApp(`${serverUrl}/FakeAndroidApp.apk`, '.apk'),
              /is not allowed by the server configuration/,
            );
          });
          it('should reject a URL matching a deny rule', async function () {
            appUrlRules.configure({deny: [new URL(serverUrl).hostname]});
            await assert.rejects(
              configureApp(`${serverUrl}/FakeAndroidApp.apk`, '.apk'),
              /is not allowed by the server configuration/,
            );
          });
          it('should reject a non-https URL if httpsOnly is set', async function () {
            appUrlRules.configure({httpsOnly: true});
            await assert.rejects(
              configureApp(`${serverUrl}/FakeAndroidApp.apk`, '.apk'),
              /is not allowed by the server configuration/,
            );
          });
          it('should reject a URL with credentials if allowCredentials is false', async function () {
            appUrlRules.configure({allowCredentials: false});
            await assert.rejects(
              configureApp(`http://user:pass@${TEST_HOST}:${port}/FakeAndroidApp.apk`, '.apk'),
              /is not allowed by the server configuration/,
            );
          });
          it('should reject a redirect to a URL violating the rules', async function () {
            appUrlRules.configure({deny: ['localhost']});
            const target = encodeURIComponent(`http://localhost:${port}/FakeAndroidApp.apk`);
            await assert.rejects(
              configureApp(`${serverUrl}/redirect-to?url=${target}`, '.apk'),
              /is not allowed by the server configuration/,
            );
          });
          describe('with an HTTP proxy', function () {
            const env = {...process.env};
            let proxyPort: number;
            let proxyServer: http.Server;
            let proxiedUrls: string[];

            before(async function () {
              proxyPort = await getTestPort();
              proxiedUrls = [];
              // a minimal forward proxy for plain HTTP requests
              proxyServer = http.createServer((req, res) => {
                proxiedUrls.push(req.url ?? '');
                const proxied = http.request(
                  req.url ?? '',
                  {method: req.method, headers: req.headers},
                  (proxiedRes) => {
                    res.writeHead(proxiedRes.statusCode ?? 500, proxiedRes.headers);
                    proxiedRes.pipe(res);
                  },
                );
                proxied.on('error', (e) => {
                  res.writeHead(502);
                  res.end(e.message);
                });
                req.pipe(proxied);
              });
              await new Promise<void>((resolve) => proxyServer.listen(proxyPort, resolve));
            });
            beforeEach(function () {
              proxiedUrls.length = 0;
              process.env.HTTP_PROXY = `http://${TEST_HOST}:${proxyPort}`;
              delete process.env.NO_PROXY;
              delete process.env.no_proxy;
            });
            afterEach(function () {
              for (const key of Object.keys(process.env)) {
                if (!(key in env)) {
                  delete process.env[key];
                }
              }
              Object.assign(process.env, env);
            });
            after(async function () {
              await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
            });

            it('should download an app through the proxy if only hostname rules are configured', async function () {
              appUrlRules.configure({allow: ['localhost']});
              const newAppPath = await configureApp(`http://localhost:${port}/FakeAndroidApp.apk`, '.apk');
              assert.ok(newAppPath.includes('.apk'));
              assert.deepStrictEqual(proxiedUrls, [`http://localhost:${port}/FakeAndroidApp.apk`]);
            });
            it('should reject a download through the proxy if address rules are configured', async function () {
              appUrlRules.configure({deny: ['127.0.0.0/8', '::1/128']});
              await assert.rejects(
                configureApp(`http://localhost:${port}/FakeAndroidApp.apk`, '.apk'),
                /is not allowed by the server configuration/,
              );
              assert.deepStrictEqual(proxiedUrls, []);
            });
            it('should reject a redirect through the proxy if address rules are configured', async function () {
              appUrlRules.configure({deny: ['10.0.0.0/8']});
              process.env.NO_PROXY = TEST_HOST;
              const target = encodeURIComponent(`http://localhost:${port}/FakeAndroidApp.apk`);
              await assert.rejects(
                configureApp(`${serverUrl}/redirect-to?url=${target}`, '.apk'),
                /is not allowed by the server configuration/,
              );
              assert.deepStrictEqual(proxiedUrls, []);
            });
          });
          it('should reject a download exceeding maxRedirects', async function () {
            appUrlRules.configure({maxRedirects: 1});
            await assert.rejects(configureApp(`${serverUrl}/redirect/2/FakeAndroidApp.apk`, '.apk'), /redirect/i);
          });
          it('should reject any redirect if maxRedirects is 0', async function () {
            appUrlRules.configure({maxRedirects: 0});
            await assert.rejects(configureApp(`${serverUrl}/redirect/1/FakeAndroidApp.apk`, '.apk'), /Cannot download/);
          });
        });
        it('should download an app whose URL pathname contains an unescaped percent sign', async function () {
          const newAppPath = await configureApp(`${serverUrl}/raw-percent/app-100%-ready.apk`, '.apk');
          assert.ok(newAppPath.includes('app-100%-ready.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should send password-only URL credentials when downloading an app', async function () {
          const newAppPath = await configureApp(
            `http://:secret-token@${TEST_HOST}:${port}/auth-check/expect-password-only.apk`,
            '.apk',
          );
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should handle URL credentials containing an unescaped percent sign', async function () {
          const newAppPath = await configureApp(
            `http://user:p%ss@${TEST_HOST}:${port}/auth-check/expect-percent-password.apk`,
            '.apk',
          );
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
        it('should treat an unknown mime type as an app', async function () {
          const newAppPath = await configureApp(
            `${serverUrl}/FakeAndroidApp.apk?content-type=${encodeURIComponent('application/bip')}`,
            '.apk',
          );
          assert.ok(newAppPath.includes('.apk'));
          const contents = await fs.readFile(newAppPath, 'utf8');
          assert.strictEqual(contents, 'this is not really an apk\n');
        });
      });
    });
  });
});
