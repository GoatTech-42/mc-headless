// Keep only fixed reasons; arbitrary launcher output can contain account data.
const knownReasons = [
  [/(?:invalid_grant|authorization_declined|expired_token|invalid session|not logged in|account not found|failed to find account)/i, 'launcher reported an account/session failure'],
  [/(?:no space left on device|ENOSPC|disk full)/i, 'launcher reported no space left on device'],
  [/(?:address already in use|EADDRINUSE|bind failed|already being used by another process)/i, 'launcher reported a busy port or file lock'],
  [/(?:permission denied|EACCES|operation not permitted|EPERM)/i, 'launcher reported a permission error'],
  [/(?:unsupportedclassversionerror|unable to locate java|java executable not found|failed to start java|could not find java)/i, 'launcher could not use the configured Java runtime'],
  [/(?:unknown (?:argument|option)|unrecognized (?:argument|option)|unexpected argument|error: invalid value)/i, 'launcher rejected an argument'],
  [/(?:failed to (?:download|fetch)|unknownhostexception|connectexception|sockettimeoutexception|connection refused|timed out|temporary failure in name resolution|http\s+(?:429|50[0234])\b)/i, 'launcher reported a download or network failure'],
  [/(?:checksum mismatch|invalid zip|unexpected end of file|corrupt(?:ed)? archive|invalid json|failed to parse)/i, 'launcher reported invalid or incomplete local metadata'],
];
const signals = new Set(['SIGABRT','SIGBUS','SIGFPE','SIGHUP','SIGILL','SIGINT','SIGKILL','SIGPIPE','SIGQUIT','SIGSEGV','SIGTERM','SIGTRAP','SIGXCPU','SIGXFSZ']);
export function describeLauncherExit(code, signal, output) {
  const bounded = typeof output === 'string' ? output.slice(-4096) : '';
  const reason = knownReasons.find(([pattern]) => pattern.test(bounded))?.[1] ?? 'no recognized message in the launcher output';
  const exit = Number.isSafeInteger(code) && code >= -2147483648 && code <= 4294967295 ? `exit ${code}`
    : signals.has(signal) ? `signal ${signal}` : 'no reported exit code';
  return `HeadlessMC launcher stopped unexpectedly (${exit}): ${reason}.`;
}

// Capture a structural receipt rather than retaining free-form launcher text.
// Paths (even quoted or relative), account identifiers, and secrets never
// reach the diagnostic file, regardless of how the launcher formats them.
export function redactLauncherCapture(data) {
  const text = typeof data === 'string' ? data.slice(0,8192) : '';
  const rows = text.split(/\r?\n/).slice(0,80).filter(line=>line.trim());
  if(!rows.length)return '[none]';
  const hits=knownReasons.map(([pattern,label])=>[label,rows.filter(line=>pattern.test(line)).length]).filter(([,count])=>count>0);
  return [`Launcher summary: ${rows.length} non-empty lines (bounded).`, ...hits.map(([label,count])=>`${label}: ${count}.`),
    'Raw launcher output was not retained.'].join('\n');
}
