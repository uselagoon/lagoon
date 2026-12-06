const crypto = require('crypto');

const BATCH_SIZE = 100;

const backfillWebhookTokens = async (knex, tableName) => {
    let lastId = 0;
    for (;;) {
        const rows = await knex(tableName)
            .select('id')
            .whereNull('webhook_token')
            .andWhere('id', '>', lastId)
            .orderBy('id', 'asc')
            .limit(BATCH_SIZE);
        if (rows.length === 0) {
            break;
        }
        await knex.transaction(async (trx) => {
            for (const row of rows) {
                await trx(tableName)
                    .where('id', row.id)
                    .update({ webhook_token: crypto.randomBytes(32).toString('hex') });
            }
        });
        lastId = rows[rows.length - 1].id;
    }
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function(knex) {
    if (!(await knex.schema.hasColumn('project', 'webhook_token'))) {
        await knex.schema.alterTable('project', (table) => {
            table.string('webhook_token');
        });
    }
    if (!(await knex.schema.hasColumn('organization', 'webhook_token'))) {
        await knex.schema.alterTable('organization', (table) => {
            table.string('webhook_token');
        });
    }

    await backfillWebhookTokens(knex, 'project');
    await backfillWebhookTokens(knex, 'organization');
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function(knex) {
    return knex.schema
    .alterTable('project', (table) => {
        table.dropColumn('webhook_token');
    })
    .alterTable('organization', (table) => {
        table.dropColumn('webhook_token');
    });
};
