/**
 * The proxy tests' fake sessions (#462, #464): what Chromium's network service answers `session.resolveProxy` with once
 * a config is in use, as a PAC string, and whether a config is Chord's check proxy (set before each config wanted).
 */
export function answerOf(config: { mode: string; proxyRules?: string } | null | undefined): string {
  if (!config || config.mode === 'direct' || config.mode === 'system') return 'DIRECT';
  if (config.mode === 'pac_script') return 'PROXY pac.example:8080';
  const [scheme, hostPort] = (config.proxyRules ?? '').split('://');
  return `${scheme === 'http' ? 'PROXY' : scheme!.toUpperCase()} ${hostPort}`;
}

/** Chord's check proxy (main/proxy.ts' CHECK_PROXY): what a test of the configs wanted leaves out of what it records. */
export const isCheckProxy = (config: { proxyRules?: string } | null | undefined): boolean => config?.proxyRules === 'http://chord-proxy-check.invalid:9';
