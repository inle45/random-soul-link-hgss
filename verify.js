// Vérifie la vraie adresse du tunnel avec un Chrome qui imite un téléphone Android.
// N'affiche jamais l'adresse ni les liens d'accès (journaux publics).
const { chromium, devices } = require('playwright');
const fs = require('fs');
const url = fs.readFileSync(process.env.URL_FILE, 'utf8').trim() + '/index.html#' + fs.readFileSync(process.env.HASH_FILE, 'utf8').trim();
const cfg = JSON.parse(Buffer.from(fs.readFileSync(process.env.HASH_FILE, 'utf8').trim(), 'base64url').toString());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const out = { ok: false, steps: [] };
  const step = (s) => { out.steps.push(s); console.log('ÉTAPE', s); };
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  try {
    await page.goto(url, { timeout: 120000 }); step('page chargée');
    await page.waitForSelector('#pick:not([hidden])', { timeout: 900000 }); step('patch téléchargé depuis Supabase');
    await page.setInputFiles('#vanilla', process.env.ROM);
    await page.waitForSelector('#play:not([hidden])', { timeout: 600000 }); step('ROM patchée et vérifiée (SHA-1)');
    await page.click('#play');
    await page.waitForFunction(() => window.EJS_emulator && EJS_emulator.started, null, { timeout: 600000 }); step('émulateur chargé depuis jsDelivr, jeu démarré');
    await sleep(15000);
    const f0 = await page.evaluate(() => EJS_emulator.gameManager.getFrameNum()); await sleep(20000);
    const f1 = await page.evaluate(() => EJS_emulator.gameManager.getFrameNum());
    out.fps = +((f1 - f0) / 20).toFixed(1); step('le jeu tourne : ' + out.fps + ' img/s (machine GitHub, pas un téléphone)');
    out.ok = out.fps > 5;
  } catch (e) { out.error = e.message.split('\n')[0]; step('ÉCHEC : ' + out.error); }
  try { out.events = await page.evaluate(() => (JSON.parse(localStorage.getItem('hge_bench')) || {}).events || []); } catch (e) {}
  out.pageErrors = errs.slice(0, 10);
  try { out.screenshot = (await page.screenshot({ type: 'jpeg', quality: 35 })).toString('base64'); } catch (e) {}
  try {
    const r = await fetch(cfg.report, { method: 'POST', headers: { 'x-key': cfg.reportKey, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'github-runner', verify: out }) });
    console.log('rapport de vérification envoyé :', r.status);
  } catch (e) { console.log('rapport non envoyé'); }
  fs.writeFileSync('/tmp/verify_ok', out.ok ? '1' : '0');
  await browser.close();
})();
