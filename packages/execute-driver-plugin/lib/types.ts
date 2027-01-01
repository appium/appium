export interface DriverScriptMessageEvent {
  driverOpts: any;
  script: string;
  timeoutMs: number;
  /** SHA-256 fingerprint of the server certificate, set when the child skips TLS checks */
  certFingerprint?: string;
}

export interface ScriptResultError {
  message: string;
  stack?: string;
}

export interface ScriptResult {
  success?: RunScriptResult;
  error?: ScriptResultError;
}

export interface RunScriptResult {
  result: any;
  logs: {
    error: any[];
    warn: any[];
    log: any[];
  };
}
