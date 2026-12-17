import type { Knex } from 'knex';

// The previous API inserts a repayment without these columns and relies on the default.
// Dropping the default makes that insert fail, so this runs only after that API is drained.
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE repayments
      MODIFY fee_paid DECIMAL(18, 2) NOT NULL,
      MODIFY interest_paid DECIMAL(18, 2) NOT NULL,
      MODIFY principal_paid DECIMAL(18, 2) NOT NULL
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE repayments
      MODIFY fee_paid DECIMAL(18, 2) NOT NULL DEFAULT 0,
      MODIFY interest_paid DECIMAL(18, 2) NOT NULL DEFAULT 0,
      MODIFY principal_paid DECIMAL(18, 2) NOT NULL DEFAULT 0
  `);
}
