/**
 * What Chromium's network service answers `session.resolveProxy` with once a config is in use (#462), as a PAC string,
 * for the fake sessions the proxy tests make: theirs takes at once, as soon as setProxy has answered.
 */
export function answerOf(config: { mode: string; proxyRules?: string } | null | undefined): string {
  if (!config || config.mode === 'direct' || config.mode === 'system') return 'DIRECT';
  if (config.mode === 'pac_script') return 'PROXY pac.example:8080';
  const [scheme, hostPort] = (config.proxyRules ?? '').split('://');
  return `${scheme === 'http' ? 'PROXY' : scheme!.toUpperCase()} ${hostPort}`;
}
