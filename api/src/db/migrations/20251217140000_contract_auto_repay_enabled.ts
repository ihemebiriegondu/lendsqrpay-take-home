import type { Knex } from 'knex';

// The previous API inserts a loan without this column and relies on the default.
// Dropping the default makes that insert fail, so this runs only after that API is drained.
export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE loans MODIFY auto_repay_enabled TINYINT(1) NOT NULL');
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE loans MODIFY auto_repay_enabled TINYINT(1) NOT NULL DEFAULT 0');
}
