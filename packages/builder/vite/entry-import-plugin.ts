import path from 'node:path';
import type { Plugin } from 'vite';
import { isAbsoluteish, toPosix, withoutQuery } from '../shared/path';

const ENTRY_TOKEN = 'godot-angular-entry:';

const TOKEN_RE = /(['"])godot-angular-entry:([^"']+)\1/g;

/** 入口产物的相对路径 = 入口名 + `.mjs`，由 `output.entryFileNames = "[name].mjs"` 定死。 */
const entryOut = (name: string): string => `${toPosix(name)}.mjs`;

/** 文件路径归一：去查询串、分隔符统一成 `/`，Windows 上不区分大小写。 */
function normalizeFile(p: string): string {
  const posix = toPosix(withoutQuery(p));
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}


export function entryImportLockPlugin(
  entries: Record<string, string>,
  log?: (msg: string) => void,
): Plugin {
  const byFile = new Map<string, string>();
  for (const [name, file] of Object.entries(entries)) {
    if (isAbsoluteish(file)) byFile.set(normalizeFile(file), name);
  }

  const announced = new Set<string>();
  const announce = (name: string): void => {
    if (!log || announced.has(name)) return;
    announced.add(name);
    log(`入口导入锁定：import "${name}" → ${name}.mjs（不进共享 chunk）`);
  };

  return {
    name: 'godot-angular-entry-import-lock',
    enforce: 'pre',

    async resolveId(source, importer) {
      if (!importer || source.startsWith(ENTRY_TOKEN)) return null;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved || (typeof resolved === 'object' && resolved.external)) return null;
      const name = byFile.get(normalizeFile(resolved.id));
      if (!name || byFile.get(normalizeFile(importer)) === name) return null;
      announce(name);
      return { id: ENTRY_TOKEN + name, external: true };
    },

    generateBundle(_info, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk' || !item.code?.includes(ENTRY_TOKEN)) continue;
        const base = path.posix.dirname(fileName);
        item.code = item.code.replace(TOKEN_RE, (_full, quote: string, name: string) => {
          let rel = path.posix.relative(base, entryOut(name));
          if (!rel.startsWith('.')) rel = `./${rel}`;
          return `${quote}${rel}${quote}`;
        });
      }
    },
  };
}
