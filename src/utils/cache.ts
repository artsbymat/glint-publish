interface CacheEntry {
	mtime: number;
	size: number;
	sha: string;
}

const DB_NAME = "glint-publish-hash-cache";
const STORE = "blobs";
const MEMO_LIMIT = 50_000;

export class HashCache {
	private dbPromise: Promise<IDBDatabase | null> | null = null;
	private disabled = false;
	private readonly memo = new Map<string, CacheEntry>();

	constructor(private readonly scope: string) {}

	async get(path: string, mtime: number, size: number): Promise<string | null> {
		const key = this.key(path);
		const cached = this.memo.get(key);
		if (cached && cached.mtime === mtime && cached.size === size) return cached.sha;
		const [sha] = await this.getMany([{ path, mtime, size }]);
		return sha ?? null;
	}

	async getMany(lookups: readonly { path: string; mtime: number; size: number }[]): Promise<(string | null)[]> {
		const results: (string | null)[] = Array.from({ length: lookups.length }, () => null);
		const pending: number[] = [];
		for (let index = 0; index < lookups.length; index += 1) {
			const lookup = lookups[index];
			if (!lookup) continue;
			const cached = this.memo.get(this.key(lookup.path));
			if (cached && cached.mtime === lookup.mtime && cached.size === lookup.size) {
				results[index] = cached.sha;
			} else {
				pending.push(index);
			}
		}
		if (pending.length === 0) return results;
		const db = await this.open();
		if (!db) return results;
		try {
			await new Promise<void>((resolve) => {
				const transaction = db.transaction(STORE, "readonly");
				const store = transaction.objectStore(STORE);
				for (const index of pending) {
					const lookup = lookups[index];
					if (!lookup) continue;
					const request = store.get(this.key(lookup.path));
					request.onsuccess = () => {
						const entry = request.result as CacheEntry | undefined;
						if (!entry || entry.mtime !== lookup.mtime || entry.size !== lookup.size) return;
						results[index] = entry.sha;
						this.remember(this.key(lookup.path), entry);
					};
				}
				transaction.oncomplete = () => resolve();
				transaction.onerror = () => resolve();
				transaction.onabort = () => resolve();
			});
		} catch {
			return results;
		}
		return results;
	}

	async setMany(entries: readonly { path: string; mtime: number; size: number; sha: string }[]): Promise<void> {
		if (entries.length === 0) return;
		for (const { path, mtime, size, sha } of entries) this.remember(this.key(path), { mtime, size, sha });
		const db = await this.open();
		if (!db) return;
		try {
			const store = db.transaction(STORE, "readwrite").objectStore(STORE);
			for (const { path, mtime, size, sha } of entries) store.put({ mtime, size, sha }, this.key(path));
		} catch {
			// Keep the in-memory entry if IndexedDB is unavailable.
		}
	}

	private remember(key: string, entry: CacheEntry): void {
		if (this.memo.size >= MEMO_LIMIT && !this.memo.has(key)) this.memo.clear();
		this.memo.set(key, entry);
	}

	private key(path: string): string {
		return `${this.scope}\u0000${path}`;
	}

	private open(): Promise<IDBDatabase | null> {
		if (this.disabled) return Promise.resolve(null);
		if (this.dbPromise) return this.dbPromise;
		this.dbPromise = new Promise((resolve) => {
			try {
				const request = indexedDB.open(DB_NAME, 1);
				request.onupgradeneeded = () => {
					const db = request.result;
					if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
				};
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => {
					this.disabled = true;
					resolve(null);
				};
			} catch {
				this.disabled = true;
				resolve(null);
			}
		});
		return this.dbPromise;
	}
}
