import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('idempotency_claims', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('user_id').unsigned().notNullable();
    table.string('idempotency_key', 100).notNullable();
    table.string('request_hash', 64).notNullable();
    table.timestamp('claimed_at', { precision: 3 }).notNullable();
    table.unique(['user_id', 'idempotency_key'], { indexName: 'uq_idempotency_claim' });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('idempotency_claims');
}
