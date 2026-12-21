'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { LanguageClient } = require('vscode-languageclient/node');

/** @type {LanguageClient | undefined} */
let client;

/** @type {vscode.OutputChannel | undefined} */
let outputChannel;

const LSP_BOOTSTRAP_CODE =
  'require $argv[1]; exit(\\TypePHP\\Lang\\Internal\\Cli\\CommandRunner::run(array_slice($argv, 2)));';

/**
 * Resolves how to invoke `tphp lsp` for the active workspace.
 *
 * @param {string | undefined} workspaceRoot
 * @returns {{ command: string, args: string[], cwd: string | undefined }}
 */
function resolveServerCommand(workspaceRoot) {
  const cfg = vscode.workspace.getConfiguration('typephp.lsp');
  const phpPath = (cfg.get('phpPath', 'php') || 'php').trim();
  const explicitTphp = (cfg.get('tphpPath', '') || '').trim();
  const explicitBackend = (cfg.get('backendPath', '') || '').trim();
  const autoDownload = cfg.get('autoDownloadBackend', true);

  const extraArgs = [];
  if (explicitBackend !== '') {
    extraArgs.push(`--backend=${explicitBackend}`);
  }
  if (!autoDownload) {
    extraArgs.push('--no-auto-install');
  }

  // 1. Explicit user override
  if (explicitTphp !== '' && fs.existsSync(explicitTphp)) {
    const lower = explicitTphp.toLowerCase();
    if (lower.endsWith('.bat') || lower.endsWith('.cmd')) {
      return {
        command: explicitTphp,
        args: ['lsp', ...extraArgs],
        cwd: workspaceRoot,
      };
    }

    return {
      command: phpPath,
      args: [explicitTphp, 'lsp', ...extraArgs],
      cwd: workspaceRoot,
    };
  }

  if (workspaceRoot) {
    // 2. Project-local bin/tphp (e.g. developing typephp/lang itself or custom wrapper)
    const localBin = path.join(workspaceRoot, 'bin', 'tphp');
    if (fs.existsSync(localBin)) {
      return {
        command: phpPath,
        args: [localBin, 'lsp', ...extraArgs],
        cwd: workspaceRoot,
      };
    }

    // 3. Composer-installed typephp/lang launched via `php -r` so Windows does not lock vendor/bin/tphp
    const vendorAutoload = path.join(workspaceRoot, 'vendor', 'autoload.php');
    const vendorRunner = path.join(
      workspaceRoot,
      'vendor',
      'typephp',
      'lang',
      'src',
      'Internal',
      'Cli',
      'CommandRunner.php'
    );
    if (fs.existsSync(vendorAutoload) && fs.existsSync(vendorRunner)) {
      return {
        command: phpPath,
        args: ['-r', LSP_BOOTSTRAP_CODE, '--', vendorAutoload, 'lsp', ...extraArgs],
        cwd: workspaceRoot,
      };
    }

    // 4. Fallback to vendor/bin/tphp if vendor layout differs
    const vendorBin = path.join(workspaceRoot, 'vendor', 'bin', 'tphp');
    if (fs.existsSync(vendorBin)) {
      return {
        command: phpPath,
        args: [vendorBin, 'lsp', ...extraArgs],
        cwd: workspaceRoot,
      };
    }
  }

  // 5. Global shim fallback
  const homeShim = path.join(os.homedir(), '.local', 'bin', 'tphp');
  if (fs.existsSync(homeShim)) {
    return {
      command: phpPath,
      args: [homeShim, 'lsp', ...extraArgs],
      cwd: workspaceRoot,
    };
  }

  return {
    command: 'tphp',
    args: ['lsp', ...extraArgs],
    cwd: workspaceRoot,
  };
}

function toVscodeUri(raw) {
  if (raw instanceof vscode.Uri) {
    return raw;
  }
  if (typeof raw === 'string') {
    return vscode.Uri.parse(raw);
  }
  if (raw && typeof raw === 'object' && typeof raw.external === 'string') {
    return vscode.Uri.parse(raw.external);
  }
  if (raw && typeof raw === 'object' && typeof raw.path === 'string') {
    return vscode.Uri.from(raw);
  }
  return raw;
}

function toVscodePosition(raw) {
  if (raw instanceof vscode.Position) {
    return raw;
  }
  if (raw && typeof raw.line === 'number' && typeof raw.character === 'number') {
    return new vscode.Position(raw.line, raw.character);
  }
  return raw;
}

function toVscodeLocation(raw) {
  if (!raw || raw instanceof vscode.Location) {
    return raw;
  }
  const uri = toVscodeUri(raw.uri);
  const start = raw.range && raw.range.start;
  const end = raw.range && raw.range.end;
  if (uri instanceof vscode.Uri && start && end) {
    return new vscode.Location(
      uri,
      new vscode.Range(start.line, start.character, end.line, end.character)
    );
  }
  return raw;
}

function hydrateCodeLens(lens) {
  if (!lens || !lens.command || !lens.command.command) {
    return lens;
  }
  if (
    lens.command.command === 'editor.action.showReferences' &&
    Array.isArray(lens.command.arguments) &&
    lens.command.arguments.length >= 2
  ) {
    const [rawUri, rawPos, rawLocs] = lens.command.arguments;
    const uri = toVscodeUri(rawUri);
    const pos = toVscodePosition(rawPos);
    const locs = Array.isArray(rawLocs) ? rawLocs.map(toVscodeLocation) : [];
    lens.command.arguments = [uri, pos, locs];
  }
  return lens;
}

async function startClient() {
  const cfg = vscode.workspace.getConfiguration('typephp.lsp');
  if (!cfg.get('enabled', true)) {
    return;
  }

  const workspaceFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  const workspaceRoot = workspaceFolder ? workspaceFolder.uri.fsPath : undefined;
  const resolved = resolveServerCommand(workspaceRoot);

  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('TypePHP Language Server');
  }

  outputChannel.appendLine(
    `[typephp] Starting LSP: ${resolved.command} ${resolved.args.join(' ')}` +
      (resolved.cwd ? ` (cwd: ${resolved.cwd})` : '')
  );

  const serverOptions = {
    command: resolved.command,
    args: resolved.args,
    options: resolved.cwd ? { cwd: resolved.cwd } : undefined,
  };

  const clientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'tphp' },
      { scheme: 'untitled', language: 'tphp' },
    ],
    outputChannel,
    traceOutputChannel: outputChannel,
    middleware: {
      async provideCodeLenses(document, token, next) {
        const lenses = await next(document, token);
        if (!Array.isArray(lenses)) {
          return lenses;
        }
        return lenses
          .filter((lens) => lens && !(lens.command && !lens.command.command))
          .map(hydrateCodeLens);
      },
      async resolveCodeLens(codeLens, token, next) {
        const resolved = await next(codeLens, token);
        if (!resolved || !resolved.command || !resolved.command.command) {
          return undefined;
        }
        return hydrateCodeLens(resolved);
      },
    },
  };

  client = new LanguageClient(
    'typephp',
    'TypePHP Language Server',
    serverOptions,
    clientOptions
  );

  try {
    await client.start();
  } catch (err) {
    outputChannel.appendLine(
      `[typephp] Failed to start language server: ${err && err.message ? err.message : String(err)}`
    );
    vscode.window.showErrorMessage(
      'TypePHP Language Server failed to start. Check "TypePHP Language Server" in the Output panel.'
    );
  }
}

async function stopClient() {
  if (!client) {
    return;
  }

  const active = client;
  client = undefined;
  await active.stop();
}

/**
 * @param {vscode.ExtensionContext} context
 */
async function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('typephp.restartServer', async () => {
      if (outputChannel) {
        outputChannel.appendLine('[typephp] Restarting language server...');
      }
      await stopClient();
      await startClient();
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (event.affectsConfiguration('typephp.lsp')) {
        await stopClient();
        await startClient();
      }
    })
  );

  await startClient();
}

async function deactivate() {
  await stopClient();
  if (outputChannel) {
    outputChannel.dispose();
    outputChannel = undefined;
  }
}

module.exports = {
  activate,
  deactivate,
};
