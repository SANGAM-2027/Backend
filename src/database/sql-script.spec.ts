import { describe, expect, it } from 'vitest';
import { splitSqlStatements } from './sql-script.js';

describe('splitSqlStatements', () => {
  it('keeps semicolons inside dollar-quoted function bodies', () => {
    const sql = `
      CREATE FUNCTION demo()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $fn$
      BEGIN
        IF NEW.status = 'closed' THEN
          RAISE EXCEPTION 'closed';
        END IF;
        RETURN NEW;
      END;
      $fn$;

      CREATE TABLE widgets (id uuid PRIMARY KEY);
    `;

    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('RAISE EXCEPTION');
    expect(statements[0]).toContain('END;');
    expect(statements[1]).toBe('CREATE TABLE widgets (id uuid PRIMARY KEY)');
  });

  it('does not split on semicolons inside comments or quotes', () => {
    const sql = `
      -- comment; still a comment
      CREATE TABLE notes (label text); /* block; comment */
      INSERT INTO notes (label) VALUES ('keep; this');
    `;

    expect(splitSqlStatements(sql)).toEqual([
      '-- comment; still a comment\n      CREATE TABLE notes (label text)',
      "/* block; comment */\n      INSERT INTO notes (label) VALUES ('keep; this')",
    ]);
  });

  it('rejects an unterminated dollar quote', () => {
    expect(() => splitSqlStatements('CREATE FUNCTION demo() AS $fn$ BEGIN END;')).toThrow(
      /dollar quote/,
    );
  });
});
