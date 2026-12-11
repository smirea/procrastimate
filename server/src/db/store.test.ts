import { expect, test } from 'bun:test';
import type { SqlDriver } from 'sync-engine/core';
import { bunDatabase, bunStore } from './bun-store';
import { openCentral, openStore } from './store';

const counting = (driver: SqlDriver) => {
	const statements: string[] = [];
	const counted: SqlDriver = {
		exec: (sql, params) => {
			statements.push(sql);
			return driver.exec(sql, params);
		},
		transaction: fn => driver.transaction(fn),
	};
	return { counted, statements };
};

test('a woken node object skips migrations without querying sqlite_master while the schema is unchanged, and runs them when it changed', () => {
	const store = bunStore(':memory:', 'owner');
	const reopened = counting(store.driver);
	openStore({ db: store.db, driver: reopened.counted }, 'owner');
	const ddl = (statements: string[]) => statements.filter(sql => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
	expect(ddl(reopened.statements)).toEqual([]);
	expect(reopened.statements.some(sql => /sqlite_master/i.test(sql))).toBe(false);

	store.driver.exec("UPDATE _meta SET value = 'an older schema' WHERE key = 'server_schema'");
	const changed = counting(store.driver);
	openStore({ db: store.db, driver: changed.counted }, 'owner');
	expect(ddl(changed.statements).some(sql => sql.includes('"log"'))).toBe(true);
	const again = counting(store.driver);
	openStore({ db: store.db, driver: again.counted }, 'owner');
	expect(ddl(again.statements)).toEqual([]);
});

test('a woken central object skips migrations without querying sqlite_master while the schema is unchanged, and runs them when it changed', () => {
	const central = openCentral(bunDatabase(':memory:'));
	const reopened = counting(central.driver);
	openCentral({ db: central.db, driver: reopened.counted });
	const ddl = (statements: string[]) => statements.filter(sql => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
	expect(ddl(reopened.statements)).toEqual([]);
	expect(reopened.statements.some(sql => /sqlite_master/i.test(sql))).toBe(false);

	central.driver.exec("UPDATE _meta SET value = 'an older schema' WHERE key = 'central_schema'");
	const changed = counting(central.driver);
	openCentral({ db: central.db, driver: changed.counted });
	expect(ddl(changed.statements).some(sql => sql.includes('"nodes"'))).toBe(true);
	const again = counting(central.driver);
	openCentral({ db: central.db, driver: again.counted });
	expect(ddl(again.statements)).toEqual([]);
});
