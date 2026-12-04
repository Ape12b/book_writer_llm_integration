import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '../../packages/storage/src/store';
import { retargetProject, type LastByRoom } from '../../packages/domain/src/routes';
import { seedBloodforgerProject } from './bloodforger-project';

function fingerprintExisting(store: ReturnType<typeof openStore>, ids: string[]) {
  return createHash('sha256').update(JSON.stringify(ids.map(id => ({
    project: store.projects.get(id),
    documents: store.documents.listByProject(id),
    lore: store.lore.list(id)
  })))).digest('hex');
}

/** One-off local data installation, using the same repositories as the application. */
export async function installBloodforger({ dataDir, source, allowCreate = false, select = false }: {
  dataDir: string; source: Parameters<typeof seedBloodforgerProject>[1]; allowCreate?: boolean; select?: boolean;
}) {
  const directory = resolve(dataDir), catalog = join(directory, 'catalog.sqlite');
  const existed = existsSync(catalog);
  if (!existed && !allowCreate) throw new Error('No existing app catalog at --data-dir. Use --allow-create only for a new rehearsal profile.');
  const store = openStore(directory);
  let backupFile: string | null = null;
  try {
    const oldIds = store.projects.list({ includeArchived: true }).map(project => project.id);
    const before = fingerprintExisting(store, oldIds);
    if (existed) {
      const backups = join(directory, 'backups'); mkdirSync(backups, { recursive: true });
      backupFile = join(backups, `before-bloodforger-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
      store.db.exec(`VACUUM INTO '${backupFile.replace(/'/g, "''")}'`);
    }
    const report = await seedBloodforgerProject(store, source);
    if (fingerprintExisting(store, oldIds) !== before) throw new Error('Existing project content changed unexpectedly. The pre-install catalog snapshot is preserved.');
    if (select) {
      const navigation = store.settings.getWorkspace('nav') ?? {};
      store.settings.setWorkspace('nav', { ...navigation, lastByRoom: retargetProject((navigation.lastByRoom ?? {}) as LastByRoom, report.projectId) });
      store.settings.set('nav.activeProjectId', report.projectId);
    }
    const integrity = store.db.prepare('PRAGMA quick_check').get();
    const foreignKeyProblems = store.db.prepare('PRAGMA foreign_key_check').all();
    if (Object.values(integrity ?? {})[0] !== 'ok' || foreignKeyProblems.length) throw new Error('Catalog integrity verification failed. The pre-install snapshot is preserved.');
    return { ...report, backupFile, existingProjectsUnchanged: true, catalogIntegrity: 'ok', selected: select };
  } finally { store.close(); }
}
