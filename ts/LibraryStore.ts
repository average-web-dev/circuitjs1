/*
    Copyright (C) Paul Falstad and Iain Sharp

    This file is part of CircuitJS1.

    CircuitJS1 is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.

    CircuitJS1 is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with CircuitJS1.  If not, see <http://www.gnu.org/licenses/>.
*/
// Where component libraries (see ComponentLibraries) are kept between sessions: IndexedDB,
// since local storage is too small for more than a few of them.

// a library as it's saved
export interface StoredLibrary {
    // the URL it's from, or for one given as a data: URL or a file, "data:" and its name
    id: string;
    // where to look for updates; null if it came from a data: URL or a file
    url: string | null;
    // the name of the file it came from, if it did
    fileName?: string;
    // if url is that of a manifest, where the manifest says the library is
    libraryUrl?: string;
    name: string;
    version: string;
    // the library file
    text: string;
    // when text was loaded (ms since 1970)
    loadedAt: number;
}

export interface LibraryStore {
    all(): Promise<StoredLibrary[]>;
    put(lib: StoredLibrary): Promise<void>;
    delete(id: string): Promise<void>;
}

export class IndexedDBLibraryStore implements LibraryStore {
    private static readonly DB = "circuitjs-libraries";
    private static readonly STORE = "libraries";
    private db: Promise<IDBDatabase> | null = null;

    private open(): Promise<IDBDatabase> {
        this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(IndexedDBLibraryStore.DB, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(IndexedDBLibraryStore.STORE, { keyPath: "id" });
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        // try again next time if it couldn't be opened
        this.db.catch(() => { this.db = null; });
        return this.db;
    }

    // run a request, and wait until what it did is saved
    private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
        const db = await this.open();
        return new Promise<T>((resolve, reject) => {
            const tx = db.transaction(IndexedDBLibraryStore.STORE, mode);
            const req = fn(tx.objectStore(IndexedDBLibraryStore.STORE));
            tx.oncomplete = () => resolve(req.result);
            tx.onerror = tx.onabort = () => reject(tx.error);
        });
    }

    async all(): Promise<StoredLibrary[]> {
        const libs = await this.run<StoredLibrary[]>("readonly", s => s.getAll());
        // in the order they were added or updated, so the same library wins if two have a
        // model of the same name
        return libs.sort((a, b) => a.loadedAt - b.loadedAt);
    }

    async put(lib: StoredLibrary): Promise<void> { await this.run("readwrite", s => s.put(lib)); }
    async delete(id: string): Promise<void> { await this.run("readwrite", s => s.delete(id)); }
}
