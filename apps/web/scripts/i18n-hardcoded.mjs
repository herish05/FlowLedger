// Lists English text written straight into a screen instead of going through t().
// The admin app stays in English on purpose. Usage: node scripts/i18n-hardcoded.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const root = new URL('../src', import.meta.url).pathname;
const ATTRS = new Set(['label', 'title', 'placeholder', 'hint', 'description', 'aria-label', 'alt', 'message', 'subtitle', 'text', 'action', 'confirmLabel']);
const word = /[A-Za-z]{3,}/;
const files = readdirSync(root, { recursive: true })
  .filter((f) => f.endsWith('.tsx') && !/(^|\/)admin(\/|\.)|admin-/.test(f))
  .map((f) => join(root, f));
let count = 0;
for (const file of files) {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const report = (node, text) => {
    const clean = text.replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').trim();
    if (!word.test(clean) || /^(FlowLedger|TrustScore|GSTIN|UPI|SMS|CSV|WhatsApp)$/.test(clean)) return;
    count++;
    console.log(`${relative(root, file)}:${src.getLineAndCharacterOfPosition(node.getStart()).line + 1}\t${clean}`);
  };
  // Text that can reach the screen from an expression: 'a', cond ? 'a' : 'b', x ?? 'a', `a ${b}`
  const fromExpr = (e) => {
    if (!e) return;
    if (ts.isStringLiteralLike(e)) report(e, e.text);
    else if (ts.isTemplateExpression(e)) report(e, [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join('…'));
    else if (ts.isConditionalExpression(e)) { fromExpr(e.whenTrue); fromExpr(e.whenFalse); }
    else if (ts.isParenthesizedExpression(e)) fromExpr(e.expression);
    else if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.PlusToken].includes(e.operatorToken.kind)) {
      if (e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) fromExpr(e.left);
      fromExpr(e.right);
    }
  };
  const visit = (n) => {
    if (ts.isJsxText(n)) report(n, n.text);
    else if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent)) fromExpr(n.expression);
    else if (ts.isJsxAttribute(n) && ATTRS.has(n.name.getText())) {
      if (n.initializer && ts.isStringLiteral(n.initializer)) report(n, n.initializer.text);
      else if (n.initializer && ts.isJsxExpression(n.initializer)) fromExpr(n.initializer.expression);
    } else if (ts.isCallExpression(n) && /^toast(\.\w+)?$|^setError$/.test(n.expression.getText())) n.arguments.forEach(fromExpr);
    ts.forEachChild(n, visit);
  };
  visit(src);
}
console.log(`${count} hard-coded`);
process.exitCode = count ? 1 : 0;
