import {
  AiaoRx,
  Entity,
  EntityBase,
  NetworkOfflineError,
  PropertyType,
  SyncType,
  isNetworkError,
  type IRepository,
  type RuleGroup
} from '@aiao/rx';
import { AiaoRxAdapterHttp, HttpResponseError, type HttpHandlers } from '@aiao/rx-adapter-http';
import type { AiaoRxAdapterSqlite, SqliteOptions } from '@aiao/rx-adapter-sqlite-wasm';
import { aiaoRxPluginHistory } from '@aiao/rx-plugin-history';
import { aiaoRxPluginQueryCache } from '@aiao/rx-plugin-querycache';
import { aiaoRxPluginSync } from '@aiao/rx-plugin-sync';
import { checkOPFSAvailable } from '@aiao/utils';
import { Subject, catchError, concat, map, of, switchMap, take, type Observable } from 'rxjs';

import {
  RemoteFolderError,
  problemOf,
  type RemoteFolderAccess,
  type RemoteFolderProblem
} from './remote-folder-client';
import { MAX_STORED_FILE, readEntry, type RemoteBlocked, type RemoteEntry } from './remote-folder-protocol';

/*
 * 远程文件夹的本地缓存（ADESK-US-223，设计稿第 5 节）。打开一个文件夹就是一次 QueryCache 查询：
 * 先取每个条目的标识和更新时刻，和本地比对，只取新增和变化的条目，并删掉远程已经没有的。
 * 只读不写：写操作直接调用网关接口，成功后让查询重新比对。
 *
 * 本模块静态导入整套同步插件，调用方一律 `await import()`，不进首屏。
 */

const LOCAL = 'sqlite-wasm';
const REMOTE = 'http';
const NAMESPACE = 'remotefolder';
const ENTRY = 'RemoteFolderEntry';

@Entity({
  name: ENTRY,
  tableName: 'remote_folder_entry',
  namespace: NAMESPACE,
  properties: [
    { name: 'share', type: PropertyType.string, required: true },
    { name: 'parent', type: PropertyType.string, required: true },
    { name: 'name', type: PropertyType.string, required: true },
    { name: 'path', type: PropertyType.string, required: true },
    { name: 'kind', type: PropertyType.string, required: true },
    { name: 'size', type: PropertyType.number, required: true },
    { name: 'modified', type: PropertyType.number, required: true },
    { name: 'version', type: PropertyType.string, required: true },
    { name: 'link', type: PropertyType.boolean, required: true },
    { name: 'blocked', type: PropertyType.string, nullable: true }
  ],
  indexes: [{ name: 'remote_folder_entry_parent', properties: ['share', 'parent'] }]
})
class RemoteFolderEntry extends EntityBase implements RemoteEntry {
  declare share: string;
  declare parent: string;
  declare name: string;
  declare path: string;
  declare kind: RemoteEntry['kind'];
  declare size: number;
  declare modified: number;
  declare version: string;
  declare link: boolean;
  declare blocked: RemoteBlocked | null;
}

/** 查询条件只有「某个共享的某个文件夹」一种，别的都不发给网关。 */
function folderOf(where: RuleGroup<unknown>): { share: string; parent: string } {
  const found: Record<string, unknown> = {};
  for (const rule of where.rules)
    if ('field' in rule && rule.operator === '=') found[String(rule.field)] = 'value' in rule ? rule.value : undefined;
  const { share, parent } = found;
  if (typeof share !== 'string' || typeof parent !== 'string') throw new Error('Expected one shared folder.');
  return { share, parent };
}

const invalid = () => new Error('The gateway returned an invalid shared folder response.');

const HANDLERS: HttpHandlers = {
  onFetchMetadata: {
    request: ({ where, limit, pageToken }) => ({
      url: 'metadata',
      method: 'POST',
      body: { ...folderOf(where), limit, ...(pageToken !== undefined && { after: pageToken }) }
    }),
    parse(body) {
      const { rows, next } = body as { rows?: unknown; next?: unknown };
      if (!Array.isArray(rows) || (next !== undefined && typeof next !== 'string')) throw invalid();
      return { rows, nextPageToken: next };
    }
  },
  onFindByIds: {
    request: ({ ids }) => ({ url: 'by-ids', method: 'POST', body: { ids } }),
    parse(body) {
      const { entries } = body as { entries?: unknown };
      if (!Array.isArray(entries)) throw invalid();
      /* 本地表要求有创建时刻；远程没有这一项，用更新时刻占位，界面不显示它。 */
      return entries.map(value => {
        const entry = readEntry(value) ?? raise(invalid());
        return { ...entry, createdAt: entry.updatedAt };
      });
    }
  }
};

function raise(error: Error): never {
  throw error;
}

/**
 * 看过或编辑过的文件内容的索引，内容本身在 {@link RemoteFolderBodies}。`pending` 是断线时保存、还没传到远程的，
 * `conflict` 是远程已经变了、等用户决定的；这两种不会被清掉。`version` 是内容所基于的远程版本，空串表示远程还没有这个文件。
 */
@Entity({
  name: 'RemoteFolderContent',
  tableName: 'remote_folder_content',
  namespace: NAMESPACE,
  properties: [
    { name: 'share', type: PropertyType.string, required: true },
    { name: 'path', type: PropertyType.string, required: true },
    { name: 'version', type: PropertyType.string, required: true },
    { name: 'state', type: PropertyType.string, required: true },
    { name: 'body', type: PropertyType.string, required: true },
    { name: 'size', type: PropertyType.number, required: true },
    { name: 'usedAt', type: PropertyType.number, required: true }
  ],
  indexes: [{ name: 'remote_folder_content_path', properties: ['share', 'path'], unique: true }],
  sync: { type: SyncType.None, local: { adapter: LOCAL } }
})
class RemoteFolderContent extends EntityBase {
  declare share: string;
  declare path: string;
  declare version: string;
  declare state: RemoteContentState;
  declare body: string;
  declare size: number;
  declare usedAt: number;
}

export type RemoteContentState = 'cached' | 'pending' | 'conflict';

export interface StoredContent {
  /** 每存一次都不同，用来认出「还是我存的那一份」。 */
  readonly id: string;
  readonly share: string;
  readonly path: string;
  /** 内容所基于的远程版本；`null` 表示远程还没有这个文件。 */
  readonly version: string | null;
  readonly state: RemoteContentState;
  readonly data: Blob;
}

/** `find` 必须给上限；实际数量由网关决定，不在这里截断。 */
const MAX_ENTRIES = Number.MAX_SAFE_INTEGER;
const MiB = 1024 * 1024;
const MAX_STORED = 256 * MiB;

/**
 * 内容放在浏览器的文件存储（OPFS）里：SQLite 存 15 MB 要好几秒，文件存储不到 0.1 秒，读出来也不占网页内存。
 * 浏览器不提供它时（隐私窗口）不留内容，断线后就看不了、也不能离线保存。
 */
class RemoteFolderBodies {
  get available(): boolean {
    return this.directory !== null;
  }

  private constructor(private readonly directory: FileSystemDirectoryHandle | null) {}

  static async open(name: string): Promise<RemoteFolderBodies> {
    if (!(await checkOPFSAvailable())) return new RemoteFolderBodies(null);
    const root = await navigator.storage.getDirectory();
    return new RemoteFolderBodies(await root.getDirectoryHandle(name, { create: true }));
  }

  async read(id: string): Promise<Blob | null> {
    try {
      return (await (await this.directory?.getFileHandle(id))?.getFile()) ?? null;
    } catch {
      return null;
    }
  }

  async write(data: Blob): Promise<string> {
    if (!this.directory) throw new RemoteFolderError('unavailable');
    const id = crypto.randomUUID();
    const writable = await (await this.directory.getFileHandle(id, { create: true })).createWritable();
    await data.stream().pipeTo(writable);
    return id;
  }

  async stage(): Promise<StagedFile | null> {
    if (!this.directory) return null;
    const id = crypto.randomUUID();
    const handle = await this.directory.getFileHandle(id, { create: true });
    return { into: await handle.createWritable(), file: () => handle.getFile(), remove: () => this.remove(id) };
  }

  async remove(id: string): Promise<void> {
    await this.directory?.removeEntry(id).catch(() => undefined);
  }

  /** 写到一半就关掉页面时，内容没有对应的索引；打开时清掉。 */
  async clean(known: ReadonlySet<string>): Promise<void> {
    if (!this.directory) return;
    for await (const id of this.directory.keys()) if (!known.has(id)) await this.remove(id);
  }
}

/** 收到一半的下载。没有登记进缓存，忘了删也会在下次打开时清掉。 */
export interface StagedFile {
  readonly into: WritableStream<Uint8Array<ArrayBuffer>>;
  file(): Promise<Blob>;
  remove(): Promise<void>;
}

export interface RemoteFolderStoreOptions extends RemoteFolderAccess {
  readonly databaseName: string;
  readonly sqlite: () => Promise<{ adapter: typeof AiaoRxAdapterSqlite; options: SqliteOptions }>;
}

/** 一层文件夹的内容，或者为什么读不到。断线时给出上次的内容，从没看过的才是 `offline`。 */
export type RemoteFolderView = { readonly entries: readonly RemoteEntry[] } | { readonly problem: RemoteFolderProblem };

export interface RemoteFolderStore {
  /** 远程或本地变化后自动更新；读取失败后，下次 {@link RemoteFolderStore.invalidate} 会重试。 */
  folder(share: string, path: string): Observable<RemoteFolderView>;
  /** 远程变了：正在看的文件夹重新比对，其余的下次打开时比对。 */
  invalidate(): void;
  content(share: string, path: string): Promise<StoredContent | null>;
  /** 留一份内容，返回它的标识；`cached` 的总量有上限，满了先清最久没用的。存不下时返回 `null`。 */
  keep(content: Omit<StoredContent, 'id'>): Promise<string | null>;
  forget(share: string, path: string): Promise<void>;
  /** 给浏览器下载用的临时文件；浏览器没有文件存储时返回 `null`。 */
  stage(): Promise<StagedFile | null>;
  /** 清掉一个共享的全部缓存，包括还没传出去的内容；不给共享时全部清掉。 */
  clear(share?: string): Promise<void>;
  /** 还没传到远程的内容。 */
  unsent(): Promise<readonly StoredContent[]>;
  close(): Promise<void>;
}

const ALL = { combinator: 'and' as const, rules: [] };
const shareWhere = (share: string) => ({
  combinator: 'and' as const,
  rules: [{ field: 'share' as const, operator: '=' as const, value: share }]
});
const folderWhere = (share: string, parent: string) => ({
  combinator: 'and' as const,
  rules: [
    { field: 'share' as const, operator: '=' as const, value: share },
    { field: 'parent' as const, operator: '=' as const, value: parent }
  ]
});
const contentWhere = (share: string, path: string) => ({
  combinator: 'and' as const,
  rules: [
    { field: 'share' as const, operator: '=' as const, value: share },
    { field: 'path' as const, operator: '=' as const, value: path }
  ]
});
const stateWhere = (states: readonly RemoteContentState[]) => ({
  combinator: 'or' as const,
  rules: states.map(value => ({ field: 'state' as const, operator: '=' as const, value }))
});

function describe(error: unknown): RemoteFolderProblem {
  if (!(error instanceof HttpResponseError)) return isNetworkError(error) ? 'offline' : 'unavailable';
  let body: unknown;
  try {
    body = JSON.parse(error.body ?? 'null');
  } catch {
    // 网关之外的东西回应了，按状态码算。
  }
  return problemOf(error.status, body);
}

export async function openRemoteFolderStore({
  databaseName,
  origin,
  headers,
  sqlite
}: RemoteFolderStoreOptions): Promise<RemoteFolderStore> {
  const rx = new AiaoRx({
    dbName: databaseName,
    entities: [RemoteFolderEntry, RemoteFolderContent],
    sync: { type: SyncType.QueryCache, local: { adapter: LOCAL }, remote: { adapter: REMOTE } }
  });
  rx.use(aiaoRxPluginHistory);
  rx.use(aiaoRxPluginSync);
  rx.use(aiaoRxPluginQueryCache);
  rx.adapter(LOCAL, async db => {
    const { adapter, options } = await sqlite();
    return new adapter(db, options);
  });
  rx.adapter(
    REMOTE,
    db =>
      new AiaoRxAdapterHttp(db, {
        baseUrl: `${origin}/files/v1`,
        handlers: HANDLERS,
        auth: () => headers() ?? raise(new NetworkOfflineError(new Error('The gateway is not connected.'))),
        pageSize: 10_000,
        idChunkSize: 1000
      })
  );
  rx.init();
  const local = await rx.connect(LOCAL);
  await rx.connect(REMOTE);

  const changed = new Subject<void>();
  /* 活查询出错后就不再更新，这里等下一次变化重新查。 */
  /* 每台电脑各有一个库，用的是同一个实体类，所以要指明查的是哪个库。 */
  const listed = rx.entityManager.getRepository(RemoteFolderEntry);
  const watch = (share: string, path: string): Observable<RemoteFolderView> =>
    listed.find({ where: folderWhere(share, path), limit: MAX_ENTRIES, offlineFallback: true }).pipe(
      map((entries): RemoteFolderView => ({ entries })),
      catchError((error: unknown) =>
        concat(
          of<RemoteFolderView>({ problem: describe(error) }),
          changed.pipe(
            take(1),
            switchMap(() => watch(share, path))
          )
        )
      )
    );

  /* 内容只在本机用，不记变更历史。几个标签页共用一份，先写内容再改索引的过程不能交错。 */
  const bodies = await RemoteFolderBodies.open(`${databaseName}-content`);
  const contents = <T>(work: (rows: IRepository<typeof RemoteFolderContent>) => Promise<T>): Promise<T> =>
    navigator.locks.request(`${databaseName}-content`, () =>
      local.transaction(executor => work(executor.getRepository(RemoteFolderContent)), false)
    ) as Promise<T>;
  const read = async (row: RemoteFolderContent | undefined): Promise<StoredContent | null> => {
    const data = row && (await bodies.read(row.body));
    if (!data) return null;
    const { share, path, version, state, body } = row;
    return { id: body, share, path, version: version || null, state, data };
  };
  await contents(async rows =>
    bodies.clean(new Set((await rows.find({ where: ALL, limit: MAX_ENTRIES })).map(row => row.body)))
  );

  const forget = async (where: RuleGroup<RemoteFolderContent>): Promise<void> => {
    const unused = await contents(async rows => {
      const found = await rows.find({ where, limit: MAX_ENTRIES });
      for (const row of found) await rows.remove(row);
      return found.map(row => row.body);
    });
    for (const body of unused) await bodies.remove(body);
  };

  return {
    folder: watch,
    invalidate() {
      rx.invalidateRemoteEntity(ENTRY, NAMESPACE);
      changed.next();
    },
    content: (share, path) =>
      contents(async rows => {
        const [row] = await rows.find({ where: contentWhere(share, path), limit: 1 });
        if (row) await rows.update(row, { usedAt: Date.now() });
        return read(row);
      }),
    async keep({ share, path, version, state, data }) {
      if (!bodies.available || data.size > MAX_STORED_FILE) return null;
      const { body, dropped } = await contents(async rows => {
        const body = await bodies.write(data);
        const values = { version: version ?? '', state, body, size: data.size, usedAt: Date.now() };
        const dropped: string[] = [];
        const [row] = await rows.find({ where: contentWhere(share, path), limit: 1 });
        if (row) {
          dropped.push(row.body);
          await rows.update(row, values);
        } else await rows.create(rx.entityManager.instantiate(RemoteFolderContent, { share, path, ...values }));
        const cached = await rows.find({ where: stateWhere(['cached']), limit: MAX_ENTRIES });
        let total = cached.reduce((sum, item) => sum + item.size, 0);
        for (const item of cached.sort((a, b) => a.usedAt - b.usedAt)) {
          if (total <= MAX_STORED) break;
          total -= item.size;
          dropped.push(item.body);
          await rows.remove(item);
        }
        return { body, dropped };
      });
      for (const unused of dropped) await bodies.remove(unused);
      return body;
    },
    forget: (share, path) => forget(contentWhere(share, path)),
    stage: () => bodies.stage(),
    async clear(share) {
      await forget(share === undefined ? ALL : shareWhere(share));
      await local.transaction(async executor => {
        const rows = executor.getRepository(RemoteFolderEntry);
        const where = share === undefined ? ALL : shareWhere(share);
        for (const row of await rows.find({ where, limit: MAX_ENTRIES })) await rows.remove(row);
      }, false);
    },
    unsent: () =>
      contents(async rows => {
        const found = await rows.find({ where: stateWhere(['pending', 'conflict']), limit: MAX_ENTRIES });
        return (await Promise.all(found.map(read))).filter(content => content !== null);
      }),
    close: () => rx.destroy()
  };
}
