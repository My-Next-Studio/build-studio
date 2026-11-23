'use strict';

// Make a project's `.claude/skills/` visible to Codex, which does not read it.
//
// Build Studio installs its workflow skills (draft_prd, create_story, …) into
// `.claude/skills/`, which only Claude Code loads. Codex reads a project's
// skills from `.agents/skills/` (and `.codex/skills/`), found from the working
// directory up to the repository root. Without them, a Codex session lists none
// of the project's skills: `$draft_prd` and the `/skills` picker cannot offer
// it, and the agent knows it only from the copy agent-skills.js pastes into
// the opening prompt (launch-studio LS-277, 2026-11-23: "Unrecognized command
// '/draft_prd'"; Codex's own list held 75 skills, none of them the project's).
//
// So each skill gets a link, `.agents/skills/<name>` → `../../.claude/skills/<name>`.
// The links are per machine and never committed: each is listed in the
// repository's `.git/info/exclude`, so git status stays clean and a merge is
// never refused over them. A skill the project keeps in `.agents/skills/`
// itself is left alone, and a link of ours whose skill was removed is removed
// with it. The prompt inlining stays as it is, for worktrees without links and
// CLIs that read neither folder.

const path = require('path');
const { execFileSync } = require('child_process');

const LINKS_DIR = path.join('.agents', 'skills');
const EXCLUDE_HEADER = '# Build Studio: per-machine links from .agents/skills to .claude/skills (lib/agent-skill-links.js)';

/** The relative target a link of ours points at. */
function linkTarget(name) {
  return path.join('..', '..', '.claude', 'skills', name);
}

function isOurLink(fs, file, name) {
  try {
    return fs.lstatSync(file).isSymbolicLink() && fs.readlinkSync(file) === linkTarget(name);
  } catch (_) {
    return false;
  }
}

/** The repository's info/exclude, shared by every worktree; null outside git. */
function excludeFile(root) {
  try {
    const rel = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return path.resolve(root, rel);
  } catch (_) {
    return null;
  }
}

/** Add `/.agents/skills/<name>` lines the exclude file lacks. */
function excludeLinks(fs, file, names) {
  if (!file || !names.length) return;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { /* not there yet */ }
  const have = new Set(text.split('\n').map((l) => l.trim()));
  const lines = names.map((n) => `/${LINKS_DIR.split(path.sep).join('/')}/${n}`).filter((l) => !have.has(l));
  if (!lines.length) return;
  const head = have.has(EXCLUDE_HEADER) ? [] : [EXCLUDE_HEADER];
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${sep}${[...head, ...lines].join('\n')}\n`);
}

/**
 * Link every skill in `<root>/.claude/skills/` from `<root>/.agents/skills/`.
 * Idempotent and cheap: run it at server start and before a launch.
 *
 * @param {string} root  a checkout: the project root or a worktree
 * @param {object} [opts]
 * @param {object} [opts.fs]  injectable for tests
 * @param {Function} [opts.excludePath]  root → exclude file path (tests)
 * @returns {{ linked: string[], kept: string[], removed: string[] }}
 */
function syncAgentSkillLinks(root, { fs = require('fs'), excludePath = excludeFile } = {}) {
  const result = { linked: [], kept: [], removed: [] };
  const src = path.join(root, '.claude', 'skills');
  const dst = path.join(root, LINKS_DIR);
  let skills = [];
  try {
    skills = fs.readdirSync(src, { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(path.join(src, e.name, 'SKILL.md')))
      .map((e) => e.name);
  } catch (_) { /* no .claude/skills */ }

  for (const name of skills) {
    const link = path.join(dst, name);
    if (isOurLink(fs, link, name)) { result.kept.push(name); continue; }
    let exists = false;
    try { fs.lstatSync(link); exists = true; } catch (_) { /* free */ }
    if (exists) continue; // the project's own skill of that name wins
    fs.mkdirSync(dst, { recursive: true });
    fs.symlinkSync(linkTarget(name), link, 'dir');
    result.linked.push(name);
  }

  // A link of ours whose skill is gone would list a skill Codex cannot open.
  let present = [];
  try { present = fs.readdirSync(dst); } catch (_) { /* no links dir */ }
  for (const name of present) {
    if (skills.includes(name)) continue;
    const link = path.join(dst, name);
    if (isOurLink(fs, link, name)) { fs.unlinkSync(link); result.removed.push(name); }
  }

  excludeLinks(fs, excludePath(root), [...result.linked, ...result.kept]);
  return result;
}

module.exports = { syncAgentSkillLinks, linkTarget, EXCLUDE_HEADER };
