import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { preferredPort, startHarness, type Harness } from './server.ts';
import { normalizeUrl } from './settings.ts';

export type LaunchValues = {
  config?: string;
  name?: string;
  port?: string;
  portless?: boolean;
  'proxy-port'?: string;
  'no-open'?: boolean;
  'same-origin'?: boolean;
  'allow-framing'?: boolean;
};

type HarnessOptions = { url?: string; configPath: string; sameOrigin?: boolean; allowFraming?: boolean };

const isPortlessChild = process.env.UI_HARNESS_PORTLESS_CHILD === '1';

function showServer(harness: Harness, configPath: string, open: boolean) {
  process.stdout.write(`UI harness: ${harness.workspaceUrl}\nSettings: ${configPath}\nPress Ctrl+C to stop.\n`);
  if (open) {
    const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const browser = spawn(command, [harness.workspaceUrl], { stdio: 'ignore', detached: true });
    browser.on('error', () => process.stderr.write(`Open ${harness.workspaceUrl} in your browser.\n`));
    browser.unref();
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) {
      return;
    }
    stopping = true;
    await harness.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

function workspacePort(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Port must be a whole number between 1 and 65535.');
  }
  return Number(value);
}

function hasPortlessSetup(env: NodeJS.ProcessEnv): Promise<boolean> {
  const directory = env.PORTLESS_STATE_DIR || join(homedir(), '.portless');
  return access(join(directory, 'proxy.port')).then(
    () => true,
    () => false
  );
}

function checkFlags(positionals: string[], values: LaunchValues) {
  if (positionals.length > 1) {
    throw new Error('Pass one development URL. Use --help for usage.');
  }
  if (values['allow-framing'] && !values['same-origin']) {
    throw new Error('--allow-framing requires --same-origin.');
  }
  if (values.portless && values.port !== undefined) {
    throw new Error('--port does not apply to --portless; use --proxy-port to choose the HTTPS proxy port.');
  }
  if (!values.portless && (values.name !== undefined || values['proxy-port'] !== undefined)) {
    throw new Error(`--${values.name !== undefined ? 'name' : 'proxy-port'} requires --portless.`);
  }
}

// Validate the target before starting a server or checking proxy readiness.
async function checkTargetUrl(url: string | undefined, configPath: string) {
  const saved = async () => {
    const text = await readFile(configPath, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') {
        throw new Error('Pass a development URL or use a saved workspace.', { cause: error });
      }
      throw error;
    });
    return JSON.parse(text).url;
  };
  normalizeUrl(url ?? (await saved()));
}

async function launchOnLocalhost(options: HarnessOptions, values: LaunchValues, explicitPort: number | undefined) {
  if (await hasPortlessSetup(process.env)) {
    process.stderr.write(
      'Serving over HTTP. For the previous HTTPS workspace, pass --portless (add --proxy-port 443 if your old URL had no port).\n'
    );
  }
  const harness = await startHarness({
    ...options,
    localhost: true,
    port: explicitPort ?? preferredPort(options.configPath),
    portFallback: explicitPort === undefined
  }).catch((error) => {
    if (error.code === 'EADDRINUSE' && explicitPort !== undefined) {
      throw new Error(
        `Port ${explicitPort} is in use. Choose another with --port, or omit it to pick one automatically.`,
        { cause: error }
      );
    }
    throw error;
  });
  showServer(harness, options.configPath, !values['no-open']);
}

/**
 * Portless runs the workspace as a child process: the parent asks Portless to start
 * this CLI again with UI_HARNESS_PORTLESS_CHILD=1, and the child serves the harness.
 */
async function launchThroughPortless(options: HarnessOptions, values: LaunchValues, cliPath: string) {
  const { workspaceName, portlessConnection, runPortless, requireProxy, selectedProxyPort, waitForRoute } =
    await import('./portless.ts');
  const port = await selectedProxyPort(values['proxy-port']);
  const proxyEnv = { ...process.env, PORTLESS_PORT: String(port) };
  if (!isPortlessChild) {
    const name = workspaceName(options.configPath, values.name);
    await requireProxy(proxyEnv);
    process.exitCode = await runPortless([name, process.execPath, cliPath, ...process.argv.slice(2)], {
      ...proxyEnv,
      UI_HARNESS_PORTLESS_CHILD: '1',
      CI: '1'
    });
    return;
  }
  const harness = await startHarness({ ...options, ...portlessConnection(proxyEnv) });
  // Print the URL only once the proxy serves this workspace at it.
  try {
    await waitForRoute(new URL('api/workspace', `${harness.workspaceUrl.replace(/\/$/, '')}/`).href, port, (body) => {
      try {
        return JSON.parse(body).token === harness.token;
      } catch {
        return false;
      }
    });
  } catch (error) {
    await harness.close();
    throw error;
  }
  showServer(harness, options.configPath, !values['no-open']);
}

export async function launchWorkspace(positionals: string[], values: LaunchValues, cliPath: string): Promise<void> {
  checkFlags(positionals, values);
  const explicitPort = workspacePort(values.port);
  const options: HarnessOptions = {
    url: positionals[0],
    configPath: resolve(values.config || 'ui-harness.config.json'),
    sameOrigin: values['same-origin'],
    allowFraming: values['allow-framing']
  };
  if (!isPortlessChild) {
    await checkTargetUrl(options.url, options.configPath);
  }
  if (values.portless) {
    await launchThroughPortless(options, values, cliPath);
  } else {
    await launchOnLocalhost(options, values, explicitPort);
  }
}
