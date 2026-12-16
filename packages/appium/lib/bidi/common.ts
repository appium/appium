/** Writes a frame to a websocket; failures are logged, not thrown */
export type SendData = (data: string | Buffer, options?: {binary?: boolean}) => Promise<void>;

/** The longest part of a command or an event that is written to the log */
export const MAX_LOGGED_DATA_LENGTH = 300;
