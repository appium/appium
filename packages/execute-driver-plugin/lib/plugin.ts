import cp from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {fileURLToPath} from 'node:url';

import {fs, timing, net} from '@appium/support';
import type {ExternalDriver, MethodMap, NextPluginCallback, PluginCommand} from '@appium/types';
import {BasePlugin} from 'appium/plugin.js';

import {childForkOptions, connectHost, isLocalServerHost, requestHostname} from './host.js';
import type {DriverScriptMessageEvent} from './types.js';

const FEAT_FLAG = 'execute_driver_script';
const DEFAULT_SCRIPT_TIMEOUT_MS = 1000 * 60 * 60; // default to 1 hour timeout
const SCRIPT_TYPE_WDIO = 'webdriverio';

export class ExecuteDriverPlugin extends BasePlugin {
  static override newMethodMap: MethodMap<ExecuteDriverPlugin> = {
    '/session/:sessionId/appium/execute_driver': {
      POST: {
        command: 'executeDriverScript',
        payloadParams: {required: ['script'], optional: ['type', 'timeout']},
      },
    },
  } as const;

  /**
   * This method takes a string which is executed as javascript in the context of
   * a new nodejs VM, and which has available a webdriverio driver object, having
   * already been attached to the currently running session.
   *
   * @param next - standard behaviour for executeDriverScript
   * @param driver - Appium driver handling this command
   * @param script - the string representing the driver script to run
   * @param scriptType - the name of the driver script library (currently only webdriverio is supported). Defaults to `'webdriverio'`.
   * @param timeoutMs - timeout for the script process. Defaults to `3600000`.
   * @returns a JSONifiable object representing the return value of the script
   * @throws {Error}
   */
  executeDriverScript: PluginCommand<ExternalDriver, [script: string, scriptType?: string, timeoutMs?: number], any> =
    async (
      next: NextPluginCallback,
      driver: ExternalDriver,
      script: string,
      scriptType: string = 'webdriverio',
      timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS,
    ) => {
      if (!driver.isFeatureEnabled(FEAT_FLAG)) {
        throw new Error(
          `Execute driver script functionality is not available ` +
            `unless server is started with --allow-insecure including ` +
            `the '${FEAT_FLAG}' flag, e.g., ` +
            `--allow-insecure=${driver.opts.automationName ?? '*'}:${FEAT_FLAG}`,
        );
      }

      if (scriptType !== SCRIPT_TYPE_WDIO) {
        throw new TypeError(`Only the '${SCRIPT_TYPE_WDIO}' script type is currently supported`);
      }

      if (!driver.serverHost || !driver.serverPort) {
        throw new Error(
          'Address or port of running server were not defined; this ' +
            'is required. This is probably a programming error in the driver',
        );
      }

      if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs)) {
        throw new TypeError('Timeout parameter must be a number');
      }

      const {driverOpts, forkOptions, certFingerprint} = await this.childOptions(driver, driver.serverHost);
      this.log.info(`Constructed webdriverio driver options; W3C mode is ${driverOpts.isW3C ? 'on' : 'off'}`);

      // fork the execution script as a child process
      const childScript = fileURLToPath(new URL('./execute-child.js', import.meta.url));
      this.log.info(`Forking process to run webdriver script as child using ${childScript}`);
      const scriptProc = cp.fork(childScript, [], forkOptions);
      return await this.runChild(scriptProc, {driverOpts, script, timeoutMs, certFingerprint});
    };

  private async childOptions(driver: ExternalDriver, serverHost: string) {
    if (!driver.server) {
      this.log.debug('The driver has no server object, so the execute-driver child will use http');
    }

    const secure = driver.server?.isSecure() === true;
    // The cert from --ssl-cert-path is not in the child trust store, and its name usually does not
    // match --address. For loopback and wildcard addresses the child skips these checks and accepts
    // only that exact cert instead, as another local process may be listening on the same port.
    const skipTlsChecks = secure && isLocalServerHost(serverHost);
    if (secure && !skipTlsChecks) {
      this.log.debug(
        `The execute-driver child verifies the TLS certificate of ${serverHost}, ` +
          `so it must be trusted by Node.js and match that address`,
      );
    }
    const certFingerprint = skipTlsChecks ? await this.serverCertFingerprint(driver) : undefined;
    const host = skipTlsChecks ? connectHost(serverHost, driver.server) : serverHost;
    let capabilities = driver.caps;
    if (skipTlsChecks && capabilities?.webSocketUrl) {
      // webdriverio would open the BiDi socket outside of undici, where the cert pin does not apply
      this.log.debug('The execute-driver child does not connect to BiDi on a TLS server it cannot verify');
      capabilities = {...capabilities};
      delete capabilities.webSocketUrl;
    }
    const driverOpts = {
      sessionId: driver.sessionId,
      options: {
        protocol: secure ? 'https' : 'http',
        // webdriverio puts the hostname into its request URLs as is
        hostname: net.formatHostnameForUrl(host),
        port: driver.serverPort,
        path: driver.serverPath,
        ...(skipTlsChecks ? {strictSSL: false} : {}),
      },
      isW3C: true,
      isMobile: true,
      capabilities,
    };
    const forkOptions = skipTlsChecks ? childForkOptions(requestHostname(host) ?? host) : undefined;
    return {driverOpts, forkOptions, certFingerprint};
  }

  private async serverCertFingerprint(driver: ExternalDriver): Promise<string> {
    const certPath = driver.opts.sslCertificatePath;
    if (!certPath) {
      throw new Error('The server uses TLS, but the path of its certificate is unknown');
    }
    return new X509Certificate(await fs.readFile(certPath)).fingerprint256;
  }

  private async runChild(scriptProc: cp.ChildProcess, payload: DriverScriptMessageEvent): Promise<any> {
    const {timeoutMs} = payload;
    // keep track of whether we have canceled the script timeout, so we can stop
    // waiting for it and allow this process to finish gracefully
    let timeoutCanceled = false;

    try {
      const timer = new timing.Timer();
      timer.start();

      // promise that deals with the result from the child process
      const waitForResult = async () => {
        const res = await new Promise<{error?: {message: string}; success?: any}>((resolve, reject) => {
          scriptProc.once('message', resolve); // this is node IPC
          // the child reports script errors over IPC as well, so reaching any of the
          // handlers below means it died before it could tell us anything
          scriptProc.once('error', reject);
          scriptProc.once('exit', (code, signal) => {
            // a clean exit with no IPC result should not wait on the (possibly
            // hour-long) script timeout; treat it as an empty success instead
            if (code === 0) {
              this.log.info('The driver script process exited with code 0 before returning a result');
              return resolve({});
            }
            reject(
              new Error(
                `The driver script process ended without returning a result ` +
                  `(exit code: ${code}, signal: ${signal})`,
              ),
            );
          });
        });

        this.log.info('Received execute driver script result from child process, shutting it down');

        if (res.error) {
          throw new Error(res.error.message);
        }

        return res.success;
      };

      // promise that waits up to the timeout and throws an error if so, or does
      // nothing if the timeout is canceled because we got a result from the
      // child script
      const waitForTimeout = async () => {
        while (!timeoutCanceled && timer.getDuration().asMilliSeconds < timeoutMs) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }

        if (timeoutCanceled) {
          return;
        }

        throw new Error(
          `Execute driver script timed out after ${timeoutMs}ms. ` +
            `You can adjust this with the 'timeout' parameter.`,
        );
      };

      // now that the child script is alive, send it the data it needs to start
      // running the driver script
      this.log.info('Sending driver and script data to child');
      scriptProc.send(payload);

      // and set up a race between the response from the child and the timeout
      return await Promise.race([waitForResult(), waitForTimeout()]);
    } catch (err: any) {
      throw new Error(`Could not execute driver script. Original error was: ${err}`, {cause: err});
    } finally {
      // ensure we always cancel the timeout so that the timeout promise stops
      // spinning and allows this process to die gracefully
      timeoutCanceled = true;

      if (scriptProc.connected) {
        this.log.info('Disconnecting from child proc');
        scriptProc.disconnect();
      }

      if (scriptProc.exitCode === null) {
        this.log.info('Disconnecting from and killing driver script child proc');
        scriptProc.kill();
      } else {
        this.log.info('Script already ended on its own, no need to kill it');
      }
    }
  }
}
