import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('loans', (table) => {
    table.boolean('auto_repay_enabled').notNullable().defaultTo(false);
  });

  await knex.schema.createTable('auto_repay_attempts', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.smallint('instalment_number').unsigned().notNullable();
    table.timestamp('scheduled_at', { precision: 3 }).notNullable();
    table.enum('status', ['pending', 'debited', 'settled']).notNullable().defaultTo('pending');
    table.decimal('amount_attempted', 18, 2).notNullable().defaultTo(0);
    table.decimal('amount_collected', 18, 2).notNullable().defaultTo(0);
    table.enum('result', ['collected', 'partial', 'nothing_collected', 'failed']).nullable();
    table.string('reason', 255).nullable();
    table.string('debit_reference', 50).nullable();
    table.timestamp('notified_at', { precision: 3 }).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table
      .timestamp('updated_at', { precision: 3 })
      .notNullable()
      .defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
    table.unique(['loan_id', 'instalment_number', 'scheduled_at'], { indexName: 'uq_auto_repay_slot' });
  });

  await knex.schema.createTable('notifications', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.bigInteger('loan_id').unsigned().nullable().references('id').inTable('loans');
    table.string('title', 120).notNullable();
    table.string('body', 500).notNullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.index(['user_id', 'created_at'], 'idx_notifications_user_created');
  });

  await knex.raw(
    "ALTER TABLE repayments MODIFY source ENUM('manual', 'auto_collect', 'auto_repay') NOT NULL DEFAULT 'manual'",
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw("ALTER TABLE repayments MODIFY source ENUM('manual', 'auto_collect') NOT NULL DEFAULT 'manual'");
  await knex.schema.dropTable('notifications');
  await knex.schema.dropTable('auto_repay_attempts');
  await knex.schema.alterTable('loans', (table) => {
    table.dropColumn('auto_repay_enabled');
  });
}
