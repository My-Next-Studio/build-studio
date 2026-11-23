'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { syncAgentSkillLinks, linkTarget, EXCLUDE_HEADER } = require('./agent-skill-links');

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-links-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const skill = (name) => {
    fs.mkdirSync(path.join(root, '.claude', 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  };
  return { root, skill, clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const status = (root) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });

test('every .claude skill is linked from .agents/skills, and git does not see the links', () => {
  const repo = makeRepo();
  try {
    repo.skill('draft_prd');
    repo.skill('create_story');
    execFileSync('git', ['add', '-A'], { cwd: repo.root });
    execFileSync('git', ['-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-qm', 'skills'], { cwd: repo.root });

    const r = syncAgentSkillLinks(repo.root);
    assert.deepEqual(r.linked.sort(), ['create_story', 'draft_prd']);
    const link = path.join(repo.root, '.agents', 'skills', 'draft_prd');
    assert.equal(fs.readlinkSync(link), linkTarget('draft_prd'));
    assert.ok(fs.existsSync(path.join(link, 'SKILL.md')), 'the link does not resolve to the skill');
    assert.equal(status(repo.root), '', 'the links show up as untracked files');
    assert.match(fs.readFileSync(path.join(repo.root, '.git', 'info', 'exclude'), 'utf8'), new RegExp(EXCLUDE_HEADER.slice(0, 20)));
  } finally { repo.clean(); }
});

test('a second run changes nothing and writes no duplicate exclude lines', () => {
  const repo = makeRepo();
  try {
    repo.skill('draft_prd');
    syncAgentSkillLinks(repo.root);
    const before = fs.readFileSync(path.join(repo.root, '.git', 'info', 'exclude'), 'utf8');
    const r = syncAgentSkillLinks(repo.root);
    assert.deepEqual(r, { linked: [], kept: ['draft_prd'], removed: [] });
    assert.equal(fs.readFileSync(path.join(repo.root, '.git', 'info', 'exclude'), 'utf8'), before);
  } finally { repo.clean(); }
});

test("the project's own .agents skill of the same name is left alone", () => {
  const repo = makeRepo();
  try {
    repo.skill('draft_prd');
    const own = path.join(repo.root, '.agents', 'skills', 'draft_prd');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, 'SKILL.md'), 'their own\n');
    const r = syncAgentSkillLinks(repo.root);
    assert.deepEqual(r.linked, []);
    assert.equal(fs.lstatSync(own).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(path.join(own, 'SKILL.md'), 'utf8'), 'their own\n');
  } finally { repo.clean(); }
});

test('a link whose skill was removed is removed; other entries stay', () => {
  const repo = makeRepo();
  try {
    repo.skill('old_skill');
    syncAgentSkillLinks(repo.root);
    fs.rmSync(path.join(repo.root, '.claude', 'skills', 'old_skill'), { recursive: true });
    const foreign = path.join(repo.root, '.agents', 'skills', 'theirs');
    fs.mkdirSync(foreign);
    const r = syncAgentSkillLinks(repo.root);
    assert.deepEqual(r.removed, ['old_skill']);
    assert.equal(fs.existsSync(path.join(repo.root, '.agents', 'skills', 'old_skill')), false);
    assert.ok(fs.existsSync(foreign));
  } finally { repo.clean(); }
});

test('a folder without SKILL.md, or a project without skills, links nothing', () => {
  const repo = makeRepo();
  try {
    assert.deepEqual(syncAgentSkillLinks(repo.root), { linked: [], kept: [], removed: [] });
    fs.mkdirSync(path.join(repo.root, '.claude', 'skills', 'notes'), { recursive: true });
    assert.deepEqual(syncAgentSkillLinks(repo.root).linked, []);
    assert.equal(fs.existsSync(path.join(repo.root, '.agents')), false);
  } finally { repo.clean(); }
});
