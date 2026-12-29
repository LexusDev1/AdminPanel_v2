declare module "better-sqlite3" {
    interface BetterSqliteStatement {
        run(...params: unknown[]): {
            changes: number;
            lastInsertRowid: number | bigint;
        };
        get(...params: unknown[]): Record<string, unknown> | undefined;
        all(...params: unknown[]): Record<string, unknown>[];
    }
    class BetterSqlite3 {
        constructor(filename: string, options?: Record<string, unknown>);
        pragma(source: string, options?: Record<string, unknown>): unknown;
        exec(source: string): this;
        prepare(source: string): BetterSqliteStatement;
        transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
        close(): this;
    }
    export = BetterSqlite3;
}

declare module "node:sqlite" {
    interface NodeSqliteStatement {
        run(...params: unknown[]): {
            changes: number;
            lastInsertRowid: number | bigint;
        };
        get(...params: unknown[]): Record<string, unknown> | undefined;
        all(...params: unknown[]): Record<string, unknown>[];
    }
    export class DatabaseSync {
        constructor(
            location: string,
            options?: { readOnly?: boolean; open?: boolean },
        );
        exec(sql: string): void;
        prepare(sql: string): NodeSqliteStatement;
        close(): void;
    }
}
