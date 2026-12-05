import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { backup } from 'node:sqlite';
import { createRuntime, type Runtime } from '../core/runtime.js';
import { loadWorkspace, parseSource, sourceFiles, Storage } from '../core/storage.js';
import { OfflineChat, OfflineEmbedding } from '../eval/offline.js';
import { readScopes, userFor } from '../core/acl.js';

export class RuntimeManager {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly sessions = new Map<string, { userId: string; scopes: string[] }>();
  constructor(private runtime: Runtime, readonly offline: boolean,
    private readonly restore?: (current: Runtime) => Promise<Runtime>, private readonly closeSeed?: () => void) {}

  use<T>(action: (runtime: Runtime) => T | Promise<T>) {
    const result = this.tail.then(() => action(this.runtime));
    this.tail = result.catch(() => undefined);
    return result;
  }
  openSession(userId: string) {
    const id = this.runtime.harness.newSession(userId);
    this.sessions.set(id, { userId, scopes: readScopes(userFor(this.runtime.store, userId)) });
    return id;
  }
  ownsSession(userId: string, id: string) {
    const session = this.sessions.get(id);
    if (!session || session.userId !== userId) return false;
    const scopes = readScopes(userFor(this.runtime.store, userId));
    if (session.scopes.some(scope => !scopes.includes(scope))) this.runtime.harness.newSession(userId, id);
    session.scopes = scopes;
    return true;
  }
  async reset() {
    if (!this.restore) throw new Error('Reset unavailable');
    this.runtime = await this.restore(this.runtime);
    this.sessions.clear();
  }
  close() { return this.use(async runtime => { try { await runtime.close(); } finally { this.closeSeed?.(); } }); }
}

export const databaseOriginKey = 'server:database-origin';

export async function loadRuntimeManager(env: NodeJS.ProcessEnv = process.env, databaseDirectory = resolve('data/workspaces')) {
  const offline = env.HARNESS_OFFLINE === 'true';
  const origin = offline ? 'offline' : 'online';
  const configured = env.DATABASE_PATH ?? resolve(databaseDirectory, offline ? 'mvp_core.offline.db' : 'mvp_core.db');
  const databasePath = configured === ':memory:' ? configured : resolve(configured);
  const sidecar = databasePath + '.seed.db';
  const canonicalPath = (file: string): string => existsSync(file) ? realpathSync(file) :
    resolve(canonicalPath(dirname(file)), basename(file));
  if (databasePath !== ':memory:') for (const path of [databasePath, sidecar]) {
    const target = canonicalPath(path).toLowerCase();
    for (const protectedRoot of ['data/workspaces/mvp_core', 'traces/milestone3']) {
      const within = relative(canonicalPath(resolve(protectedRoot)).toLowerCase(), target);
      if (within === '' || (!within.startsWith('..') && !isAbsolute(within)))
        throw new Error('DATABASE_PATH overlaps immutable inputs');
    }
  }
  const autoSeed = resolve('traces/milestone3/v2.2-three-way/prepared.db');
  const seedPath = env.SEED_DB_PATH ?? (!offline && existsSync(autoSeed) ? autoSeed : undefined);
  const traceRoot = resolve('traces/server');
  const opts = { databasePath, traceRoot, system: 'harness_v2' as const, mode: 'development' as const, env,
    ...(offline ? { chat: new OfflineChat(), embedding: new OfflineEmbedding() } : {}) };
  const initial = new Storage('mvp_core', ':memory:');
  let runtime: Runtime | undefined;
  let upgradeSidecar = false;
  const checkOrigin = (source: Storage, role: 'live' | 'seed') => {
    const stamp = source.cacheGet(databaseOriginKey);
    // Older local demo databases lack a stamp. Offline extraction wrote canonical keys as titles.
    const legacyOffline = stamp === undefined && source.units(source.projects().map(project => project.project_id), true)
      .some(unit => unit.title === unit.topic_key);
    const stored = stamp ?? (legacyOffline ? 'offline' : undefined);
    if ((!offline && stored === 'offline') || (role === 'live' && stored === 'online' && offline) ||
      (stored !== undefined && stored !== 'offline' && stored !== 'online'))
      throw new Error(`Incompatible ${role} database origin: expected ${origin}`);
  };
  const readSeed = (path: string) => {
    const source = new Storage('mvp_core', resolve(path), true);
    try {
      checkOrigin(source, 'seed');
      if (path === sidecar) upgradeSidecar = source.cacheGet(databaseOriginKey) !== origin;
      const root = resolve('data/workspaces/mvp_core');
      const { config } = loadWorkspace(root);
      if (source.proposals(config.projects.map(project => project.project_id)).length ||
          config.projects.some(project => source.getProject(project.project_id)?.owner_id !== project.owner_id) ||
          config.users.some(user => !source.getUser(user.user_id)) ||
          sourceFiles(root).map(parseSource).some(doc => !source.ingested(doc.doc_id, doc.doc_version)) ||
          source.documents().length !== sourceFiles(root).length ||
          source.documents().some(doc => doc.doc_version !== 1)) throw new Error('Incompatible or non-pristine seed database');
      source.copyInto(initial);
    } finally { source.close(); }
  };
  try {
    const persistent = databasePath !== ':memory:';
    const liveExists = persistent && existsSync(databasePath);
    const replaceSeed = !liveExists && !!env.SEED_DB_PATH;
    if (liveExists) {
      const live = new Storage('mvp_core', databasePath, true);
      try { checkOrigin(live, 'live'); } finally { live.close(); }
    }
    if (persistent && replaceSeed && canonicalPath(resolve(env.SEED_DB_PATH!)) === canonicalPath(sidecar))
      throw new Error('SEED_DB_PATH must differ from the sidecar destination');
    if (persistent && existsSync(sidecar) && !replaceSeed) readSeed(sidecar);
    else if (seedPath) readSeed(seedPath);
    else if (persistent && existsSync(databasePath)) readSeed(databasePath);
    else {
      const seed = await createRuntime({ ...opts, databasePath: ':memory:' });
      try { seed.store.copyInto(initial); } finally { await seed.close(); }
    }
    initial.cachePut(databaseOriginKey, 'metadata', origin);
    const open = async (seed?: Storage) => {
      const opened = await createRuntime({ ...opts, ...(seed ? { initialState: seed } : {}) });
      try {
        if (persistent) opened.store.db.exec('PRAGMA journal_mode=WAL');
        opened.store.cachePut(databaseOriginKey, 'metadata', origin);
        return opened;
      } catch (error) { await opened.close(); throw error; }
    };
    runtime = await open(liveExists ? undefined : initial);
    if (persistent && (replaceSeed || upgradeSidecar || !existsSync(sidecar))) await backup(initial.db, sidecar);
    return new RuntimeManager(runtime, offline, async current => {
      if (!persistent) {
        const next = await open(initial);
        await current.close();
        return next;
      }
      await current.closedLoop.drain();
      await backup(initial.db, databasePath);
      await current.close();
      return await open();
    }, () => initial.close());
  } catch (error) {
    await runtime?.close(); initial.close(); throw error;
  }
}
