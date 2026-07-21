import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const patterns = [
  {
    name: 'private key block',
    expression: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    name: 'GitHub credential',
    expression: /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  },
  {
    name: 'AWS access key',
    expression: /(?:AKIA|ASIA)[0-9A-Z]{16}/,
  },
  {
    name: 'OpenAI-style secret key',
    expression: /sk-[A-Za-z0-9_-]{20,}/,
  },
  {
    name: 'Slack credential',
    expression: /xox[baprs]-[A-Za-z0-9-]{10,}/,
  },
  {
    name: 'Render API credential',
    expression: /rnd_[A-Za-z0-9]{20,}/,
  },
  {
    name: 'credential embedded in URL',
    expression: /https?:\/\/[^/@\s]+:[^/@\s]+@/,
  },
  {
    name: 'hard-coded secret assignment',
    expression: /(?:SECRET|TOKEN|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY)\s*[:=]\s*['"][A-Za-z0-9_+/=.-]{12,}['"]/i,
  },
  {
    name: 'high-entropy credential-like literal',
    expression: /['"][A-Za-z0-9_+=-]{48,}['"]/
  },
];

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
}

function isText(value) {
  return !value.includes('\0');
}

const revisions = git('rev-list', '--all').trim().split(/\s+/).filter(Boolean);
const findings = [];
const scanned = new Set();

function scan(contents, revision, file, objectId) {
  if (scanned.has(objectId) || !isText(contents)) return;
  scanned.add(objectId);
  for (const pattern of patterns) {
    if (pattern.expression.test(contents)) findings.push({ revision, file, type: pattern.name });
  }
}

const workingFiles = git('ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean);
for (const file of workingFiles) {
  try {
    scan(readFileSync(file, 'utf8'), 'WORKTREE', file, `worktree:${file}`);
  } catch {
    // Ignore files that disappear during a concurrent checkout.
  }
}

for (const revision of revisions) {
  const files = git('ls-tree', '-r', '--name-only', revision).split('\n').filter(Boolean);
  for (const file of files) {
    const objectId = git('rev-parse', `${revision}:${file}`).trim();
    let contents;
    try {
      contents = git('show', `${revision}:${file}`);
    } catch {
      continue;
    }
    scan(contents, revision.slice(0, 8), file, objectId);
  }
}

if (findings.length) {
  console.error('Potential secrets detected (values intentionally hidden):');
  for (const finding of findings) console.error(`- ${finding.type}: ${finding.revision}:${finding.file}`);
  process.exitCode = 1;
} else {
  console.log(`Secret scan passed: ${scanned.size} worktree/history objects across ${revisions.length} commit(s).`);
}
