/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function(knex) {
    return knex.schema
    .alterTable('openshift', (table) => {
        table.boolean('ssh_core_enabled').notNullable().defaultTo(1);
    })
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function(knex) {
    return knex.schema
    .alterTable('openshift', (table) => {
        table.dropColumn('ssh_core_enabled');
    })
};
