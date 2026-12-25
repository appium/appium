import {runWithCommandTimeout} from '@appium/base-driver';
import type {BiDiResultData, ExternalDriver} from '@appium/types';
import {WebSocket} from 'ws';

import type {SendData} from './common.js';

interface ClientCommand {
  originalId?: number;
  finish: () => void;
  onSuccess?: (result: BiDiResultData) => void;
}
interface InternalCommand {
  resolve: (result: BiDiResultData) => void;
  reject: (err: Error) => void;
  onResponse?: (result: BiDiResultData) => void;
  settled: Promise<void>;
  settle: () => void;
}

// the fields of the frames of the protocol itself, which a channel must not overwrite
const RESERVED_FRAME_KEYS: ReadonlySet<string> = new Set([
  'id',
  'type',
  'method',
  'params',
  'result',
  'error',
  'message',
  'stacktrace',
  'context',
]);

/** @returns The frame field of the channel that the driver declares, if it declares a valid one */
export function channelKeyOf(driver: object): string | undefined {
  // read defensively: the driver may come from a package that predates the property
  const key = (driver as {bidiProxyChannelKey?: unknown}).bidiProxyChannelKey;
  return typeof key === 'string' && key && !RESERVED_FRAME_KEYS.has(key) ? key : undefined;
}

/** An error response of the upstream server to a command that Appium sent itself */
export class BidiUpstreamError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly upstreamStacktrace?: string,
  ) {
    super(message);
    this.name = 'BidiUpstreamError';
  }
}

/**
 * The connection to the upstream BiDi server of a forwarded connection. It forwards the client frames
 * untouched, and can also send commands of its own, whose responses never reach the client.
 */
export class BidiUpstreamChannel {
  // in-flight commands of the client, by id; one entry per command, since ids are not necessarily unique
  private readonly clientCommands = new Map<number, Set<ClientCommand>>();
  private readonly internal = new Map<number, InternalCommand>();
  private nextInternalId = Number.MAX_SAFE_INTEGER;

  constructor(
    private readonly upstream: WebSocket,
    private readonly sendUpstream: SendData,
    private readonly sendToClient: SendData,
    private readonly driver: ExternalDriver,
    private readonly channelKey?: string,
  ) {
    upstream.on('message', async (data, isBinary) => {
      const response = parseCommandResponse(data);
      const internal = response && this.internal.get(response.id);
      if (response && internal) {
        this.internal.delete(response.id);
        this.completeInternal(internal, response);
        return;
      }
      if (response) {
        const originalId = this.releaseClientCommand(response);
        if (originalId !== undefined) {
          await this.sendToClient(JSON.stringify({...response, id: originalId}), {binary: isBinary});
          return;
        }
      }
      await this.sendToClient(data as Buffer, {binary: isBinary});
    });
    upstream.once('close', () => this.terminate());
    upstream.on('error', () => this.terminate());
  }

  /**
   * Forward a client frame; the idle timer stays suspended until its response arrives.
   *
   * @param onSuccess Called with the result of the command before its response reaches the client
   */
  async forward(data: Buffer, onSuccess?: (result: BiDiResultData) => void): Promise<void> {
    await runWithCommandTimeout(this.driver, async () => {
      let id: number | undefined;
      let text = data.toString('utf8');
      try {
        const command = JSON.parse(text);
        if (typeof command.id === 'number') {
          id = command.id;
        }
      } catch {
        // the upstream server is responsible for rejecting malformed commands
      }
      // the response of an own command with the same id must not be taken for this one
      while (id !== undefined && this.internal.has(id)) {
        await this.internal.get(id)?.settled;
      }
      let response: Promise<void> | undefined;
      if (id !== undefined) {
        const existing = this.clientCommands.get(id);
        // Responses sharing an ID can arrive in either order. Give the collision its own
        // wire ID if a response has side effects or already needs translating.
        const translate =
          existing && (onSuccess || [...existing].some((c) => c.onSuccess || c.originalId !== undefined));
        const wireId = translate ? this.allocateId() : id;
        if (translate) {
          text = JSON.stringify({...JSON.parse(text), id: wireId});
        }
        response = new Promise<void>((resolve) => {
          const pending = this.clientCommands.get(wireId) ?? new Set<ClientCommand>();
          pending.add({finish: resolve, onSuccess, originalId: translate ? id : undefined});
          this.clientCommands.set(wireId, pending);
        });
      }
      await this.sendUpstream(text);
      if (this.upstream.readyState !== WebSocket.OPEN) {
        this.releaseClientCommands();
      }
      await response;
    });
  }

  /**
   * Send a command of Appium itself.
   *
   * @param onResponse Called synchronously with the result, before the next upstream frame is handled
   * @param channel The channel of the command (see `bidiProxyChannelKey`), if any
   * @throws {BidiUpstreamError} If the upstream server answers with an error
   */
  async execute(
    method: string,
    params: object,
    onResponse?: (result: BiDiResultData) => void,
    channel?: string,
  ): Promise<BiDiResultData> {
    const id = this.allocateId();
    const settle = Promise.withResolvers<void>();
    const result = new Promise<BiDiResultData>((resolve, reject) => {
      this.internal.set(id, {resolve, reject, onResponse, settled: settle.promise, settle: settle.resolve});
    });
    // the socket may close while sending, before anyone awaits the result
    // oxlint-disable-next-line promise/prefer-await-to-then, promise/catch-or-return -- only marks the rejection as handled
    result.catch(() => {});
    await this.sendUpstream(JSON.stringify(this.tag({id, method, params}, channel)));
    if (this.upstream.readyState !== WebSocket.OPEN) {
      this.terminate();
    }
    return await result;
  }

  /** @returns The channel that the client has put on a frame, if the driver declares channels */
  channelOf(frame: unknown): string | undefined {
    const value = this.channelKey && (frame as Record<string, unknown> | null)?.[this.channelKey];
    return typeof value === 'string' ? value : undefined;
  }

  /** @returns The frame with the channel set on it (as is if there is no channel) */
  tag<T extends object>(frame: T, channel: string | undefined): T {
    return this.channelKey && channel !== undefined ? {...frame, [this.channelKey]: channel} : frame;
  }

  /** Release the idle timer guards of the client commands, e.g. when the client has gone */
  releaseClientCommands(): void {
    for (const [id, pending] of this.clientCommands) {
      this.clientCommands.delete(id);
      for (const {finish} of pending) {
        finish();
      }
    }
  }

  private allocateId(): number {
    while (this.internal.has(this.nextInternalId) || this.clientCommands.has(this.nextInternalId)) {
      this.nextInternalId--;
    }
    return this.nextInternalId--;
  }

  private completeInternal(command: InternalCommand, response: CommandResponse): void {
    try {
      if (response.type === 'success') {
        try {
          command.onResponse?.(response.result);
        } catch {
          // a failing callback must not break the handling of the upstream frames
        }
        command.resolve(response.result);
      } else {
        command.reject(new BidiUpstreamError(response.error, response.message, response.stacktrace));
      }
    } finally {
      command.settle();
    }
  }

  private releaseClientCommand(response: CommandResponse): number | undefined {
    const pending = this.clientCommands.get(response.id);
    const command = pending?.values().next().value;
    if (!pending || !command) {
      return;
    }
    pending.delete(command);
    if (!pending.size) {
      this.clientCommands.delete(response.id);
    }
    try {
      if (response.type === 'success') {
        command.onSuccess?.(response.result);
      }
    } catch {
      // a failing observer must not break the handling of the upstream frames
    }
    command.finish();
    return command.originalId;
  }

  private terminate(): void {
    this.releaseClientCommands();
    for (const [id, command] of this.internal) {
      this.internal.delete(id);
      command.reject(new Error('The upstream BiDi socket has been closed'));
      command.settle();
    }
  }
}

type CommandResponse =
  | {id: number; type: 'success'; result: BiDiResultData}
  | {id: number; type: 'error'; error: string; message: string; stacktrace?: string};

function parseCommandResponse(data: unknown): CommandResponse | undefined {
  try {
    const response = JSON.parse(toBuffer(data).toString());
    if (typeof response.id === 'number' && ['success', 'error'].includes(response.type)) {
      return response;
    }
  } catch {
    // opaque upstream frames are forwarded as they are
  }
  return undefined;
}

function toBuffer(data: unknown): Buffer {
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
}
