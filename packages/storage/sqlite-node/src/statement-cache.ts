const MAX_CACHED_STATEMENTS = 64;

export class StatementCache<TStatement extends object> {
  private readonly statements = new Map<string, TStatement>();

  get(sql: string, prepare: () => TStatement): TStatement {
    const cached = this.statements.get(sql);
    if (cached !== undefined) {
      this.statements.delete(sql);
      this.statements.set(sql, cached);
      return cached;
    }
    const statement = prepare();
    // Placeholder-count queries create distinct SQL, so cap retained native statements.
    if (this.statements.size >= MAX_CACHED_STATEMENTS) {
      const oldest = this.statements.keys().next();
      if (!oldest.done) this.statements.delete(oldest.value);
    }
    this.statements.set(sql, statement);
    return statement;
  }

  clear(): void {
    this.statements.clear();
  }
}
