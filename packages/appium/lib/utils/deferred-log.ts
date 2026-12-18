/** A log line held until the log sink exists. */
export interface DeferredLogMessage {
  text: string;
  fallback: string;
}
