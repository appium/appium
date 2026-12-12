import {EventEmitter} from 'node:events';

class MockReadWriteStream extends EventEmitter {
  resume() {}

  pause() {}

  // Signature required by stream interface; encoding not used in mock.
  /* eslint-disable-next-line @typescript-eslint/no-unused-vars */
  setEncoding(_encoding?: string) {}

  flush() {}

  write(msg: string | Buffer) {
    this.emit('data', msg);
  }

  end() {
    this.emit('end');
    this.emit('finish');
  }
}

/**
 * Sets the given environment variables (`undefined` removes one).
 *
 * @returns A function that restores the previous values
 */
function setEnv(values: Record<string, string | undefined>): () => void {
  const previous = Object.keys(values).map((name) => [name, process.env[name]] as const);
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  return () => {
    for (const [name, value] of previous.toReversed()) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  };
}

/**
 * Lets HTTP requests to test servers on 127.0.0.1 bypass a proxy configured in the environment.
 * axios sends requests through `HTTP_PROXY`/`HTTPS_PROXY` unless the host is listed in `no_proxy`
 * or `NO_PROXY` (the lowercase name wins). Both are set to the value axios currently uses,
 * extended with `127.0.0.1`, so the existing exclusions keep working.
 *
 * @returns A function that restores the previous values
 */
function bypassProxyForLocalServers(): () => void {
  const current = process.env.no_proxy || process.env.NO_PROXY;
  const value = current ? `${current},127.0.0.1` : '127.0.0.1';
  return setEnv({no_proxy: value, NO_PROXY: value});
}

export {MockReadWriteStream, setEnv, bypassProxyForLocalServers};
