import { readdirSync, readFileSync } from "fs";
import path from "path";

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

/**
 * Lists secret-looking environment variables whose value is inside a built file.
 * @returns {{name: string, file: string}[]} names only, never values
 */
export function findLeaks(dir, env) {
  // Shorter values would match ordinary code.
  const secrets = Object.entries(env).filter(([name, value]) => SECRET_NAME.test(name) && value.length >= 12);
  if (!secrets.length) return [];
  const leaks = [];
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.(m?js|cjs|css|html|json|map|svg|txt)$/.test(file)) continue;
    const text = readFileSync(path.join(dir, file), "utf8");
    for (const [name, value] of secrets) {
      // JSON escapes backslashes and quotes, so look for that form too.
      if (text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1))) leaks.push({ name, file });
    }
  }
  return leaks;
}
