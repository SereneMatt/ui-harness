import { requireProxy, runPortless, selectedProxyPort, setupProxy } from './portless.ts';

type Values = Record<string, unknown> & { 'proxy-port'?: string };

function onlyProxyPort(values: Values): boolean {
  return Object.keys(values).every((key) => key === 'proxy-port');
}

async function proxyEnvironment(values: Values) {
  const port = await selectedProxyPort(values['proxy-port']);
  return { port, env: { ...process.env, PORTLESS_PORT: String(port) } };
}

export async function runSetup(positionals: string[], values: Values): Promise<void> {
  if (positionals.length !== 1 || !onlyProxyPort(values)) {
    throw new Error('Usage: ui-harness setup [--proxy-port PORT]');
  }
  const { port, env } = await proxyEnvironment(values);
  await setupProxy(env);
  process.stdout.write(`HTTPS proxy ready on port ${port}. Saved for future --portless launches.\n`);
}

export async function runHostsSync(positionals: string[], values: Values): Promise<number> {
  if (positionals.length !== 2 || positionals[1] !== 'sync' || !onlyProxyPort(values)) {
    throw new Error('Usage: ui-harness hosts sync [--proxy-port PORT]');
  }
  const { env } = await proxyEnvironment(values);
  await requireProxy(env);
  return runPortless(['hosts', 'sync'], env);
}
