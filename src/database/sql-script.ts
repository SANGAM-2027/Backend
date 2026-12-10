/** Split a migration script into statements a parameterized query can run one at a time. */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let index = 0;
  let dollarTag: string | null = null;

  while (index < sql.length) {
    const character = sql[index];

    if (dollarTag) {
      if (sql.startsWith(dollarTag, index)) {
        current += dollarTag;
        index += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += character;
      index += 1;
      continue;
    }

    if (character === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index);
      const chunk = end === -1 ? sql.slice(index) : sql.slice(index, end + 1);
      current += chunk;
      index += chunk.length;
      continue;
    }

    if (character === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end === -1) {
        throw new Error('Unterminated block comment in migration SQL.');
      }
      const chunk = sql.slice(index, end + 2);
      current += chunk;
      index += chunk.length;
      continue;
    }

    if (character === "'" || character === '"') {
      const quote = character;
      current += quote;
      index += 1;
      let closed = false;
      while (index < sql.length) {
        current += sql[index];
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            current += sql[index + 1];
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) {
        throw new Error('Unterminated quoted literal in migration SQL.');
      }
      continue;
    }

    if (character === '$') {
      const match = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(index));
      if (match?.[0]) {
        dollarTag = match[0];
        current += dollarTag;
        index += dollarTag.length;
        continue;
      }
    }

    if (character === ';') {
      pushStatement(statements, current);
      current = '';
      index += 1;
      continue;
    }

    current += character;
    index += 1;
  }

  if (dollarTag) {
    throw new Error('Unterminated dollar quote in migration SQL.');
  }
  pushStatement(statements, current);
  return statements;
}

function pushStatement(statements: string[], raw: string): void {
  const statement = raw.trim();
  if (!statement) return;
  const withoutComments = statement
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '')
    .trim();
  if (withoutComments) statements.push(statement);
}
