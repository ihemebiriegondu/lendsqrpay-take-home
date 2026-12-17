import path from 'node:path';
import type { Knex } from 'knex';
import { db } from './knex';
import { createMigrationSource } from './migration-source';
import { logger } from '../lib/logger';

const migrationsDir = path.join(__dirname, 'migrations');

function loadMigration(file: string): Promise<Knex.Migration> {
  return Promise.resolve(require(file) as Knex.Migration);
}

function migrationConfigFor(includeContract: boolean) {
  return {
    migrationSource: createMigrationSource(migrationsDir, loadMigration, { includeContract }),
    tableName: 'knex_migrations',
  };
}

const migrationConfig = migrationConfigFor(false);

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'latest';

  if (command === 'latest') {
    const [batch, applied] = await db.migrate.latest(migrationConfig);
    logger.info({ batch, applied }, 'migrations applied');
  } else if (command === 'contract') {
    const [batch, applied] = await db.migrate.latest(migrationConfigFor(true));
    logger.info({ batch, applied }, 'contract migrations applied');
  } else if (command === 'rollback') {
    const [batch, rolledBack] = await db.migrate.rollback(migrationConfigFor(true));
    logger.info({ batch, rolledBack }, 'migrations rolled back');
  } else if (command === 'status') {
    const [completed, pending] = await db.migrate.list(migrationConfig);
    logger.info({ completed: completed.length, pending: pending.length }, 'migration status');
  } else {
    throw new Error(`Unknown migrate command: ${command}`);
  }
}

if (require.main === module) {
  main()
    .catch((error) => {
      logger.error({ err: error }, 'migration failed');
      process.exitCode = 1;
    })
    .finally(() => db.destroy());
}

export { migrationConfig };
