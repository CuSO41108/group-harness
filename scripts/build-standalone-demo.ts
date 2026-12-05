import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { createRuntime } from '../src/core/runtime.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';

// Each directory belongs to this invocation. Remove individual generated files.
async function clean(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await clean(path);
    else await unlink(path);
  }
  await rmdir(directory);
}

export async function generateSeed() {
  const directory = await mkdtemp(join(tmpdir(), 'harness-standalone-'));
  try {
    const runtime = await createRuntime({
      databasePath: join(directory, 'workspace.db'), traceRoot: join(directory, 'traces'),
      system: 'harness_v2', chat: new OfflineChat(), embedding: new OfflineEmbedding(), env: {},
    });
    try {
      const { store, retrieval } = runtime;
      const projects = store.projects();
      const scopes = projects.map(project => project.project_id);
      return {
        users: store.users(), projects, aliases: retrieval.aliases, documents: store.documents(),
        units: store.units(scopes, true), proposals: store.proposals(scopes),
        projectTopics: Object.fromEntries(projects.filter(project => project.discoverable).map(project => [
          project.project_id, store.db.prepare('SELECT topic_key FROM project_topics WHERE project_id = ? ORDER BY topic_key')
            .all(project.project_id).map(row => String(row.topic_key)),
        ])),
      };
    } finally {
      await runtime.close();
    }
  } finally {
    await clean(directory);
  }
}

async function main() {
  await mkdir('.tmp', { recursive: true });
  const directory = await mkdtemp(resolve('.tmp/standalone-dist-'));
  try {
    const seedPath = join(directory, 'standalone-seed.json');
    const outDir = join(directory, 'standalone-dist');
    await writeFile(seedPath, JSON.stringify(await generateSeed()));
    const seed = await readFile(seedPath, 'utf8');
    const result = await build({
      configFile: 'src/web/vite.standalone.config.ts',
      define: { __STANDALONE_SEED__: seed },
      build: { outDir },
    });
    if (!('output' in result)) throw new Error('Expected one standalone bundle');
    const scripts = result.output.filter(asset => asset.type === 'chunk');
    const styles = result.output.filter(asset => asset.fileName.endsWith('.css'));
    const script = scripts[0];
    const style = styles[0];
    if (!script || !style || result.output.length !== 3 || scripts.length !== 1 || styles.length !== 1 ||
        script.imports.length || script.dynamicImports.length || !result.output.some(asset => asset.fileName === 'index.html')) {
      throw new Error('Expected one HTML entry, one self-contained script and one stylesheet');
    }
    const [template, builtCss, builtScript] = await Promise.all([
      readFile('src/web/index.html', 'utf8'), readFile(join(outDir, style.fileName), 'utf8'),
      readFile(join(outDir, script.fileName), 'utf8'),
    ]);
    const css = builtCss.replace(/<\/style/gi, '<\\/style');
    const js = builtScript.replace(/<\/script/gi, '<\\/script');
    const html = template.replace('</head>', () => `  <style>${css}</style>\n  </head>`)
      .replace(/<script type="module"[^>]*><\/script>/, () => `<script>${js}</script>`);
    await mkdir('dist/standalone', { recursive: true });
    await writeFile('dist/standalone/demo.html', html);
    console.log(`dist/standalone/demo.html (${Buffer.byteLength(html)} bytes)`);
  } finally {
    await clean(directory);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
