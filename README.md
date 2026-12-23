# TypePHP (.tphp) for VS Code

Syntax highlighting, structural linting, and LSP autocompletion (including generics) for [TypePHP (`.tphp`)](https://github.com/rcalicdan/lang) files.

## Features

- Full `.tphp` TextMate syntax highlighting (generics, bounds, shapes, arrow callables, `mutates`, `out`, `type` / `import type`, PHP 8.4 hooks, PHP 8.5 `|>`)
- Powered by `tphp lsp` (from `typephp/lang`) + `phpantom_lsp` (auto-downloaded on first use)
- Generic member completion (`$box->get()->`), completion inside `<...>`, hover, and go-to-definition across `.tphp` and `.php` files
- Instant red squiggles for `.tphp` structural errors, PHP syntax errors, and missing/unknown arguments; yellow squiggles for undefined variables, functions, classes, and members (zero static type-inference false positives)

## Requirements

- PHP 8.3+
- `typephp/lang` installed in your project (`composer require typephp/lang`) or globally via `tphp`

## Settings

- `typephp.lsp.enabled` — Enable/disable the `.tphp` language server (default: `true`)
- `typephp.lsp.phpPath` — Path to PHP executable (default: `php`)
- `typephp.lsp.tphpPath` — Explicit path to `tphp` CLI (auto-discovers `bin/tphp`, `vendor/bin/tphp`, `~/.local/bin/tphp`)
- `typephp.lsp.backendPath` — Optional explicit path to `phpantom_lsp`
- `typephp.lsp.autoDownloadBackend` — Auto-download `phpantom_lsp` if not installed locally (default: `true`)
