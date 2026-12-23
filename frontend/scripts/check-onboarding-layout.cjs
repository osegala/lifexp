/* global __dirname */
/* Fresh offline component renders + browser geometry checks. No app APIs or user browser profile.
 * node scripts/check-onboarding-layout.cjs /absolute/output-directory
 * Requires local Chrome, or CHROME_BIN. No packages, iOS builds, downloads or network requests.
 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'evrenthia-onboarding-layout-check'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'evrenthia-onboarding-layout-'));
const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
assert.ok(fs.existsSync(chrome), 'Chrome not found; set CHROME_BIN to a local installation.');
fs.mkdirSync(output, { recursive: true });
const render = spawnSync(process.execPath, [path.join(__dirname, 'render-onboarding-preview.cjs'), work], {
  cwd: root, env: { ...process.env, ONBOARDING_LAYOUT_PREVIEW: '1' }, encoding: 'utf8', timeout: 60000,
});
assert.equal(render.status, 0, render.stderr);
const captures = JSON.parse(fs.readFileSync(path.join(work, 'captures.json'), 'utf8')), results = [];
const footerLabels = new Set(['Continue', 'Back', 'Begin My Adventure', 'I already have an account']);
for (const c of captures) {
  const screenshot = path.join(output, c.name + '.png');
  const result = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--allow-file-access-from-files', '--force-device-scale-factor=1',
    '--user-data-dir=' + path.join(work, 'browser'), '--host-resolver-rules=MAP * ~NOTFOUND', '--virtual-time-budget=1200',
    `--window-size=${c.width},${c.height}`, '--screenshot=' + screenshot, '--dump-dom',
    require('node:url').pathToFileURL(path.join(work, c.name + '.html')).href], { encoding: 'utf8', timeout: 25000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, `Browser failed for ${c.name}: ${result.error?.message || result.stderr.slice(-500)}`);
  const attribute = result.stdout.match(/data-layout-check="([^"]+)"/);
  assert.ok(attribute, `Missing geometry for ${c.name}`);
  const layout = JSON.parse(attribute[1].replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  assert.deepEqual(layout.horizontalOverflow, [], `${c.name}: horizontal overflow`);
  assert.deepEqual(layout.smallTargets, [], `${c.name}: touch target below 44px`);
  assert.deepEqual(layout.overlaps, [], `${c.name}: overlapping controls`);
  if (layout.stage === 'tasks') {
    if(!process.env.ONBOARDING_PREVIEW_SOURCE) {
      assert.equal(layout.modalVisible, layout.taskModal, `${c.name}: modal visibility`);
      if(layout.taskModal) {
        assert.ok(layout.modalBounds.top>=layout.safeTop-1 && layout.modalBounds.bottom<=c.height-layout.safeBottom+1, `${c.name}: sheet inside safe area`);
        assert.ok(layout.buttons.filter(b=>['Cancel','Close new quest'].includes(b.label)).every(b=>b.visible), `${c.name}: fixed close/cancel accessible`);
      }
    }
    results.push({name:c.name,exit:0,layout,screenshot:true}); process.stdout.write(`${c.name}: PASS\n`); continue;
  }
  const expanded = c.name.includes('-expanded-'), scrolled = c.name.endsWith('-scrolled');
  const standardDefault = layout.fontScale === 1 && layout.width >= 375 && !expanded;
  if (standardDefault) {
    assert.ok(layout.scrollRange <= 1, `${c.name}: default content requires ${layout.scrollRange}px scrolling`);
    assert.ok(layout.buttons.every(b => b.visible), `${c.name}: a default control is outside safe areas`);
  }
  if (layout.fixedCharacter) {
    assert.equal(layout.outerScroller, false, `${c.name}: no outer scroll owner`);
    assert.equal(layout.scrollerCount, 1, `${c.name}: exactly one options scroller`);
    assert.ok(layout.optionsBounds.height >= 80, `${c.name}: usable options viewport`);
    assert.deepEqual(layout.preview, layout.previewBefore, `${c.name}: preview must not move with options`);
    assert.ok(layout.preview.top >= layout.safeTop && layout.preview.bottom <= layout.optionsBounds.top, `${c.name}: pinned preview visible above options`);
    assert.ok(layout.buttons.filter(b => footerLabels.has(b.label)).every(b => b.visible), `${c.name}: fixed navigation visible`);
  }
  if (expanded && layout.scrollEdges) {
    const edge = layout.scrollEdges;
    assert.equal(edge.maskContainsPreview, false, `${c.name}: preview is never faded`);
    assert.equal(edge.above, layout.scrollTop > 1);
    assert.equal(edge.below, layout.scrollTop < layout.scrollRange - 1);
    assert.equal(edge.hint, edge.below ? 'More options ↓' : edge.above ? '↑ Options above' : '');
    assert.equal(edge.hintPointerEvents, 'none'); assert.equal(edge.hintHidden, 'true');
    assert.equal(edge.fadePixels, 10);
  }
  if (expanded) assert.ok(layout.scrollRange > 0, `${c.name}: expanded customization must remain scrollable`);
  if (scrolled) assert.ok(layout.buttons.filter(b => footerLabels.has(b.label)).every(b => b.visible), `${c.name}: footer cannot be reached`);
  if (layout.character) {
    assert.equal(layout.character.viewBox, '0 -64 1254 1272');
    assert.equal(layout.character.aspect, 'xMidYMax meet');
    assert.ok(Math.abs(layout.preview.bottom - layout.character.bounds.bottom) <= 1, `${c.name}: character floor mismatch`);
    assert.ok(Math.abs(layout.preview.top - layout.character.bounds.top) <= 1, `${c.name}: character stage must fit its panel`);
  }
  results.push({ name: c.name, exit: 0, layout, screenshot: true });
  if (!scrolled) process.stdout.write(`${c.name}: PASS (scroll ${layout.scrollRange}px)\n`);
}
if(process.env.EVRENTHIA_TASK_MODAL_PREVIEW==='1'&&!process.env.ONBOARDING_PREVIEW_SOURCE) {
  for(const closed of results.filter(r=>r.name.startsWith('tasks-closed-')&&!r.name.endsWith('-scrolled'))) {
    const opened=results.find(r=>r.name===closed.name.replace('tasks-closed-','tasks-modal-'));
    assert.ok(Math.abs(closed.layout.taskRowTop-opened.layout.taskRowTop)<=1, `${opened.name}: opening modal must not move the task list`);
  }
}
fs.writeFileSync(path.join(output, 'layout-results.json'), JSON.stringify(results, null, 2) + '\n');
process.stdout.write(`PASS: ${results.length} fresh layout captures.\n`);
