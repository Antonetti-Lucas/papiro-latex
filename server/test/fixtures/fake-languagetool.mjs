// A stand-in for LanguageTool's HTTP server, so the tests need neither Java nor the real thing.
// Flags "tets", "teh" and "th" as misspellings, "This are"/"are" as grammar and "very" as style.
import http from 'node:http';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const SPELLING = ['tets', 'teh', 'th'];

function matchesIn(text) {
  const found = [];
  const add = (pattern, length, message, rule, replacements = []) => {
    for (const m of text.matchAll(pattern)) {
      found.push({ message, offset: m.index, length: length ?? m[0].length, replacements: replacements.map((value) => ({ value })), rule });
    }
  };
  for (const word of SPELLING) {
    add(new RegExp(`\\b${word}\\b`, 'gi'), word.length, 'Possible spelling mistake found.', {
      id: 'MORFOLOGIK_RULE_EN_US', description: 'Spelling', issueType: 'misspelling', category: { id: 'TYPOS' },
    }, ['test']);
  }
  add(/\bare\b/g, 3, 'Agreement problem.', { id: 'AGREEMENT', description: 'Agreement', issueType: 'grammar', category: { id: 'GRAMMAR' } }, ['is']);
  add(/\bvery\b/g, 4, 'Consider a stronger word.', { id: 'EN_WEAK_WORD', description: 'Weak word', issueType: 'style', category: { id: 'STYLE' } });
  return found;
}

http
  .createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v2/languages') return response.end('[]');
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const params = new URLSearchParams(body);
      // The language and level are echoed so tests can see what was asked.
      response.end(JSON.stringify({ language: params.get('language'), level: params.get('level'), matches: matchesIn(params.get('text') ?? '') }));
    });
  })
  .listen(port, '127.0.0.1');
