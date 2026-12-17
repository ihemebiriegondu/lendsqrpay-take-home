import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('late_fee_accruals', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.smallint('instalment_number').unsigned().notNullable();
    table.date('accrued_on').notNullable();
    table.decimal('unpaid_principal', 18, 2).notNullable();
    table.decimal('daily_rate', 8, 6).notNullable();
    table.decimal('fee_amount', 18, 2).notNullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.unique(['loan_id', 'instalment_number', 'accrued_on'], { indexName: 'uq_late_fee_day' });
  });

  await knex.schema.alterTable('repayments', (table) => {
    table.decimal('fee_paid', 18, 2).notNullable().defaultTo(0);
    table.decimal('interest_paid', 18, 2).notNullable().defaultTo(0);
    table.decimal('principal_paid', 18, 2).notNullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('repayments', (table) => {
    table.dropColumn('fee_paid');
    table.dropColumn('interest_paid');
    table.dropColumn('principal_paid');
  });
  await knex.schema.dropTable('late_fee_accruals');
}
