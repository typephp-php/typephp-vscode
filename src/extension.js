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

/** @type {vscode.FileSystemWatcher[]} */
let fileWatchers = [];

const LSP_BOOTSTRAP_CODE =
  'require $argv[1]; exit(\\TypePHP\\Lang\\Internal\\Cli\\CommandRunner::run(array_slice($argv, 2)));';

/**
 * Checks whether an executable name is available on PATH.
 *
 * @param {string} binName
 * @returns {boolean}
 */
function isOnPath(binName) {
  const pathEnv = process.env.PATH || '';
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : [''];

  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    for (const ext of exts) {
      const candidate = path.join(dir, binName.endsWith(ext) ? binName : binName + ext);
      if (fs.existsSync(candidate)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Resolves the PHP binary path, falling back to common GUI-missed locations on macOS/Linux.
 *
 * @param {string} configuredPhp
 * @returns {string}
 */
function resolvePhpPath(configuredPhp) {
  const phpPath = (configuredPhp || 'php').trim() || 'php';
  if (phpPath !== 'php' || isOnPath('php')) {
    return phpPath;
  }

  const candidates =
    process.platform === 'darwin'
      ? [
          '/opt/homebrew/bin/php',
          '/usr/local/bin/php',
          path.join(os.homedir(), 'Library', 'Application Support', 'Herd', 'bin', 'php'),
        ]
      : process.platform === 'linux'
        ? ['/usr/bin/php', '/usr/local/bin/php']
        : [];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return phpPath;
}

/**
 * Resolves the best workspace root for multi-root and single-root workspaces.
 *
 * @returns {string | undefined}
 */
function resolveWorkspaceRoot() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return undefined;
  }

  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor && activeEditor.document.languageId === 'tphp') {
    const activeFolder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri);
    if (activeFolder) {
      return activeFolder.uri.fsPath;
    }
  }

  for (const folder of folders) {
    const root = folder.uri.fsPath;
    if (
      fs.existsSync(path.join(root, 'bin', 'tphp')) ||
      fs.existsSync(path.join(root, 'vendor', 'typephp', 'lang')) ||
      fs.existsSync(path.join(root, 'typephp.php'))
    ) {
      return root;
    }
  }

  return folders[0].uri.fsPath;
}

/**
 * Resolves global `tphp` shim candidates matching `ShimInstaller`.
 *
 * @returns {string[]}
 */
function globalShimCandidates() {
  const home = os.homedir();
  const candidates = [];

  if (process.platform === 'win32' && process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'Composer', 'vendor', 'bin', 'tphp'));
  }

  candidates.push(
    path.join(home, '.local', 'bin', 'tphp'),
    path.join(home, '.config', 'composer', 'vendor', 'bin', 'tphp'),
    path.join(home, '.composer', 'vendor', 'bin', 'tphp')
  );

  return candidates;
}

/**
 * Resolves how to invoke `tphp lsp` for the active workspace.
 *
 * @param {string | undefined} workspaceRoot
 * @returns {{ command: string, args: string[], cwd: string | undefined }}
 */
function resolveServerCommand(workspaceRoot) {
  const cfg = vscode.workspace.getConfiguration('typephp.lsp');
  const phpPath = resolvePhpPath(cfg.get('phpPath', 'php'));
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

  // 5. Global shim fallbacks
  for (const shim of globalShimCandidates()) {
    if (fs.existsSync(shim)) {
      return {
        command: phpPath,
        args: [shim, 'lsp', ...extraArgs],
        cwd: workspaceRoot,
      };
    }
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

function disposeFileWatchers() {
  for (const watcher of fileWatchers) {
    watcher.dispose();
  }
  fileWatchers = [];
}

async function startClient() {
  const cfg = vscode.workspace.getConfiguration('typephp.lsp');
  if (!cfg.get('enabled', true)) {
    return;
  }

  const workspaceRoot = resolveWorkspaceRoot();
  const resolved = resolveServerCommand(workspaceRoot);

  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('TypePHP Language Server');
  }

  outputChannel.appendLine(
    `[typephp] Starting LSP: ${resolved.command} ${resolved.args.join(' ')}` +
      (resolved.cwd ? ` (cwd: ${resolved.cwd})` : '')
  );

  disposeFileWatchers();
  fileWatchers = [
    vscode.workspace.createFileSystemWatcher('**/*.tphp'),
    vscode.workspace.createFileSystemWatcher('**/*.php'),
    vscode.workspace.createFileSystemWatcher('**/composer.{json,lock}'),
  ];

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
    synchronize: {
      fileEvents: fileWatchers,
    },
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
        const resolvedLens = await next(codeLens, token);
        if (!resolvedLens || !resolvedLens.command || !resolvedLens.command.command) {
          return undefined;
        }
        return hydrateCodeLens(resolvedLens);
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
    disposeFileWatchers();
    outputChannel.appendLine(
      `[typephp] Failed to start language server: ${err && err.message ? err.message : String(err)}`
    );
    vscode.window.showErrorMessage(
      'TypePHP Language Server failed to start. Check "TypePHP Language Server" in the Output panel.'
    );
  }
}

async function stopClient() {
  disposeFileWatchers();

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
