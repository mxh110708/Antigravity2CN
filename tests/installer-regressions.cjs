const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const childProcess = require('node:child_process');
const { readAsarLayout, patchAsarArchive, validateAsarCandidate } = require('../src/asar_patcher');
const { patchPreloadJs, patchUtilsJs, patchMenuJs, patchTrayJs, patchLoadingOverlayJs, patchUpdaterJs, patchMainProcessModule } = require('../src/main_patches');
const { loadEngine } = require('./helpers/runtime-loader.cjs');

const signature = '/* --- ANTIGRAVITY CHINESE LOCALIZATION START --- */';
const signatureEnd = '/* --- ANTIGRAVITY CHINESE LOCALIZATION END --- */';

function writeArchive(destination, entries, unpackDirs = []) {
    const header = { files: {} };
    const bodies = [];
    let offset = 0;
    for (const [relative, value] of Object.entries(entries)) {
        const parts = relative.split('/');
        let node = header;
        let current = '';
        for (const part of parts.slice(0, -1)) {
            current = current ? `${current}/${part}` : part;
            node.files[part] ||= { files: {} };
            node = node.files[part];
            if (unpackDirs.includes(current)) node.unpacked = true;
        }
        const body = Buffer.from(value.body);
        const entry = { size: body.length };
        if (value.unpacked) {
            entry.unpacked = true;
        } else {
            entry.offset = String(offset);
            offset += body.length;
            bodies.push(body);
        }
        node.files[parts.at(-1)] = entry;
    }
    const json = Buffer.from(JSON.stringify(header));
    const payloadSize = Math.ceil((json.length + 4) / 4) * 4;
    const prefix = Buffer.alloc(12 + payloadSize);
    prefix.writeUInt32LE(4, 0);
    prefix.writeUInt32LE(payloadSize + 4, 4);
    prefix.writeUInt32LE(payloadSize, 8);
    prefix.writeUInt32LE(json.length, 12);
    json.copy(prefix, 16);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, Buffer.concat([prefix, ...bodies]));
}

test('patchAsarArchive updates target files in-place and preserves unpacked layout', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-asar-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const src = path.join(root, 'app.asar');
    const dst = path.join(root, 'app.asar.tmp');
    writeArchive(src, {
        'dist/preload.js': { body: '// original preload' },
        'package.json': { body: '{"version":"2.30.0"}' },
        'node_modules/mcp/index.js': { body: '// external MCP', unpacked: true },
    }, ['node_modules/mcp']);

    patchAsarArchive(src, dst, new Map([
        ['dist/preload.js', orig => `${orig}\n${signature}`],
    ]));

    validateAsarCandidate(src, dst, signature);
    const layout = readAsarLayout(dst);
    assert.equal(layout.files.get('node_modules/mcp/index.js').unpacked, true);
    assert.equal(layout.files.get('package.json').body.toString('utf8'), '{"version":"2.30.0"}');
});

test('validateAsarCandidate rejects tampered non-target files or lost unpacked flags', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-asar-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const src = path.join(root, 'app.asar');
    const badUnpacked = path.join(root, 'bad-unpacked.asar');
    const baseEntries = {
        'dist/preload.js': { body: `// original\n${signature}` },
        'package.json': { body: '{"version":"2.30.0"}' },
        'node_modules/mcp/index.js': { body: '// external MCP', unpacked: true },
    };
    writeArchive(src, baseEntries, ['node_modules/mcp']);
    writeArchive(badUnpacked, {
        ...baseEntries,
        'node_modules/mcp/index.js': { body: '// external MCP', unpacked: false },
    });

    assert.throws(() => validateAsarCandidate(src, badUnpacked, signature), /ASAR layout changed/);
});

test('patchUtilsJs injects localization only into verified sidecar-iframe child frames', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-sidecar-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const src = path.join(root, 'app.asar');
    const dst = path.join(root, 'app.asar.tmp');
    writeArchive(src, {
        'dist/preload.js': { body: '// original preload' },
        'dist/utils.js': { body: "const path_1 = { default: require('path') };\nconst fs = require('fs');\nconst electron_1 = require('electron');\nfunction configureWindow(win, hubContents, guardExternalNavigation) {\n    hubContents.on('will-navigate', guardExternalNavigation);\n}\nmodule.exports = { configureWindow };" },
        'package.json': { body: '{"version":"2.31.0"}' },
    });

    const translationJs = `${signature}\nwindow.__localizedSidecar = true;\n${signatureEnd}`;
    patchAsarArchive(src, dst, new Map([
        ['dist/preload.js', orig => patchPreloadJs(orig, translationJs, signature, signatureEnd)],
        ['dist/utils.js', orig => patchUtilsJs(orig, signature, signatureEnd)],
    ]));
    validateAsarCandidate(src, dst, signature);

    const layout = readAsarLayout(dst);
    const patchedPreload = layout.files.get('dist/preload.js').body.toString('utf8');
    const patchedUtils = layout.files.get('dist/utils.js').body.toString('utf8');
    new vm.Script(patchedUtils);

    const distDir = path.join(root, 'dist-sim');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'preload.js'), patchedPreload, 'utf8');

    const hubListeners = new Map();
    const winListeners = new Map();
    const injectedScripts = [];
    const mainFrame = {
        url: 'https://127.0.0.1:51000/index.html',
        origin: 'https://127.0.0.1:51000',
        isDestroyed: () => false,
        executeJavaScript(expr) {
            const ChromeURL = class extends URL {
                get origin() {
                    return this.protocol === 'plugin:' ? `plugin://${this.hostname}` : super.origin;
                }
            };
            const evalDom = vm.createContext({
                URL: ChromeURL,
                location: { href: 'https://127.0.0.1:51000/index.html', origin: 'https://127.0.0.1:51000' },
                document: {
                    querySelectorAll(sel) {
                        assert.equal(sel, 'iframe[data-testid="sidecar-iframe"]');
                        return [
                            { getAttribute: name => (name === 'src' ? 'http://127.0.0.1:52123/index.html?conversationId=abc' : null) },
                            { getAttribute: name => (name === 'src' ? 'plugin://swarm-auth/?conversationId=abc' : null) },
                        ];
                    },
                },
            });
            return Promise.resolve(vm.runInContext(expr, evalDom));
        },
    };
    const hubContents = {
        mainFrame,
        isDestroyed: () => false,
        on(ev, fn) { hubListeners.set(ev, [...(hubListeners.get(ev) || []), fn]); },
        off(ev, fn) { hubListeners.set(ev, (hubListeners.get(ev) || []).filter(f => f !== fn)); },
    };
    const win = {
        isDestroyed: () => false,
        on(ev, fn) { winListeners.set(ev, [...(winListeners.get(ev) || []), fn]); },
    };

    const utilsMod = { exports: {} };
    vm.runInNewContext(patchedUtils, {
        module: utilsMod,
        exports: utilsMod.exports,
        __dirname: distDir,
        globalThis: {},
        URL,
        Promise,
        require(name) {
            if (name === 'path') return path;
            if (name === 'fs') return fs;
            if (name === 'electron') return { webFrameMain: { fromId: () => null } };
            throw new Error(`Unexpected module in utils.js: ${name}`);
        },
    });
    utilsMod.exports.configureWindow(win, hubContents, () => {});

    const finishLoadHandlers = hubListeners.get('did-frame-finish-load') || [];
    assert.equal(finishLoadHandlers.length, 1);

    const makeFrame = ({ url, origin, parent = mainFrame }) => ({
        url,
        origin,
        parent,
        isDestroyed: () => false,
        executeJavaScript(code) {
            injectedScripts.push({ url, code });
            return Promise.resolve();
        },
    });

    const browserFrame = makeFrame({ url: 'http://localhost:3000/app', origin: 'http://localhost:3000' });
    const sidecarFrame = makeFrame({ url: 'http://127.0.0.1:52123/index.html?conversationId=abc', origin: 'http://127.0.0.1:52123' });
    const pluginSidecarFrame = makeFrame({ url: 'plugin://swarm-auth/?conversationId=abc', origin: 'plugin://swarm-auth' });
    const unknownPluginFrame = makeFrame({ url: 'plugin://other-auth/', origin: 'plugin://other-auth' });
    const nestedSrcdoc = makeFrame({ url: 'about:srcdoc', origin: 'null', parent: sidecarFrame });

    finishLoadHandlers[0]({ frame: mainFrame }, true, 1, 1);
    finishLoadHandlers[0]({ frame: browserFrame }, false, 1, 2);
    finishLoadHandlers[0]({ frame: nestedSrcdoc }, false, 1, 3);
    finishLoadHandlers[0]({ frame: sidecarFrame }, false, 1, 4);
    finishLoadHandlers[0]({ frame: pluginSidecarFrame }, false, 1, 5);
    finishLoadHandlers[0]({ frame: unknownPluginFrame }, false, 1, 6);
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(injectedScripts.length, 2);
    assert.equal(injectedScripts[0].url, 'http://127.0.0.1:52123/index.html?conversationId=abc');
    assert.equal(injectedScripts[0].code, translationJs);
    assert.equal(injectedScripts[1].url, 'plugin://swarm-auth/?conversationId=abc');
    assert.equal(injectedScripts[1].code, translationJs);

    for (const fn of winListeners.get('closed') || []) fn();
    assert.equal((hubListeners.get('did-frame-finish-load') || []).length, 0);
    assert.equal((hubListeners.get('did-frame-navigate') || []).length, 0);
});

test('patchPreloadJs prevents ASI syntax/runtime errors when original preload lacks trailing semicolon', () => {
    const original = 'const x = 1';
    const payload = `${signature}\n(() => { globalThis.__ran = true; })();\n${signatureEnd}`;
    const patched = patchPreloadJs(original, payload, signature, signatureEnd);
    const ctx = { globalThis: {} };
    vm.runInNewContext(patched, ctx);
    assert.equal(ctx.globalThis.__ran, true);
});

test('patchTrayJs count replacement is bounded and cleanTrayJsContent restores original expression', () => {
    const originalTray = [
        'function createTray() {',
        '    const actions = [];',
        "    countItem.label = (count > 0 ? count + ' agents' : 'No agents') + ' running';",
        '    const tail = "keep \' running\'; untouched";',
        '}',
        'function insertTrayMenuItem(position, options) {}',
    ].join('\n');

    const sc = patchTrayJs(originalTray);
    assert.match(sc, /个智能体运行中/);
    assert.match(sc, /const tail = "keep ' running'; untouched";/);

    const secondPass = patchTrayJs(sc);
    assert.match(secondPass, /个智能体运行中/);
    assert.equal(secondPass, sc);

    const scAgain = patchTrayJs(secondPass);
    assert.equal(scAgain, sc);
});

test('validateAsarCandidate allows newly patched main-process dialog modules and cleanElectronCache clears Partitions caches', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-main-dialog-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const src = path.join(root, 'app.asar');
    const dst = path.join(root, 'app.asar.tmp');
    writeArchive(src, {
        'dist/preload.js': { body: '// original preload' },
        'dist/main.js': { body: "const opts = { buttons: ['Cancel', 'Quit'], title: 'Confirm Quit', message: 'Are you sure you want to quit?' };" },
        'dist/provisionSplash.js': { body: 'const h = `<div>Setting up WSL: ${escapeHtml(distro)}</div>`;' },
        'package.json': { body: '{"version":"2.32.2"}' },
    });

    patchAsarArchive(src, dst, new Map([
        ['dist/preload.js', orig => `${orig}\n${signature}`],
        ['dist/main.js', orig => patchMainProcessModule('dist/main.js', orig)],
        ['dist/provisionSplash.js', orig => patchMainProcessModule('dist/provisionSplash.js', orig)],
    ]));
    validateAsarCandidate(src, dst, signature);

    const layout = readAsarLayout(dst);
    assert.match(layout.files.get('dist/main.js').body.toString('utf8'), /确认退出/);
    assert.match(layout.files.get('dist/provisionSplash.js').body.toString('utf8'), /正在初始化 WSL：/);

    if (process.platform === 'win32') {
        const fakeAppData = path.join(root, 'AppData', 'Roaming');
        const topCache = path.join(fakeAppData, 'Antigravity', 'Code Cache');
        const partCache = path.join(fakeAppData, 'Antigravity', 'Partitions', 'hub-browser-123', 'Code Cache');
        const ideCache = path.join(fakeAppData, 'Antigravity IDE', 'Partitions', 'hub-browser-abc', 'Cache');
        const keepData = path.join(fakeAppData, 'Antigravity', 'Partitions', 'hub-browser-123', 'Local Storage');
        for (const dir of [topCache, partCache, ideCache, keepData]) {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'dummy.bin'), 'x');
        }
        const prevAppData = process.env.APPDATA;
        process.env.APPDATA = fakeAppData;
        t.after(() => { process.env.APPDATA = prevAppData; });
        loadEngine().cleanElectronCache();
        assert.equal(fs.existsSync(topCache), false);
        assert.equal(fs.existsSync(partCache), false);
        assert.equal(fs.existsSync(ideCache), false);
        assert.equal(fs.existsSync(keepData), true);
    }
});

test('requiring localization_engine from node -e does not invoke main() or kill Antigravity', () => {
    const childProcess = require('node:child_process');
    const engineDir = path.resolve(__dirname, '..');
    const out = childProcess.execFileSync(
        process.execPath,
        ['-e', "const eng = require('./localization_engine'); console.log(typeof eng.generateJs);"],
        { cwd: engineDir, encoding: 'utf8' }
    ).trim();
    assert.equal(out, 'function');
});

test('readAsarLayout rejects invalid headerSize2 framing and validateDicts rejects non-object JSON', t => {
    const { validateDicts } = require('../scripts/validate_dicts');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-guard-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const badAsar = path.join(root, 'bad.asar');
    writeArchive(badAsar, { 'dist/preload.js': { body: 'x' } });
    const raw = fs.readFileSync(badAsar);
    raw.writeUInt32LE(2, 8);
    fs.writeFileSync(badAsar, raw);
    assert.throws(() => readAsarLayout(badAsar), /Truncated ASAR header/);

    const tmpSc = path.join(root, 'dicts');
    fs.mkdirSync(tmpSc, { recursive: true });
    fs.writeFileSync(path.join(tmpSc, 'test.json'), '["not-an-object"]', 'utf8');
    assert.equal(validateDicts(tmpSc), false);
});

test('patchTrayJs and patchUtilsJs guard missing actions and missing win variables at runtime', () => {
    const traySample = 'function createTray(actions) { const contextMenu = actions || []; tray.setContextMenu(contextMenu); return contextMenu; } function emptyTray() { const contextMenu = []; tray.setContextMenu(contextMenu); }';
    const trayPatched = patchTrayJs(traySample);
    assert.match(trayPatched, /TRAY TRANSLATION START/);
    assert.match(trayPatched, /TRAY DOUBLE CLICK START/);
    const fakeTray = { setContextMenu() {}, on() {} };
    const builtMenu = vm.runInNewContext(`${trayPatched}; createTray([{ label: "Quit" }]);`, { tray: fakeTray });
    assert.equal(builtMenu[0].label, '退出');

    const trayWithoutActionsSample = 'function createTray() { const contextMenu = []; tray.setContextMenu(contextMenu); }';
    const trayWithoutActionsPatched = patchTrayJs(trayWithoutActionsSample);
    assert.doesNotThrow(() => {
        vm.runInNewContext(`${trayWithoutActionsPatched}; createTray();`, { tray: fakeTray });
    });

    const utilsSample = "function attach(hubContents, guardExternalNavigation) { hubContents.on('will-navigate', guardExternalNavigation); }";
    const utilsPatched = patchUtilsJs(utilsSample, signature, signatureEnd);
    assert.match(utilsPatched, /SIDECAR TRANSLATION START/);
    const hubEvents = {};
    const fakeHub = {
        isDestroyed: () => false,
        mainFrame: { executeJavaScript: () => Promise.resolve(false) },
        on: (ev, cb) => { hubEvents[ev] = cb; }
    };
    vm.runInNewContext(`${utilsPatched}; attach(hubContents, () => {});`, {
        hubContents: fakeHub,
        electron_1: { webFrameMain: { fromId: () => null } },
        console
    });
    assert.doesNotThrow(() => hubEvents['did-frame-finish-load']({}, false, 1, 2));
});

test('ensureWritePermission returns false on EPERM/EACCES and true on writable directories without chmod', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-write-perm-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const engineDir = path.resolve(__dirname, '..');

    const runProbe = (mockCode) => {
        const script = [
            "const fs = require('fs');",
            "Object.defineProperty(process, 'platform', { value: 'win32' });",
            mockCode ? `fs.writeFileSync = () => { const e = new Error('denied'); e.code = '${mockCode}'; throw e; };` : '',
            "const { ensureWritePermission } = require('./localization_engine');",
            `process.stdout.write(String(ensureWritePermission(${JSON.stringify(root)})));`
        ].join('\n');
        const res = childProcess.spawnSync(process.execPath, ['-e', script], { cwd: engineDir, encoding: 'utf8' });
        assert.equal(res.status, 0, res.stderr);
        return res.stdout.trim();
    };

    assert.equal(runProbe('EPERM'), 'false');
    assert.equal(runProbe('EACCES'), 'false');
    assert.equal(runProbe(null), 'true');
});

test('resignAppOnMac and canRestartApp skip non-bundle staging dirs while preserving rollback on real bundle failure', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-mac-bundle-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const enginePath = path.resolve(__dirname, '..', 'localization_engine.js');
    const source = fs.readFileSync(enginePath, 'utf8').replace(/\bmain\(\);\s*$/, '');

    const createMacEngine = (codesignStatus) => {
        const spawned = [];
        const ctx = vm.createContext({
            __dirname: path.dirname(enginePath),
            __filename: enginePath,
            Buffer,
            console: { log() {}, warn() {}, error() {} },
            process: {
                argv: [process.execPath, enginePath],
                platform: 'darwin',
                getuid: () => 501,
                geteuid: () => 501,
                env: { ...process.env },
                execPath: process.execPath,
                exit() { throw new Error('unexpected exit'); },
            },
            require(name) {
                if (name === 'child_process' || name === 'node:child_process') {
                    return {
                        spawnSync(cmd, args) {
                            spawned.push({ cmd, args });
                            if (cmd === '/usr/bin/codesign') return { status: codesignStatus, stdout: '', stderr: codesignStatus === 0 ? '' : 'codesign failed' };
                            return { status: 0, stdout: '', stderr: '' };
                        },
                        execFileSync() { return ''; },
                        execSync() { return ''; },
                    };
                }
                if (name === './src/asar_patcher' || name === './src/main_patches') {
                    return require(path.resolve(__dirname, '..', name));
                }
                return require(name);
            },
        });
        vm.runInContext(source, ctx, { filename: enginePath });
        return { ctx, spawned };
    };

    // 1. Fake .app directory without Contents/MacOS or Contents/Info.plist
    const fakeBundle = path.join(root, 'staging.app');
    const fakeResources = path.join(fakeBundle, 'Contents', 'Resources');
    fs.mkdirSync(fakeResources, { recursive: true });
    const sim1 = createMacEngine(1);
    assert.equal(sim1.ctx.resignAppOnMac(fakeResources), true);
    assert.equal(sim1.ctx.canRestartApp(fakeBundle), false);
    assert.equal(sim1.spawned.length, 0);

    // 2. Plain staging directory without .app
    const plainStaging = path.join(root, 'plain-staging', 'resources');
    fs.mkdirSync(plainStaging, { recursive: true });
    const sim2 = createMacEngine(1);
    assert.equal(sim2.ctx.resignAppOnMac(plainStaging), true);
    assert.equal(sim2.ctx.canRestartApp(plainStaging), false);
    assert.equal(sim2.spawned.length, 0);

    // 3. Real .app bundle with Contents/MacOS: codesign failure must return false for rollback
    const realBundle = path.join(root, 'Antigravity.app');
    const realResources = path.join(realBundle, 'Contents', 'Resources');
    fs.mkdirSync(path.join(realBundle, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(realResources, { recursive: true });
    const simFail = createMacEngine(1);
    assert.equal(simFail.ctx.resignAppOnMac(realResources), false);
    assert.equal(simFail.ctx.canRestartApp(realBundle), true);
    assert.ok(simFail.spawned.some(c => c.cmd === '/usr/bin/codesign'));
});

test('patchLoadingOverlayJs silently skips when <div class="text"> is absent and translates legacy markup', () => {
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        const modernOverlay = '<body><svg class="logo"></svg></body>';
        assert.equal(patchLoadingOverlayJs(modernOverlay), modernOverlay);
        assert.equal(warnings.length, 0);

        const legacyOverlay = '<div class="text">Loading Antigravity</div>';
        assert.match(patchLoadingOverlayJs(legacyOverlay), /正在加载 Antigravity…/);
        assert.equal(warnings.length, 0);
    } finally {
        console.warn = origWarn;
    }
});

test('main-process patches cover v2.33.0 wizardHtml, remoteManager dialogs and resilient sshPrompts buttons', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-v233-main-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const wizardSample = [
        '<title>Welcome to Antigravity</title>',
        '<div class="text" style="font-size: 13px;">Setting up…</div>',
        '<h1>Welcome to the new Antigravity!</h1>',
        "<p>Antigravity has been redesigned to put agents first with new capabilities. If you'd still like a code editor, you can download it as a separate app named <b>Antigravity IDE</b>.</p>",
        '<span>Download the Antigravity IDE</span>',
        '<button class="btn-primary" id="btn-skip">Explore the new Antigravity</button>'
    ].join('\n');

    const wizSc = patchMainProcessModule('dist/ideInstall/wizardHtml.js', wizardSample);
    assert.match(wizSc, /欢迎使用 Antigravity/);
    assert.match(wizSc, /正在设置…/);
    assert.match(wizSc, /探索全新 Antigravity/);


    const remoteSample = [
        "title: 'Choose another SSH config file',",
        "buttons: ['Choose Another File…', 'Cancel'],",
        "title: 'Could not restart the SSH server',",
        "message: `${entry.label} still runs Antigravity server ${running}.`,",
        "buttons: ['Allow', \"Don't Allow\"],",
        "title: 'Microphone access',",
        "message: `Allow ${label} to use your microphone?`,",
        "buttons: ['Continue', 'Cancel'],",
        "message: `Finish this sign-in on ${entry.label}?`,",
        "buttons: ['Take Over', 'Cancel'],",
        "title: 'Shared home directory',",
        "const what = terminals === 0 ? 'agent or task' : 'agent, task or terminal';",
        "buttons: ['Restart', 'Later'],",
        "title: 'Restart SSH server',",
        "detail: `Any ${what} still running on it stops. The server starts again with this app's version.`,"
    ].join('\n');

    const rmSc = patchMainProcessModule('dist/remote/remoteManager.js', remoteSample);
    assert.match(rmSc, /选择其他 SSH 配置文件/);
    assert.match(rmSc, /buttons: \['允许', '不允许'\]/);
    assert.match(rmSc, /麦克风权限/);
    assert.match(rmSc, /要在 \$\{entry\.label\} 上完成此次登录吗/);
    assert.match(rmSc, /共享主目录/);
    assert.match(rmSc, /智能体或任务/);
    assert.match(rmSc, /buttons: \['重启', '稍后'\]/);


    const sshSample = [
        "(who) => (isAccount(who) ? ['Password', who] : undefined),",
        "? `${asked[0]} for ${hostPromptsMarked ? asked[1] : label}`",
        "return `Question from ${who}`;",
        '<button id="cancel" class="custom-sec">Cancel</button><button id="continue" class="custom-cta">Continue</button>'
    ].join('\n');
    const sshSc = patchMainProcessModule('dist/remote/sshPrompts.js', sshSample);
    assert.match(sshSc, /\['密码', who\]/);
    assert.match(sshSc, /来自 \$\{who\} 的询问/);
    assert.match(sshSc, />取消<\/button><button id="continue" class="custom-cta">继续<\/button>/);

    const src = path.join(root, 'app.asar');
    const dst = path.join(root, 'app.asar.tmp');
    writeArchive(src, {
        'dist/preload.js': { body: '// original preload' },
        'dist/ideInstall/wizardHtml.js': { body: wizardSample },
    });
    patchAsarArchive(src, dst, new Map([
        ['dist/preload.js', orig => `${orig}\n${signature}`],
        ['dist/ideInstall/wizardHtml.js', orig => patchMainProcessModule('dist/ideInstall/wizardHtml.js', orig)],
    ]));
    assert.doesNotThrow(() => validateAsarCandidate(src, dst, signature));
});

test('ensure_localized validates flags, decodes UTF-16LE registry paths, guards elevated processes and aborts launch on fix failure', t => {
    const ensure = require('../scripts/ensure_localized');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-ensure-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    // 1. Bat file must remain pure 7-bit ASCII with CRLF
    const batPath = path.resolve(__dirname, '..', 'launch-antigravity.bat');
    const batBuf = fs.readFileSync(batPath);
    assert.equal([...batBuf].some(b => b > 127), false, 'launcher bat must be pure 7-bit ASCII');
    assert.equal(/(?<!\r)\n/.test(batBuf.toString('latin1')), false, 'launcher bat must use CRLF');

    // 2. Argument parsing & --huifu rejection & \resources normalization
    const fakeInstall = path.join(root, 'AG 中文版');
    const fakeRes = path.join(fakeInstall, 'resources');
    fs.mkdirSync(fakeRes, { recursive: true });
    writeArchive(path.join(fakeRes, 'app.asar'), { 'dist/preload.js': { body: '// original' } });

    const parsed = ensure.parseArgs([
        '--fix',
        '--launch',
        `--install-dir=${fakeRes}`,
        '--brand-title=english',
        '--sc'
    ]);
    assert.equal(parsed.fix, true);
    assert.equal(parsed.launch, true);
    assert.equal(parsed.brandTitle, 'english');
    assert.throws(() => ensure.parseArgs(['--tw']), /仅支持简体中文/);
    assert.throws(() => ensure.parseArgs(['--tw=true']), /仅支持简体中文/);
    assert.equal(ensure.normalizeInstallDir(parsed.installDir), path.resolve(fakeInstall));
    assert.throws(() => ensure.parseArgs(['--huifu']), /不支持 --huifu/);
    assert.throws(() => ensure.parseArgs(['--install-dir=']), /不能为空/);
    assert.throws(() => ensure.parseArgs(['--brand-title=unknown']), /仅支持 --brand-title english/);

    // 3. Registry UTF-16LE + negative/quoted icon index cleanup
    const regOut = [
        'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ag',
        `    DisplayIcon    REG_SZ    "${path.join(fakeInstall, 'Antigravity.exe')}",-1`
    ].join('\r\n');
    const detected = ensure.detectInstallDir(null, (cmd, args) => {
        assert.equal(cmd, 'cmd');
        assert.deepEqual(args.slice(0, 3), ['/d', '/u', '/c']);
        return regOut;
    });
    assert.equal(detected, path.resolve(fakeInstall));

    // 4. isRunning guards against tasklist / PowerShell failures and elevated empty ExecutablePath
    assert.equal(ensure.isRunning(fakeInstall, () => 'INFO: No tasks are running.\r\n'), false);
    assert.throws(() => ensure.isRunning(fakeInstall, (cmd) => {
        if (cmd === 'tasklist') return 'Antigravity.exe               1234 Console';
        throw new Error('WMI timeout');
    }), /无法查询进程路径/);
    assert.throws(() => ensure.isRunning(fakeInstall, (cmd) => {
        if (cmd === 'tasklist') return 'Antigravity.exe               1234 Console';
        return '__EMPTY_PATH__\r\n';
    }), /无法读取其可执行路径/);
    assert.equal(ensure.isRunning(fakeInstall, (cmd) => {
        if (cmd === 'tasklist') return 'Antigravity.exe               1234 Console';
        return path.join(root, 'OtherInstall', 'Antigravity.exe') + '\r\n';
    }), false);
    assert.equal(ensure.isRunning(fakeInstall, (cmd) => {
        if (cmd === 'tasklist') return 'Antigravity.exe               1234 Console';
        return path.join(fakeInstall, 'Antigravity.exe') + '\r\n';
    }), true);

    // 5. Non-win32 returns non-zero exit code
    assert.equal(ensure.main(['--fix'], { platform: 'linux' }), 1);

    // 6. --fix failure must abort launch without restoring old brand modes.
    let launchCalled = false;
    let capturedEngineArgs = null;
    const code = ensure.main(['--fix', '--launch', `--install-dir=${fakeInstall}`], {
        platform: 'win32',
        execFileSync: () => 'INFO: No tasks.\r\n',
        spawnSync: (_exe, args) => {
            capturedEngineArgs = args;
            return { status: 1 };
        },
        spawn: () => {
            launchCalled = true;
            return { unref() {} };
        }
    });
    assert.equal(code, 1);
    assert.equal(launchCalled, false);
    assert.equal(capturedEngineArgs.some(arg => arg.startsWith('--tw')), false);
    assert.ok(capturedEngineArgs.includes('--brand-title'));
    assert.ok(capturedEngineArgs.includes('english'));
    assert.equal(capturedEngineArgs.includes('hidden'), false);
    assert.equal(capturedEngineArgs.includes('translated'), false);
    assert.ok(capturedEngineArgs.includes('--no-kill'));
});

test('Windows batch launchers use pure 7-bit ASCII with CRLF and no chcp to stay immune to CP936/CP950/CP65001 mojibake', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const batFiles = [
        'install-cn.bat',
        'restore-en.bat',
        'launch-antigravity.bat'
    ];
    for (const file of batFiles) {
        const buf = fs.readFileSync(path.join(repoRoot, file));
        for (let i = 0; i < buf.length; i++) {
            assert.ok(buf[i] <= 0x7f, `${file} contains non-ASCII byte 0x${buf[i].toString(16)} at offset ${i}`);
            if (buf[i] === 0x0a) {
                assert.equal(buf[i - 1], 0x0d, `${file} contains bare LF without CR at offset ${i}`);
            }
        }
        const text = buf.toString('ascii');
        assert.equal(/\bchcp\b/i.test(text), false, `${file} must not call chcp`);
    }
});

test('default and explicit English installs never prompt and ignore legacy brand preferences', t => {
    const repoRoot = path.resolve(__dirname, '..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-english-brand-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const fakeInstall = path.join(root, 'Antigravity');
    const resources = path.join(fakeInstall, 'resources');
    fs.mkdirSync(resources, { recursive: true });
    const archive = path.join(resources, 'app.asar');
    writeArchive(archive, { 'dist/preload.js': { body: '// original preload' } });
    const appData = path.join(root, 'AppData');
    const prefsPath = path.join(appData, 'Antigravity', 'localization-prefs.json');
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    const originalPrefs = JSON.stringify({ [path.resolve(fakeInstall).toLowerCase()]: { brandTitle: 'hidden' } });
    fs.writeFileSync(prefsPath, originalPrefs);
    let canonical;
    for (const extra of [[], ['--brand-title', 'english']]) {
        const result = childProcess.spawnSync(process.execPath, [
            '--require', path.join(repoRoot, 'tests/helpers/isolated-installer.cjs'),
            path.join(repoRoot, 'localization_engine.js'), '--install-dir', fakeInstall, '--no-kill', ...extra,
        ], {
            cwd: repoRoot, input: '', encoding: 'utf8', timeout: 15000,
            env: { ...process.env, APPDATA: appData, XDG_CONFIG_HOME: appData, AG_TEST_HOME: root },
        });
        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.doesNotMatch(result.stdout, /请选择|隐藏品牌|品牌显示方式/);
        const preload = readAsarLayout(archive).files.get('dist/preload.js').body;
        assert.ok(preload.includes(Buffer.from('/* ANTIGRAVITY BRAND: Antigravity */')));
        if (canonical) assert.deepEqual(preload, canonical); else canonical = preload;
        assert.equal(fs.readFileSync(prefsPath, 'utf8'), originalPrefs);
    }
});

test('main-process patches cover v2.35.1 remote disconnectedPage and signInCallback HTML', () => {
    const discOrig = [
        "const BUTTON_LABELS = { reconnect: 'Reconnect', stop: 'Stop Server', close: 'Close', };",
        "const title = restarting ? 'Restarting…' : connecting ? 'Reconnecting…' : 'Disconnected';",
        "const heading = restarting ? `Restarting the Antigravity server on ${host}…` : connecting ? `Reconnecting to ${host}…` : `Disconnected from ${host}`;",
        "const body = restarting ? 'This window opens it again once it has started.' : connecting ? page.serverStopped ? `Its server on ${host} stopped, and its agents with it.` : `Agents keep running on ${host}.` : page.serverStopped ? `Its agents on ${host} stopped with it.` : `Agents keep running on ${host} unless its server stopped.`;"
    ].join('\n');
    const discSc = patchMainProcessModule('dist/remote/disconnectedPage.js', discOrig);
    assert.match(discSc, /重新连接/);
    assert.match(discSc, /停止服务/);
    assert.match(discSc, /已断开连接/);
    assert.match(discSc, /已断开与 \$\{host\} 的连接/);

    const cbOrig = [
        "const SIGNED_IN = page('You have successfully authenticated.', 'You can close this tab and return to Antigravity.');",
        "return page(\"Sign-in didn't finish\", `Antigravity couldn't reach ${host} to finish signing in. ` +",
        "'Sign in again from Antigravity.');"
    ].join('\n');
    const cbSc = patchMainProcessModule('dist/remote/signInCallback.js', cbOrig);
    assert.match(cbSc, /您已成功完成身份验证。/);
    assert.match(cbSc, /登录未完成/);

    const capOrig = `<title>Browser Stream Capture</title>\nconst err = 'Capture session failed';`;
    const capSc = patchMainProcessModule('dist/browserStream/capturePage.js', capOrig);
    assert.match(capSc, /<title>浏览器串流捕获<\/title>/);
    assert.match(capSc, /'捕获会话失败'/);
});

test('checkSupportedNodeVersion rejects Node < 16 and accepts Node >= 16 (including 18.x without warnings)', () => {
    const { checkSupportedNodeVersion } = require('../localization_engine');
    assert.equal(typeof checkSupportedNodeVersion, 'function');
    assert.equal(checkSupportedNodeVersion(), true);

    const nodeDescriptor = Object.getOwnPropertyDescriptor(process.versions, 'node');
    const origError = console.error;
    const origWarn = console.warn;
    const errors = [];
    const warnings = [];
    console.error = (...args) => errors.push(args.join(' '));
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        for (const oldVer of ['12.22.12', '14.21.3']) {
            Object.defineProperty(process.versions, 'node', { value: oldVer, configurable: true });
            assert.equal(checkSupportedNodeVersion(), false);
            assert.ok(errors.some(msg => msg.includes(oldVer)));
        }

        Object.defineProperty(process.versions, 'node', { value: '16.20.2', configurable: true });
        assert.equal(checkSupportedNodeVersion(), true);
        assert.ok(warnings.some(msg => msg.includes('16.20.2')));

        warnings.length = 0;
        for (const okVer of ['18.20.3', '18.20.8']) {
            Object.defineProperty(process.versions, 'node', { value: okVer, configurable: true });
            assert.equal(checkSupportedNodeVersion(), true);
        }
        assert.equal(warnings.length, 0);
    } finally {
        console.error = origError;
        console.warn = origWarn;
        if (nodeDescriptor) {
            Object.defineProperty(process.versions, 'node', nodeDescriptor);
        }
    }
});

test('compareNodeVersions and resolveCheckNode sort Node versions numerically and resolve current runtime', () => {
    const { compareNodeVersions, resolveCheckNode } = require('../localization_engine');
    const sorted = ['v8.17.0', 'v24.2.0', 'v14.21.3', 'v20.18.0'].sort(compareNodeVersions);
    assert.deepEqual(sorted, ['v8.17.0', 'v14.21.3', 'v20.18.0', 'v24.2.0']);
    assert.equal(resolveCheckNode(), process.execPath);
});

test('ensure_localized detects outdated injected preload payload and refreshes localization when --fix is set', t => {
    const ensure = require('../scripts/ensure_localized');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-outdated-'));
    const prevAppData = process.env.APPDATA;
    const prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.APPDATA = path.join(root, 'AppData');
    process.env.XDG_CONFIG_HOME = path.join(root, 'AppData');
    t.after(() => {
        if (prevAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = prevAppData;
        if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
        fs.rmSync(root, { recursive: true, force: true });
    });

    const fakeInstall = path.join(root, 'Antigravity');
    const fakeRes = path.join(fakeInstall, 'resources');
    fs.mkdirSync(fakeRes, { recursive: true });
    fs.writeFileSync(path.join(fakeInstall, 'Antigravity.exe'), '');

    const staleBlock = [
        '/* --- ANTIGRAVITY CHINESE LOCALIZATION START --- */',
        '/* ANTIGRAVITY PRIVATE LOCALE: zh-CN */',
        '/* ANTIGRAVITY BRAND: Antigravity */',
        '(() => { window.__agCnRuntimeStart = () => {}; const map = new Map(Object.entries({"Model":"模型"})); })();',
        '/* --- ANTIGRAVITY CHINESE LOCALIZATION END --- */'
    ].join('\n');
    const asarPath = path.join(fakeRes, 'app.asar');
    writeArchive(asarPath, { 'dist/preload.js': { body: '// base\n' + staleBlock } });

    assert.equal(ensure.isLocalized(asarPath), true);
    assert.equal(ensure.isLocalizationCurrent(asarPath), false);

    // Status check without --fix returns 2 when payload is outdated; --launch without --fix still launches and returns 0
    assert.equal(ensure.main([`--install-dir=${fakeInstall}`, '--brand-title=english'], {
        platform: 'win32',
        execFileSync: () => 'INFO: No tasks.\r\n'
    }), 2);
    let launchedWithoutFix = false;
    assert.equal(ensure.main(['--launch', `--install-dir=${fakeInstall}`, '--brand-title=english'], {
        platform: 'win32',
        execFileSync: () => 'INFO: No tasks.\r\n',
        spawn: () => {
            launchedWithoutFix = true;
            return { unref() {} };
        }
    }), 0);
    assert.equal(launchedWithoutFix, true);

    const freshBlock = ensure.buildExpectedInjectedBlock();
    let reInjected = false;
    let launched = false;
    const code = ensure.main(['--fix', '--launch', `--install-dir=${fakeInstall}`, '--brand-title=english'], {
        platform: 'win32',
        execFileSync: () => 'INFO: No tasks.\r\n',
        spawnSync: () => {
            reInjected = true;
            writeArchive(asarPath, { 'dist/preload.js': { body: '// base\n' + freshBlock } });
            return { status: 0 };
        },
        spawn: () => {
            launched = true;
            return { unref() {} };
        }
    });
    assert.equal(code, 0);
    assert.equal(reInjected, true);
    assert.equal(launched, true);
    assert.equal(ensure.isLocalizationCurrent(asarPath), true);
});

test('Linux native support detects install dirs, wrappers, /proc PIDs, and XDG caches', t => {
    const repoRoot = path.resolve(__dirname, '..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-linux-support-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const engine = require(path.join(repoRoot, 'localization_engine.js'));

    const fakeInstall = path.join(root, 'opt', 'antigravity');
    const fakeRes = path.join(fakeInstall, 'resources');
    fs.mkdirSync(fakeRes, { recursive: true });
    writeArchive(path.join(fakeRes, 'app.asar'), { 'dist/preload.js': { body: '// original' } });
    const fakeBin = path.join(fakeInstall, 'antigravity');
    fs.writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8');

    const wrapperPath = path.join(root, 'wrapper-antigravity');
    const wrapperTarget = process.platform === 'win32' ? '/opt/antigravity-test' : fakeInstall;
    fs.writeFileSync(wrapperPath, `#!/bin/bash\nAPP_DIR="${wrapperTarget}"\nexec "$APP_DIR/antigravity" "$@"\n`, 'utf8');
    const wrapperDirs = engine.extractLinuxDirsFromWrapper(wrapperPath);
    assert.ok(wrapperDirs.includes(wrapperTarget));

    const desktopPath = path.join(root, 'antigravity.desktop');
    fs.writeFileSync(desktopPath, `[Desktop Entry]\nName=Antigravity\nExec="${wrapperPath}" %U\n`, 'utf8');
    const desktopDirs = engine.extractLinuxDirsFromDesktopFile(desktopPath);
    assert.ok(desktopDirs.includes(wrapperTarget));

    assert.equal(engine.resolveLinuxAppRoot(fakeRes), path.resolve(fakeInstall));
    assert.equal(engine.findLinuxExecutable(fakeInstall), fakeBin);
    assert.equal(engine.findLinuxExecutable(fakeRes), fakeBin);

    if (process.platform === 'linux') {
        assert.equal(engine.canRestartApp(fakeInstall), true);
        assert.equal(engine.canRestartApp(path.join(root, 'empty-dir')), false);

        const prevEnvDir = process.env.ANTIGRAVITY_INSTALL_DIR;
        process.env.ANTIGRAVITY_INSTALL_DIR = fakeInstall;
        t.after(() => {
            if (prevEnvDir === undefined) delete process.env.ANTIGRAVITY_INSTALL_DIR;
            else process.env.ANTIGRAVITY_INSTALL_DIR = prevEnvDir;
        });
        assert.equal(engine.detectInstallationDir(), path.resolve(fakeInstall));

        const fakeProc = path.join(root, 'proc');
        const otherInstall = path.join(root, 'other', 'antigravity');
        fs.mkdirSync(otherInstall, { recursive: true });
        const otherBin = path.join(otherInstall, 'antigravity');
        fs.writeFileSync(otherBin, '', 'utf8');
        fs.mkdirSync(path.join(fakeProc, '424242'), { recursive: true });
        fs.mkdirSync(path.join(fakeProc, '424243'), { recursive: true });
        fs.mkdirSync(path.join(fakeProc, '424244'), { recursive: true });
        fs.symlinkSync(fakeBin, path.join(fakeProc, '424242', 'exe'));
        fs.symlinkSync(otherBin, path.join(fakeProc, '424243', 'exe'));
        fs.symlinkSync('/bin/sh', path.join(fakeProc, '424244', 'exe'));
        assert.deepEqual(engine.findLinuxAppPids(fakeInstall, fakeProc), [424242]);
        assert.deepEqual(engine.findLinuxAppPids(fakeRes, fakeProc), [424242]);

        const fakeConfig = path.join(root, 'xdg-config');
        const topCache = path.join(fakeConfig, 'Antigravity', 'Code Cache');
        const partCache = path.join(fakeConfig, 'Antigravity', 'Partitions', 'hub-browser-1', 'Cache');
        const lowerCache = path.join(fakeConfig, 'antigravity', 'GPUCache');
        const keepData = path.join(fakeConfig, 'Antigravity', 'Partitions', 'hub-browser-1', 'Local Storage');
        for (const d of [topCache, partCache, lowerCache, keepData]) {
            fs.mkdirSync(d, { recursive: true });
            fs.writeFileSync(path.join(d, 'dummy.bin'), 'x');
        }
        const prevXdg = process.env.XDG_CONFIG_HOME;
        process.env.XDG_CONFIG_HOME = fakeConfig;
        t.after(() => {
            if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
            else process.env.XDG_CONFIG_HOME = prevXdg;
        });
        engine.cleanElectronCache();
        assert.equal(fs.existsSync(topCache), false);
        assert.equal(fs.existsSync(partCache), false);
        assert.equal(fs.existsSync(lowerCache), false);
        assert.equal(fs.existsSync(keepData), true);
    }

    const linuxRootScript = [
        "const fs = require('fs');",
        "Object.defineProperty(process, 'platform', { value: 'linux' });",
        "Object.defineProperty(process, 'getuid', { value: () => 0, configurable: true });",
        "fs.accessSync = () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; };",
        "const { ensureWritePermission } = require('./localization_engine');",
        "process.stdout.write('RESULT=' + ensureWritePermission('/opt/antigravity/resources'));"
    ].join('\n');
    const linuxRootRes = childProcess.spawnSync(process.execPath, ['-e', linuxRootScript], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(linuxRootRes.status, 0, linuxRootRes.stderr);
    const linuxRootOut = `${linuxRootRes.stdout}\n${linuxRootRes.stderr}`;
    assert.match(linuxRootOut, /RESULT=false/);
    assert.doesNotMatch(linuxRootOut, /App 管理|Cmd\+Q/);
});

test('menu translation covers v2.35.1 View/Edit items (Reload, Substitutions, Speech)', () => {
    const sample = [
        "const electron_1 = { Menu: { setApplicationMenu(m) { this.applied = m; } } };",
        "const menu = { items: [",
        "  { label: 'View', submenu: { items: [{ label: 'Reload' }, { label: 'Force Reload' }] } },",
        "  { label: 'Edit', submenu: { items: [",
        "    { label: 'Substitutions', submenu: { items: [{ label: 'Smart Quotes' }, { label: 'Text Replacement' }] } },",
        "    { label: 'Speech', submenu: { items: [{ label: 'Start Speaking' }, { label: 'Stop Speaking' }] } }",
        "  ] } }",
        "] };",
        "electron_1.Menu.setApplicationMenu(menu);",
        "module.exports = menu;"
    ].join('\n');
    const mod = { exports: {} };
    vm.runInNewContext(patchMenuJs(sample), { module: mod, console: { log() {}, warn() {} } });
    const out = [];
    const walk = items => items.forEach(i => { out.push(i.label); if (i.submenu) walk(i.submenu.items); });
    walk(mod.exports.items);
    assert.deepEqual(out, ['视图', '重新加载', '强制重新加载', '编辑', '替换', '智能引号', '文本替换', '语音', '开始朗读', '停止朗读']);
});

test('main-process patches cover v2.35.1 SSH remote flow, passkey window and WSL messages', () => {
    const { MAIN_PROCESS_PATCH_TARGETS } = require('../src/main_patches');
    for (const rel of ['dist/remote/sshArgs.js', 'dist/remote/sshConnection.js', 'dist/remote/sshDestination.js', 'dist/remote/sshConfigHosts.js',
        'dist/remote/sshBridge.js', 'dist/remote/sshErrorText.js', 'dist/wsl.js', 'dist/cablev2.js', 'dist/qrEncoder.js', 'dist/browserStream/capturePage.js']) {
        assert.ok(MAIN_PROCESS_PATCH_TARGETS.includes(rel), `${rel} 必须列入主进程补丁目标`);
    }

    const argsSrc = [
        "exports.LINUX_HOST_NEEDED = 'Antigravity needs a Linux host on x64 or arm64 with glibc 2.26 or newer.';",
        'function describe(code, prompts) {',
        '    switch (code) {',
        "        case 'CONNECTION_FAILED':",
        "            return `Couldn't connect to the SSH host. Check its name, your network and ssh config (e.g. a ProxyCommand), and that ssh to it works in a terminal${prompts === 'no' ? ' without a prompt' : ''}.`;",
        "        case 'UNSUPPORTED_HOST':",
        "            return `The SSH host isn't supported. ${exports.LINUX_HOST_NEEDED} Windows and macOS hosts aren't supported yet.`;",
        '        default:',
        "            return `Couldn't connect to the SSH host (${String(code)}).`;",
        '    }',
        '}',
        'return describe;'
    ].join('\n');
    const describeSc = new Function('exports', patchMainProcessModule('dist/remote/sshArgs.js', argsSrc))({});
    assert.equal(describeSc('CONNECTION_FAILED', 'yes'), '无法连接到 SSH 主机。请检查主机名、网络和 ssh 配置（例如 ProxyCommand），并确认在终端中可以用 ssh 连接到该主机。');
    assert.equal(describeSc('UNSUPPORTED_HOST'), '不支持该 SSH 主机。Antigravity 需要使用 glibc 2.26 或更高版本、x64 或 arm64 架构的 Linux 主机。目前尚不支持 Windows 和 macOS 主机。');
    assert.equal(describeSc('WEIRD'), '无法连接到 SSH 主机（WEIRD）。');

    const connSrc = [
        'function describeExit(code, signal, lastLine) {',
        '    const how = signal ? `signal ${signal}` : `exit code ${code}`;',
        '    return lastLine',
        '        ? `ssh exited (${how}): ${(0, types_1.sanitizeRemoteText)(lastLine, 300)}`',
        '        : `ssh exited (${how}).`;',
        '}',
        'function status(label) { return `Downloading the Antigravity server on ${label}…`; }',
        'return { describeExit, status };'
    ].join('\n');
    const connPatched = patchMainProcessModule('dist/remote/sshConnection.js', connSrc);
    const conn = new Function('types_1', connPatched)({ sanitizeRemoteText: s => s });
    assert.equal(conn.describeExit(255, null, ''), 'ssh 已退出（退出代码 255）。');
    assert.equal(conn.describeExit(null, 'SIGTERM', 'Connection reset'), 'ssh 已退出（信号 SIGTERM）：Connection reset');
    assert.equal(conn.status('devbox'), '正在 devbox 上下载 Antigravity 服务器…');
    assert.equal(patchMainProcessModule('dist/remote/sshConnection.js', connPatched), connPatched, '重复应用不得再改动');

    const cfgSrc = [
        'const invalid = (problem) => new Error(`The SSH config file ${problem}`);',
        'const NOT_CONFIG = "isn\'t an SSH config file";',
        "const CHOOSE_CONFIG = 'Choose a file of ssh settings, such as ~/.ssh/config.';",
        'const notConfig = (why) => ({ what: NOT_CONFIG, why, fix: CHOOSE_CONFIG });',
        'const BINARY = notConfig("it\'s a binary file");',
        'function describeSshConfigProblem(file, { what, why, fix }) {',
        '    return `${file} ${what}: ${why}. ${fix}`;',
        '}',
        "const shown = 'cfg';",
        "return [describeSshConfigProblem('/bin/ls', BINARY), invalid(`must be an absolute path (got ${shown}).`).message, invalid(`${shown} doesn't exist or can't be read.`).message];"
    ].join('\n');
    assert.deepEqual(new Function(patchMainProcessModule('dist/remote/sshConfigHosts.js', cfgSrc))(), [
        '/bin/ls 不是 SSH 配置文件：这是二进制文件。请选择 ssh 配置文件，例如 ~/.ssh/config。',
        'SSH 配置文件必须是绝对路径（当前为 cfg）。',
        'SSH 配置文件（cfg）不存在或无法读取。'
    ]);

    const errSrc = [
        "function logPath() { return '/tmp/main.log'; }",
        'function codeAndLogs(err) { return `Error code: ${err.code}\\nLogs: ${logPath()}`; }',
        'function detailOf(err, label) { const text = err.message; return err.reportedByRemote ? `${label} reported: ${text}` : text; }',
        'return { codeAndLogs, detailOf };'
    ].join('\n');
    const errSc = new Function(patchMainProcessModule('dist/remote/sshErrorText.js', errSrc))();
    assert.equal(errSc.codeAndLogs({ code: 'UNKNOWN' }), '错误代码：UNKNOWN\n日志：/tmp/main.log');
    assert.equal(errSc.detailOf({ reportedByRemote: true, message: 'disk full' }, 'devbox'), 'devbox 报告：disk full');

    const rm = patchMainProcessModule('dist/remote/remoteManager.js', [
        "title: 'Could not restart the SSH server',",
        "this.reportError(err, entry.label, 'Could not restart the SSH server', win);",
        "this.reportError(err, entry.label, 'Could not stop the SSH server', win);",
        "this.reportError(err, entry.label, 'Sign-in failed', win);",
        "throw new types_1.RemoteError('CANCELLED', 'Connection cancelled.');"
    ].join('\n'));
    assert.equal(rm.split('无法重启 SSH 服务器').length - 1, 2);
    for (const zh of ["'无法停止 SSH 服务器'", "'登录失败'", "'连接已取消。'"]) assert.ok(rm.includes(zh), zh);

    const wslMain = patchMainProcessModule('dist/main.js', 'const msg = `Failed to install the server into WSL distro "${WSL_DISTRO}":\\n${err.message}`;');
    assert.ok(wslMain.includes('`无法将服务器安装到 WSL 发行版“${WSL_DISTRO}”：\\n${err.message}`'));
    const cable = patchMainProcessModule('dist/cablev2.js', "<html lang=\"en\"><title>Passkeys</title> updateStatus('Connecting to your device…')");
    assert.equal(cable, "<html lang=\"en\"><title>通行密钥</title> updateStatus('正在连接到您的设备…')");
});

test('patchMenuJs translates Unicode ellipsis, Reload, Speech, Fullscreen and Window menu items', () => {
    const menuOrig = "electron_1.Menu.setApplicationMenu(menu);";
    const patched = patchMenuJs(menuOrig);
    const menuObj = {
        items: [
            { label: 'Settings…' },
            { label: 'Check for Updates…' },
            { label: 'Reload' },
            { label: 'Force Reload' },
            { label: 'Speech', submenu: { items: [{ label: 'Start Speaking' }, { label: 'Stop Speaking' }] } },
            { label: 'Toggle Fullscreen' },
            { label: 'Enter Full Screen' },
            { label: 'Emoji & Symbols' }
        ]
    };
    const ctx = {
        menu: menuObj,
        electron_1: { Menu: { setApplicationMenu() {} } }
    };
    vm.runInNewContext(patched, ctx);
    assert.equal(menuObj.items[0].label, '设置...');
    assert.equal(menuObj.items[1].label, '检查更新...');
    assert.equal(menuObj.items[2].label, '重新加载');
    assert.equal(menuObj.items[3].label, '强制重新加载');
    assert.equal(menuObj.items[4].label, '语音');
    assert.equal(menuObj.items[4].submenu.items[0].label, '开始朗读');
    assert.equal(menuObj.items[4].submenu.items[1].label, '停止朗读');
    assert.equal(menuObj.items[5].label, '切换全屏');
    assert.equal(menuObj.items[6].label, '进入全屏');
    assert.equal(menuObj.items[7].label, '表情与符号');
});

test('patchPreloadJs is idempotent on re-injection and preserves trailing third-party code after signatureEnd', () => {
    const startSig = '// --- ANTIGRAVITY CHINESE LOCALIZATION START ---';
    const endSig = '// --- ANTIGRAVITY CHINESE LOCALIZATION END ---';
    const payloadV1 = `${startSig}\n(() => { globalThis.__v = 1; })();\n${endSig}`;
    const payloadV2 = `${startSig}\n(() => { globalThis.__v = 2; })();\n${endSig}`;

    const orig = 'const electron = require("electron");\nconsole.log("init");';
    const once = patchPreloadJs(orig, payloadV1, startSig, endSig);
    const twice = patchPreloadJs(once, payloadV1, startSig, endSig);
    assert.equal(twice, once, 'Re-injecting the same payload must be strictly idempotent');
    assert.equal(twice.split(startSig).length - 1, 1);

    const withThirdPartyTail = `${once}\n// Third-party preload appendix\nelectron.contextBridge.exposeInMainWorld("thirdPartyAPI", {});`;
    const upgraded = patchPreloadJs(withThirdPartyTail, payloadV2, startSig, endSig);
    assert.equal(upgraded.split(startSig).length - 1, 1, 'Upgraded preload must contain exactly one localization block');
    assert.ok(upgraded.includes('__v = 2'), 'Upgraded preload must contain new payload');
    assert.equal(upgraded.includes('__v = 1'), false, 'Old payload must be removed');
    assert.ok(upgraded.includes('thirdPartyAPI'), 'Trailing third-party code after signatureEnd must be preserved');
    assert.doesNotThrow(() => new vm.Script(upgraded, { filename: 'preload-upgraded.js' }));
});

test('patchUpdaterJs autoheal hook is idempotent, converts explicit update to silent+relaunch, and falls back safely', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-updater-hook-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const repoDir = path.join(root, 'repo');
    const installDir = path.join(root, 'app');
    const fakeNode = path.join(root, 'node.exe');
    fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'scripts', 'ensure_localized.js'), '// ensure');
    fs.writeFileSync(path.join(repoDir, 'localization_engine.js'), '// engine');
    fs.writeFileSync(fakeNode, 'fake-node');
    fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'localized-asar-payload');

    const baseSrc = `
        const MenuUpdateStep = {};
        MenuUpdateStep["CheckForUpdates"] = "Check for Updates";
        MenuUpdateStep["RestartToUpdate"] = "Restart to Update";
    `;
    const once = patchUpdaterJs(baseSrc, { repoRoot: repoDir, nodePath: fakeNode });
    const twice = patchUpdaterJs(once, { repoRoot: repoDir, nodePath: fakeNode });
    assert.equal(twice, once, 'patchUpdaterJs must be idempotent when re-applied');
    assert.equal(once.split('/* --- UPDATER AUTOHEAL START --- */').length - 1, 1);
    assert.doesNotThrow(() => new vm.Script(once, { filename: 'updater-patched.js' }));

    const runHook = ({ origReturn = true, spawnPid = 4242, removeEnsure = false } = {}) => {
        if (removeEnsure) fs.rmSync(path.join(repoDir, 'scripts', 'ensure_localized.js'), { force: true });
        const origCalls = [];
        const spawned = [];
        const killed = [];
        const fakeUpdater = {
            quitAndInstallCalled: false,
            installerPath: 'C:\\Users\\test\\AppData\\Local\\antigravity-updater\\pending\\Antigravity-x64.exe',
            install(isSilent, isForceRunAfter) {
                origCalls.push({ isSilent, isForceRunAfter });
                return origReturn;
            }
        };
        const fakeRequire = (id) => {
            if (id === 'electron-updater') return { autoUpdater: fakeUpdater };
            if (id === 'original-fs' || id === 'fs') return fs;
            if (id === 'path') return path;
            if (id === 'child_process') {
                return {
                    spawn(exe, args, opts) {
                        spawned.push({ exe, args, opts });
                        return { pid: spawnPid, on() {}, unref() {} };
                    }
                };
            }
            throw new Error(`Unexpected require: ${id}`);
        };
        const fakeProcess = {
            platform: 'win32',
            argv: ['Antigravity.exe'],
            pid: 9999,
            execPath: path.join(installDir, 'Antigravity.exe'),
            env: { APPDATA: path.join(root, 'empty-appdata') },
            kill(pid) { killed.push(pid); }
        };
        vm.runInNewContext(once, { require: fakeRequire, process: fakeProcess, console });
        return { fakeUpdater, origCalls, spawned, killed };
    };

    const explicit = runHook();
    assert.equal(explicit.fakeUpdater.install(false, true), true);
    assert.equal(explicit.spawned.length, 1);
    assert.equal(explicit.spawned[0].exe, fakeNode);
    assert.ok(explicit.spawned[0].args.includes('--after-update'));
    assert.ok(explicit.spawned[0].args.includes('--relaunch'));
    assert.ok(explicit.spawned[0].args.includes('--pre-asar'));
    assert.equal(explicit.spawned[0].opts.detached, true);
    assert.equal(explicit.spawned[0].opts.windowsHide, true);
    assert.deepEqual(explicit.origCalls, [{ isSilent: true, isForceRunAfter: false }]);

    const onQuit = runHook();
    assert.equal(onQuit.fakeUpdater.install(true, false), true);
    assert.equal(onQuit.spawned.length, 1);
    assert.equal(onQuit.spawned[0].args.includes('--relaunch'), false);
    assert.deepEqual(onQuit.origCalls, [{ isSilent: true, isForceRunAfter: false }]);

    const failedOrig = runHook({ origReturn: false, spawnPid: 7788 });
    assert.equal(failedOrig.fakeUpdater.install(false, true), false);
    assert.deepEqual(failedOrig.killed, [7788]);

    const missing = runHook({ removeEnsure: true });
    assert.equal(missing.fakeUpdater.install(false, true), true);
    assert.equal(missing.spawned.length, 0);
    assert.deepEqual(missing.origCalls, [{ isSilent: false, isForceRunAfter: true }]);
});

test('ensure_localized --after-update waits for NSIS, retries healing in Simplified Chinese, and always relaunches safely', async t => {
    const ensure = require('../scripts/ensure_localized');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-after-update-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const installDir = path.join(root, 'antigravity');
    const asarPath = path.join(installDir, 'resources', 'app.asar');
    fs.mkdirSync(path.dirname(asarPath), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'Antigravity.exe'), 'exe');
    fs.writeFileSync(asarPath, 'old-localized-asar');

    const logs = [];
    const logger = { log: m => logs.push(m), error: m => logs.push(`ERR:${m}`) };

    let tick = 0;
    let fakeNow = 1000;
    let healAttempts = 0;
    let launched = 0;
    const preStat = fs.statSync(asarPath);
    const parsed = ensure.parseArgs([
        '--after-update',
        '--install-dir', installDir,
        '--parent-pid', '1234',
        '--pre-asar', `${preStat.size}:${preStat.mtimeMs}`,
        '--installer', 'C:\\temp\\Antigravity-x64.exe',
        '--relaunch',
        '--poll-ms', '50',
        '--timeout-ms', '10000'
    ]);

    const code = await ensure.runAfterUpdate(parsed, {
        logger,
        stableMs: 100,
        retryDelayMs: 10,
        now: () => fakeNow,
        sleep: async (ms) => {
            fakeNow += ms;
            tick++;
            if (tick === 2) {
                fs.writeFileSync(asarPath, 'new-official-asar-v2.38.0');
            }
        },
        isPidAlive: () => tick < 1,
        hasUpdaterProcessRunning: () => tick >= 1 && tick <= 2,
        isRunning: () => false,
        isLocalized: (p) => fs.readFileSync(p, 'utf8').includes('LOCALIZED_OK'),
        spawnSync: (_exe, args) => {
            healAttempts++;
            assert.ok(args.includes('--no-kill'));
            assert.equal(args[args.indexOf('--brand-title') + 1], 'english');
            assert.equal(args.includes('--tw'), false);
            if (healAttempts === 1) return { status: 1, stderr: 'EBUSY transient lock' };
            fs.writeFileSync(asarPath, 'LOCALIZED_OK');
            return { status: 0, stdout: 'ok', stderr: '' };
        },
        launch: () => { launched++; return true; }
    });

    assert.equal(code, 0);
    assert.equal(healAttempts, 2);
    assert.equal(launched, 1);

    fs.writeFileSync(asarPath, 'new-official-asar-unhealable');
    let fallbackLaunched = 0;
    let failNow = 1000;
    const failCode = await ensure.runAfterUpdate(parsed, {
        logger,
        stableMs: 0,
        retryDelayMs: 1,
        maxAttempts: 2,
        now: () => failNow,
        sleep: async (ms) => { failNow += ms; },
        isPidAlive: () => false,
        hasUpdaterProcessRunning: () => false,
        isRunning: () => false,
        isLocalized: () => false,
        spawnSync: () => ({ status: 1, stderr: 'EACCES' }),
        launch: () => { fallbackLaunched++; return true; }
    });
    assert.equal(failCode, 1);
    assert.equal(fallbackLaunched, 1);

    assert.equal(
        ensure.hasUpdaterProcessRunning('C:\\cache\\Antigravity-x64.exe', () => '"explorer.exe","100"\r\n"Antigravity-x64.exe","200"\r\n'),
        true
    );
    assert.equal(
        ensure.hasUpdaterProcessRunning('C:\\cache\\Antigravity-x64.exe', () => '"explorer.exe","100"\r\n"node.exe","200"\r\n'),
        false
    );
});

test('Windows relaunch sets spawn cwd to installDir so installer folder is not locked', async t => {
    const repoRoot = path.resolve(__dirname, '..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-win-cwd-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const fakeInstall = path.join(root, 'AppInstall');
    const fakeRes = path.join(fakeInstall, 'resources');
    const fakeAppData = path.join(root, 'AppData');
    fs.mkdirSync(fakeRes, { recursive: true });
    fs.writeFileSync(path.join(fakeInstall, 'Antigravity.exe'), '', 'utf8');
    writeArchive(path.join(fakeRes, 'app.asar'), { 'dist/preload.js': { body: '// original' } });

    const enginePath = path.join(repoRoot, 'localization_engine.js');
    const source = fs.readFileSync(enginePath, 'utf8').replace(/\bmain\(\);\s*$/, '');
    const spawned = [];
    let tasklistCalls = 0;

    const ctx = vm.createContext({
        __dirname: repoRoot,
        __filename: enginePath,
        Buffer,
        Atomics: { wait() {} },
        Int32Array,
        SharedArrayBuffer,
        console: { log() {}, warn() {}, error() {} },
        process: {
            argv: [process.execPath, enginePath, `--install-dir=${fakeInstall}`, '--brand-title=english'],
            platform: 'win32',
            versions: { node: process.versions.node },
            env: { ...process.env, APPDATA: fakeAppData, LOCALAPPDATA: fakeAppData },
            execPath: process.execPath,
            exit(code) { throw new Error(`unexpected exit(${code})`); }
        },
        require(name) {
            if (name === 'child_process' || name === 'node:child_process') {
                return {
                    execSync(cmd) {
                        if (String(cmd).startsWith('tasklist')) {
                            return tasklistCalls++ === 0 ? 'Antigravity.exe               1234 Console\r\n' : '';
                        }
                        return '';
                    },
                    execFileSync() { return ''; },
                    spawn(exe, args, opts) {
                        spawned.push({ exe, args, opts });
                        return { unref() {} };
                    }
                };
            }
            if (name.startsWith('./') || name.startsWith('../')) {
                return require(path.resolve(repoRoot, name));
            }
            return require(name);
        }
    });

    vm.runInContext(source, ctx, { filename: enginePath });
    await ctx.main();

    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].exe, path.join(fakeInstall, 'Antigravity.exe'));
    assert.equal(spawned[0].opts.detached, true);
    assert.equal(spawned[0].opts.stdio, 'ignore');
    assert.equal(spawned[0].opts.cwd, path.resolve(fakeInstall));
});

test('PR #75 Windows safe launch args allowlist, detection, ensure_localized forwarding, and updater hook forwarding', async t => {
    const repoRoot = path.resolve(__dirname, '..');
    const { isSafeLaunchArg, extractSafeLaunchArgsFromArgv, patchUpdaterJs } = require(path.join(repoRoot, 'src', 'main_patches.js'));
    const engine = require(path.join(repoRoot, 'localization_engine.js'));
    const ensure = require(path.join(repoRoot, 'scripts', 'ensure_localized.js'));

    // 1. Strict allowlist validation
    assert.equal(isSafeLaunchArg('--remote-debugging-port=9222'), true);
    assert.equal(isSafeLaunchArg('--remote-debugging-address=127.0.0.1'), true);
    assert.equal(isSafeLaunchArg('--remote-debugging-address=localhost'), true);
    assert.equal(isSafeLaunchArg('--remote-debugging-address=::1'), true);
    assert.equal(isSafeLaunchArg('--force-device-scale-factor=1.5'), true);
    assert.equal(isSafeLaunchArg('--remote-debugging-port=70000'), false);
    assert.equal(isSafeLaunchArg('--remote-debugging-address=0.0.0.0'), false);
    assert.equal(isSafeLaunchArg('--force-device-scale-factor=0'), false);
    assert.equal(isSafeLaunchArg('--user-data-dir=C:\\evil'), false);
    assert.equal(isSafeLaunchArg('--proxy-server=http://127.0.0.1:8080'), false);

    assert.deepEqual(
        extractSafeLaunchArgsFromArgv([
            '--remote-debugging-port', '9222',
            '--remote-debugging-address=127.0.0.1',
            '--remote-debugging-port=9222',
            '--user-data-dir=C:\\ignored',
            '--force-device-scale-factor', '1.25'
        ]),
        [
            '--remote-debugging-port=9222',
            '--remote-debugging-address=127.0.0.1',
            '--force-device-scale-factor=1.25'
        ]
    );

    // 2. Command line parsing & Linux-safe mocked Windows detection
    assert.deepEqual(
        engine.extractSafeLaunchArgsFromCommandLine('"C:\\Program Files\\Antigravity\\Antigravity.exe" --remote-debugging-port=9222 --force-device-scale-factor 2 --type=main'),
        ['--remote-debugging-port=9222', '--force-device-scale-factor=2']
    );

    const fakeInstall = path.resolve(os.tmpdir(), 'ag2cn-win-args-test');
    const mockCim = JSON.stringify([
        {
            ExecutablePath: path.join(fakeInstall, 'Antigravity.exe'),
            CommandLine: `"${path.join(fakeInstall, 'Antigravity.exe')}" --remote-debugging-port=9333 --type=renderer`
        },
        {
            ExecutablePath: path.join(fakeInstall, 'Antigravity.exe'),
            CommandLine: `"${path.join(fakeInstall, 'Antigravity.exe')}" --remote-debugging-port=9222 --force-device-scale-factor=1.5`
        }
    ]);
    assert.deepEqual(
        engine.detectRunningWindowsLaunchArgs(fakeInstall, () => mockCim, 'win32'),
        ['--remote-debugging-port=9222', '--force-device-scale-factor=1.5']
    );
    assert.deepEqual(
        engine.detectRunningWindowsLaunchArgs(fakeInstall, () => mockCim, 'linux'),
        []
    );

    // 3. ensure_localized parseArgs --launch-arg validation and launch forwarding
    const parsed = ensure.parseArgs([
        '--after-update', '--relaunch',
        '--launch-arg=--remote-debugging-port=9222',
        '--launch-arg', '--force-device-scale-factor=1.25',
        '--launch-arg=--remote-debugging-port=9222'
    ]);
    assert.deepEqual(parsed.launchArgs, ['--remote-debugging-port=9222', '--force-device-scale-factor=1.25']);
    assert.throws(() => ensure.parseArgs(['--launch-arg=--proxy-server=http://127.0.0.1:8080']), /白名单/);
    assert.throws(() => ensure.parseArgs(['--launch-arg=']), /不能为空/);

    // 4. Updater auto-heal hook forwards safe launch args when relaunching
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag2cn-hook-args-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const appDir = path.join(root, 'App');
    fs.mkdirSync(path.join(appDir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'resources', 'app.asar'), 'dummy', 'utf8');
    const patchedUpdater = patchUpdaterJs(
        "MenuUpdateStep[\"CheckForUpdates\"] = \"Check for Updates\";",
        { repoRoot, nodePath: process.execPath }
    );
    const spawnedCalls = [];
    const fakeUpdater = {
        installerPath: path.join(root, 'setup.exe'),
        quitAndInstallCalled: false,
        install() { return true; }
    };
    const hookCtx = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        process: {
            platform: 'win32',
            pid: 4321,
            execPath: path.join(appDir, 'Antigravity.exe'),
            argv: [
                path.join(appDir, 'Antigravity.exe'),
                '--remote-debugging-port=9222',
                '--user-data-dir=C:\\nope',
                '--force-device-scale-factor', '1.5'
            ],
            kill() {}
        },
        require(name) {
            if (name === 'electron-updater') return { autoUpdater: fakeUpdater };
            if (name === 'child_process') {
                return {
                    spawn(exe, args, opts) {
                        spawnedCalls.push({ exe, args, opts });
                        return { pid: 9999, on() {}, unref() {} };
                    }
                };
            }
            if (name === 'original-fs' || name === 'fs') return fs;
            if (name === 'path') return path;
            return require(name);
        }
    });
    vm.runInContext(`const MenuUpdateStep = {};\n${patchedUpdater}`, hookCtx);
    fakeUpdater.install(false, true);
    assert.equal(spawnedCalls.length, 1);
    assert.ok(spawnedCalls[0].args.includes('--relaunch'));
    assert.ok(spawnedCalls[0].args.includes('--launch-arg=--remote-debugging-port=9222'));
    assert.ok(spawnedCalls[0].args.includes('--launch-arg=--force-device-scale-factor=1.5'));
    assert.equal(spawnedCalls[0].args.some(a => a.includes('user-data-dir')), false);
});
