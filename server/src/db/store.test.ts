import { expect, test } from 'bun:test';
import type { SqlDriver } from 'sync-engine/core';
import { bunStore } from './bun-store';
import { openStore } from './store';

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

test('a woken object skips both migrations while the schema is unchanged, and runs them when it changed', () => {
	const store = bunStore(':memory:', 'owner');
	const reopened = counting(store.driver);
	openStore({ db: store.db, driver: reopened.counted }, 'owner');
	const ddl = (statements: string[]) => statements.filter(sql => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
	expect(ddl(reopened.statements)).toEqual([]);

	store.driver.exec("UPDATE _meta SET value = 'an older schema' WHERE key = 'server_schema'");
	const changed = counting(store.driver);
	openStore({ db: store.db, driver: changed.counted }, 'owner');
	expect(ddl(changed.statements).some(sql => sql.includes('"log"'))).toBe(true);
	const again = counting(store.driver);
	openStore({ db: store.db, driver: again.counted }, 'owner');
	expect(ddl(again.statements)).toEqual([]);
});
