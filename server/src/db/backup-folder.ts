import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupFiles } from './backup';

/** A backup as a folder on disk, laid out as under its R2 prefix: `manifest.json` and the parts beside it. */
export function folderFiles(dir: string): BackupFiles {
	return {
		read: async name => {
			const file = Bun.file(join(dir, name));
			return (await file.exists()) ? await file.text() : null;
		},
		write: async (name, body) => {
			mkdirSync(dir, { recursive: true });
			await Bun.write(join(dir, name), body);
		},
	};
}
