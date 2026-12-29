import { MoraDbError, TAURI_TX_READ_UNSUPPORTED } from '@mora/core/db';
import { describe, expect, it } from 'vitest';
import { TauriDbExecutor, type TauriDbInvoker } from './tauriDbExecutor.ts';

describe('TauriDbExecutor', () => {
  it('buffers writeTransaction into a single atomicBatch IPC and rejects transaction()', async () => {
    const batchCalls: Array<{ target: string; count: number }> = [];
    const fakeInvoker: TauriDbInvoker = {
      async query() {
        return [{ id: 1, bin: { __mora_blob_b64__: 'AQID' } }];
      },
      async execute() {
        return { changes: 1, lastInsertRowId: 1 };
      },
      async atomicBatch(target, stmts) {
        batchCalls.push({ target, count: stmts.length });
        return stmts.map(() => ({ changes: 1, lastInsertRowId: 1 }));
      },
      async getDataVersion() {
        return 7;
      },
    };

    const userDb = new TauriDbExecutor('user', fakeInvoker);
    const wordsDb = new TauriDbExecutor('words', fakeInvoker);

    // Decodes blob columns returned from Rust IPC
    const row = await userDb.queryOne<{ id: number; bin: Uint8Array }>('SELECT 1;');
    expect(row?.bin).toBeInstanceOf(Uint8Array);
    expect(Array.from(row?.bin ?? [])).toEqual([1, 2, 3]);

    // writeTransaction must submit all statements in a single atomicBatch IPC call
    await userDb.writeTransaction(async (tx) => {
      await tx.execute('INSERT INTO t VALUES (?);', ['a']);
      await tx.execute('INSERT INTO t VALUES (?);', ['b']);
    });
    expect(batchCalls).toEqual([{ target: 'user', count: 2 }]);

    // transaction() MUST reject with TAURI_TX_READ_UNSUPPORTED per Contract C2
    await expect(userDb.transaction(async () => 'nope')).rejects.toMatchObject({
      code: TAURI_TX_READ_UNSUPPORTED,
    });

    // words.db MUST reject writes with READONLY_TARGET and return data_version 0
    await expect(wordsDb.execute('DELETE FROM words;')).rejects.toBeInstanceOf(MoraDbError);
    expect(await wordsDb.getDataVersion()).toBe(0);
    expect(await userDb.getDataVersion()).toBe(7);
  });
});
