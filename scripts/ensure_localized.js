/**
 * ensure_localized.js — 启动前自检汉化（Windows）
 *
 * 背景：Antigravity 自带 electron-updater，autoDownload=true 且 autoInstallOnAppQuit=true，
 * 退出软件时会静默安装已下载的更新包并整包替换 resources\app.asar，汉化随之丢失。
 *
 * 用法：
 *   node scripts/ensure_localized.js                 # 仅检查并报告状态
 *   node scripts/ensure_localized.js --fix           # 未汉化且软件未运行时自动重新注入
 *   node scripts/ensure_localized.js --fix --launch  # 自动修复后启动 Antigravity
 * 支持 --brand-title english、--install-dir <dir>（不支持 --huifu）。
 * 退出码：0 = 已汉化（或已修复）；2 = 未汉化且未修复；1 = 出错或修复失败。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const child_process = require('child_process');
const { readAsarLayout } = require('../src/asar_patcher');
const { isSafeLaunchArg } = require('../src/main_patches');

const ROOT = path.resolve(__dirname, '..');
const SIGNATURE_START = '/* --- ANTIGRAVITY CHINESE LOCALIZATION START --- */';
const SIGNATURE_END = '/* --- ANTIGRAVITY CHINESE LOCALIZATION END --- */';
const LOCALE_MARKER = '/* ANTIGRAVITY PRIVATE LOCALE: zh-CN */';
const BRAND_MARKER = '/* ANTIGRAVITY BRAND: Antigravity */';

function createLogger() {
    return { log: (...args) => console.log(...args), error: (...args) => console.error(...args) };
}

function parseArgs(argv) {
    let fix = false;
    let launchApp = false;
    let installDir = null;
    let afterUpdate = false;
    let parentPid = null;
    let preAsar = null;
    let installerPath = null;
    let relaunch = false;
    let timeoutMs = 300000;
    let pollMs = 500;
    const launchArgs = [];
    const seenLaunchArgs = new Set();
    const passthrough = [];

    const readValue = (flag, idx) => {
        if (idx + 1 >= argv.length || !argv[idx + 1] || argv[idx + 1].startsWith('--')) {
            throw new Error(`${flag} 缺少有效的参数值！`);
        }
        return argv[idx + 1];
    };

    const addLaunchArg = (raw) => {
        const trimmed = String(raw || '').trim();
        if (!isSafeLaunchArg(trimmed)) {
            throw new Error(`--launch-arg 参数值不在安全白名单内: ${trimmed}`);
        }
        if (!seenLaunchArgs.has(trimmed)) {
            seenLaunchArgs.add(trimmed);
            launchArgs.push(trimmed);
        }
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--fix') {
            fix = true;
        } else if (arg === '--launch') {
            launchApp = true;
        } else if (arg === '--after-update') {
            afterUpdate = true;
        } else if (arg === '--relaunch') {
            relaunch = true;
        } else if (arg === '--launch-arg') {
            if (i + 1 >= argv.length || !argv[i + 1]) {
                throw new Error('--launch-arg 缺少有效的参数值！');
            }
            addLaunchArg(argv[++i]);
        } else if (arg.startsWith('--launch-arg=')) {
            const val = arg.slice('--launch-arg='.length);
            if (!val) throw new Error('--launch-arg= 参数值不能为空！');
            addLaunchArg(val);
        } else if (arg === '--parent-pid') {
            const val = Number.parseInt(readValue('--parent-pid', i++), 10);
            if (!Number.isInteger(val) || val <= 0) throw new Error('--parent-pid 必须为正整数！');
            parentPid = val;
        } else if (arg === '--pre-asar') {
            preAsar = readValue('--pre-asar', i++);
        } else if (arg === '--installer') {
            installerPath = readValue('--installer', i++);
        } else if (arg === '--timeout-ms') {
            const val = Number.parseInt(readValue('--timeout-ms', i++), 10);
            if (!Number.isInteger(val) || val <= 0) throw new Error('--timeout-ms 必须为正整数！');
            timeoutMs = val;
        } else if (arg === '--poll-ms') {
            const val = Number.parseInt(readValue('--poll-ms', i++), 10);
            if (!Number.isInteger(val) || val < 50) throw new Error('--poll-ms 必须为 >= 50 的整数！');
            pollMs = val;
        } else if (arg === '--tw' || arg.startsWith('--tw=')) {
            throw new Error('本仓库仅支持简体中文，不支持 --tw。');
        } else if (arg === '--sc') {
            // Legacy Simplified flag is a no-op.
        } else if (arg === '--huifu') {
            throw new Error('ensure_localized.js 不支持 --huifu 参数；如需卸载恢复英文原版，请直接运行 localization_engine.js --huifu。');
        } else if (arg === '--install-dir') {
            if (i + 1 >= argv.length || !argv[i + 1] || argv[i + 1].startsWith('--')) {
                throw new Error('--install-dir 缺少有效的路径参数！');
            }
            installDir = argv[++i];
        } else if (arg.startsWith('--install-dir=')) {
            installDir = arg.slice('--install-dir='.length);
            if (!installDir) {
                throw new Error('--install-dir= 路径不能为空！');
            }
        } else if (arg === '--brand-title' || arg.startsWith('--brand-title=')) {
            const value = arg === '--brand-title' ? argv[++i] : arg.slice('--brand-title='.length);
            if (String(value || '').toLowerCase() !== 'english') {
                throw new Error('品牌固定为 Antigravity，仅支持 --brand-title english。');
            }
        } else {
            passthrough.push(arg);
        }
    }

    return {
        fix,
        launch: launchApp,
        installDir,
        brandTitle: 'english',
        afterUpdate,
        parentPid,
        preAsar,
        installerPath,
        relaunch,
        launchArgs,
        timeoutMs,
        pollMs,
        passthrough
    };
}

function normalizeInstallDir(rawDir) {
    if (!rawDir) return null;
    let resolved = path.resolve(rawDir);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile() && /app\.asar$/i.test(resolved)) {
        resolved = path.dirname(resolved);
    }
    if (/[\\/]resources$/i.test(resolved) && fs.existsSync(path.join(resolved, 'app.asar'))) {
        resolved = path.dirname(resolved);
    }
    return resolved;
}

function hasResources(dir) {
    return !!dir && fs.existsSync(path.join(dir, 'resources', 'app.asar'));
}

function cleanRegistryIconPath(rawValue) {
    let v = String(rawValue || '').trim();
    v = v.replace(/,\s*-?\d+\s*$/, '').trim();
    v = v.replace(/^"|"$/g, '').trim();
    if (/\.exe$/i.test(v)) {
        v = path.dirname(v);
    }
    return v;
}

function detectInstallDir(manualDir, execFileSyncFn = child_process.execFileSync) {
    if (manualDir) {
        const normalized = normalizeInstallDir(manualDir);
        if (!normalized || !hasResources(normalized)) {
            throw new Error(`手动指定的安装目录无效或未找到 resources\\app.asar: ${manualDir}`);
        }
        return normalized;
    }

    const candidates = [];
    const seen = new Set();
    const addCandidate = (candidate) => {
        if (!candidate) return;
        const normalized = normalizeInstallDir(candidate);
        if (!normalized) return;
        const key = normalized.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            candidates.push(normalized);
        }
    };

    addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
    addCandidate(process.env.ANTIGRAVITY_HOME);

    for (const root of [
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    ]) {
        try {
            const out = execFileSyncFn(
                'cmd',
                ['/d', '/u', '/c', `reg query "${root}" /s /f Antigravity /d`],
                { encoding: 'utf16le', stdio: 'pipe', timeout: 5000, windowsHide: true }
            );
            for (const line of String(out || '').split(/\r?\n/)) {
                const m = line.match(/^\s*(InstallLocation|DisplayIcon)\s+REG_\w+\s+(.+)$/i);
                if (!m) continue;
                addCandidate(cleanRegistryIconPath(m[2]));
            }
        } catch (e) { /* 注册表根可能不存在或无权限，继续尝试其余候选路径 */ }
    }

    for (const drive of ['C', 'D', 'E', 'F']) {
        addCandidate(`${drive}:\\Programs\\Antigravity`);
        addCandidate(`${drive}:\\Antigravity`);
    }
    if (process.env.ProgramFiles) addCandidate(path.join(process.env.ProgramFiles, 'Antigravity'));
    if (process.env['ProgramFiles(x86)']) addCandidate(path.join(process.env['ProgramFiles(x86)'], 'Antigravity'));
    addCandidate('C:\\Program Files\\Antigravity');
    if (process.env.LOCALAPPDATA) addCandidate(path.join(process.env.LOCALAPPDATA, 'Programs', 'antigravity'));

    return candidates.find(hasResources) || null;
}

function queryTasklistHasAntigravity(execFileSyncFn) {
    try {
        const out = execFileSyncFn(
            'tasklist',
            ['/fi', 'imagename eq Antigravity.exe', '/nh'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true }
        );
        return String(out || '').toLowerCase().includes('antigravity.exe');
    } catch (e) {
        throw new Error(`无法通过 tasklist 检测 Antigravity.exe 运行状态: ${e.message}`);
    }
}

function isRunning(installDir, execFileSyncFn = child_process.execFileSync) {
    if (!queryTasklistHasAntigravity(execFileSyncFn)) {
        return false;
    }

    let psOut;
    try {
        psOut = execFileSyncFn(
            'powershell',
            [
                '-NoProfile',
                '-Command',
                "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | ForEach-Object { if ($_.ExecutablePath) { $_.ExecutablePath } else { '__EMPTY_PATH__' } }"
            ],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 8000, windowsHide: true }
        );
    } catch (e) {
        throw new Error(`检测到 Antigravity.exe 正在运行，但无法查询进程路径，已中止操作以防止文件损坏: ${e.message}`);
    }

    const lines = String(psOut || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.includes('__EMPTY_PATH__')) {
        throw new Error('检测到 Antigravity.exe 正在运行，但无法读取其可执行路径（可能以管理员权限运行）。请先完全退出 Antigravity 后重试。');
    }
    if (lines.length === 0) {
        if (queryTasklistHasAntigravity(execFileSyncFn)) {
            throw new Error('检测到 Antigravity.exe 正在运行，但未能获取任何进程路径。请先完全退出 Antigravity 后重试。');
        }
        return false;
    }

    const target = path.resolve(installDir).toLowerCase();
    return lines.some(p => path.dirname(path.resolve(p)).toLowerCase() === target);
}

function readLocalVersion(rootDir = ROOT) {
    for (const rel of ['build-info.json', 'package.json']) {
        const filePath = path.join(rootDir, rel);
        if (!fs.existsSync(filePath)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
            const v = String(parsed && parsed.version || '').trim().replace(/^v/i, '');
            if (/^\d+\.\d+\.\d+$/.test(v)) return v;
        } catch (_e) {}
    }
    return null;
}

function compareSemver(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10));
    const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10));
    if (pa.length !== 3 || pb.length !== 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
        return 0;
    }
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
}

function getInjectedVersion(asarPath) {
    const body = fs.readFileSync(asarPath);
    const marker = Buffer.from('/* ANTIGRAVITY2CN VERSION: ');
    const idx = body.indexOf(marker);
    if (idx === -1) return null;
    const endIdx = body.indexOf(Buffer.from(' */'), idx + marker.length);
    if (endIdx === -1 || endIdx - (idx + marker.length) > 32) return null;
    const raw = body.subarray(idx + marker.length, endIdx).toString('utf8').trim();
    return /^\d+\.\d+\.\d+$/.test(raw) ? raw : null;
}

function isLocalized(asarPath) {
    const body = fs.readFileSync(asarPath);
    return [SIGNATURE_START, LOCALE_MARKER, BRAND_MARKER].every(marker => body.includes(Buffer.from(marker)));
}

function buildExpectedInjectedBlock() {
    const { generateJs } = require('../localization_engine');
    return generateJs();
}

function isLocalizationCurrent(asarPath) {
    try {
        const layout = readAsarLayout(asarPath);
        const preload = layout.files.get('dist/preload.js');
        if (!preload || !preload.body) return false;
        const text = preload.body.toString('utf8');
        const startIdx = text.indexOf(SIGNATURE_START);
        if (startIdx === -1) return false;
        const endIdx = text.indexOf(SIGNATURE_END, startIdx);
        if (endIdx === -1) {
            return !text.slice(startIdx).includes('__agCnRuntimeStart');
        }
        const actualBlock = text.slice(startIdx, endIdx + SIGNATURE_END.length);
        return actualBlock === buildExpectedInjectedBlock();
    } catch (e) {
        return false;
    }
}

function pendingUpdate() {
    const dir = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'antigravity-updater', 'pending');
    return dir && fs.existsSync(dir) && fs.readdirSync(dir).some(f => /\.exe$/i.test(f)) ? dir : null;
}

function launch(installDir, logger = createLogger(), spawnFn = child_process.spawn, launchArgs = []) {
    const exe = path.join(installDir, 'Antigravity.exe');
    if (!fs.existsSync(exe)) {
        logger.error(`[错误] 未找到 ${exe}`);
        return false;
    }
    const safeArgs = Array.isArray(launchArgs) ? launchArgs.filter(isSafeLaunchArg) : [];
    const child = spawnFn(exe, safeArgs, { detached: true, stdio: 'ignore', cwd: installDir });
    if (child && typeof child.unref === 'function') child.unref();
    if (safeArgs.length > 0) {
        logger.log(`[启动] 已启动 Antigravity（保留参数: ${safeArgs.join(' ')}）。`);
    } else {
        logger.log('[启动] 已启动 Antigravity。');
    }
    return true;
}

function getAfterUpdateLogPath() {
    const baseDir = process.env.APPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(baseDir, 'Antigravity2CN', 'after-update.log');
}

function createAfterUpdateLogger(logPath = getAfterUpdateLogPath()) {
    const append = (level, msg) => {
        const line = `[${new Date().toISOString()}] [${level}] ${msg}`;
        try {
            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            if (fs.existsSync(logPath) && fs.statSync(logPath).size > 256 * 1024) {
                fs.writeFileSync(logPath, '', 'utf8');
            }
            fs.appendFileSync(logPath, `${line}${os.EOL}`, 'utf8');
        } catch (_e) {}
    };
    return {
        log: (msg) => append('INFO', msg),
        error: (msg) => append('ERROR', msg)
    };
}

function isPidAlive(pid) {
    if (!pid || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

function getAsarStatKey(asarPath, fsMod = fs) {
    try {
        const st = fsMod.statSync(asarPath);
        return st.isFile() ? `${st.size}:${st.mtimeMs}` : null;
    } catch (_e) {
        return null;
    }
}

function hasUpdaterProcessRunning(installerPath, execFileSyncFn = child_process.execFileSync) {
    const targets = new Set(['installer.exe', 'uninstall antigravity.exe', 'elevate.exe']);
    if (installerPath) {
        const base = path.win32.basename(String(installerPath)).toLowerCase();
        if (base) targets.add(base);
    }
    try {
        const out = execFileSyncFn(
            'tasklist',
            ['/fo', 'csv', '/nh'],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true }
        );
        for (const rawLine of String(out || '').split(/\r?\n/)) {
            const m = rawLine.match(/^"([^"]+)"/);
            if (m && targets.has(m[1].trim().toLowerCase())) {
                return true;
            }
        }
        return false;
    } catch (_e) {
        return false;
    }
}

async function runAfterUpdate(parsed, deps = {}) {
    const fsMod = deps.fs || fs;
    const execFileSyncFn = deps.execFileSync || child_process.execFileSync;
    const spawnSyncFn = deps.spawnSync || child_process.spawnSync;
    const spawnFn = deps.spawn || child_process.spawn;
    const sleepFn = deps.sleep || ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    const nowFn = deps.now || (() => Date.now());
    const isPidAliveFn = deps.isPidAlive || isPidAlive;
    const isRunningFn = deps.isRunning || isRunning;
    const isLocalizedFn = deps.isLocalized || isLocalized;
    const hasUpdaterFn = deps.hasUpdaterProcessRunning || hasUpdaterProcessRunning;
    const launchFn = deps.launch || launch;
    const logger = deps.logger || createAfterUpdateLogger(deps.logPath);

    const installDir = parsed.installDir
        ? normalizeInstallDir(parsed.installDir)
        : detectInstallDir(null, execFileSyncFn);
    if (!installDir) {
        logger.error('未找到 Antigravity 安装目录，跳过更新后自愈。');
        return 1;
    }

    const asarPath = path.join(installDir, 'resources', 'app.asar');
    const preAsarKey = parsed.preAsar || getAsarStatKey(asarPath, fsMod);
    const timeoutMs = parsed.timeoutMs || 300000;
    const pollMs = parsed.pollMs || 500;
    const stableMs = deps.stableMs !== undefined ? deps.stableMs : 1500;
    const noChangeAbortMs = deps.noChangeAbortMs !== undefined ? deps.noChangeAbortMs : 30000;
    const retryDelayMs = deps.retryDelayMs !== undefined ? deps.retryDelayMs : 2000;
    const maxAttempts = deps.maxAttempts !== undefined ? deps.maxAttempts : 3;
    const deadline = nowFn() + timeoutMs;

    logger.log(`启动一次性更新自愈: installDir=${installDir}, parentPid=${parsed.parentPid || 'none'}, preAsar=${preAsarKey || 'none'}, relaunch=${Boolean(parsed.relaunch)}`);

    // 阶段 1：等待触发更新的旧主进程退出
    if (parsed.parentPid) {
        while (nowFn() < deadline && isPidAliveFn(parsed.parentPid)) {
            await sleepFn(pollMs);
        }
        if (isPidAliveFn(parsed.parentPid)) {
            logger.error('等待旧版客户端退出超时，自愈退出。');
            return 1;
        }
        logger.log('旧版客户端进程已退出，开始等待官方更新器落盘。');
    }

    // 阶段 2：等待 NSIS 更新器改写 app.asar 并退出、文件稳定
    const afterQuitAt = nowFn();
    let sawAsarChanged = false;
    let sawUpdaterRunning = false;
    let lastStatKey = null;
    let stableSince = null;
    let timedOut = true;

    while (nowFn() < deadline) {
        const currentKey = getAsarStatKey(asarPath, fsMod);
        const updaterBusy = hasUpdaterFn(parsed.installerPath, execFileSyncFn);
        if (updaterBusy) sawUpdaterRunning = true;

        if (!currentKey) {
            sawAsarChanged = true;
            lastStatKey = null;
            stableSince = null;
        } else {
            if (!preAsarKey || currentKey !== preAsarKey) {
                sawAsarChanged = true;
            }
            if (!updaterBusy && sawAsarChanged) {
                if (currentKey !== lastStatKey || stableSince === null) {
                    lastStatKey = currentKey;
                    stableSince = nowFn();
                }
                if ((nowFn() - stableSince) >= stableMs) {
                    timedOut = false;
                    break;
                }
            } else {
                lastStatKey = currentKey;
                stableSince = null;
            }
        }

        if (!sawAsarChanged && !sawUpdaterRunning && (nowFn() - afterQuitAt) >= noChangeAbortMs) {
            logger.log('更新器未启动或用户已取消更新，提前结束等待。');
            timedOut = false;
            break;
        }

        await sleepFn(pollMs);
    }

    if (timedOut) {
        logger.error('等待官方更新完成超时，自愈退出。');
        return 1;
    }

    // 阶段 3：确认客户端未运行，重新注入简体中文汉化
    let appRunning = false;
    try {
        appRunning = isRunningFn(installDir, execFileSyncFn);
    } catch (e) {
        logger.error(`检测 Antigravity 运行状态失败，为避免文件损坏跳过本次注入: ${e.message}`);
        return 1;
    }
    if (appRunning) {
        logger.log('检测到 Antigravity 已在运行，跳过注入且不重复启动。');
        return 0;
    }

    let exitCode = 0;
    if (fsMod.existsSync(asarPath)) {
        const localized = isLocalizedFn(asarPath);
        if (!localized) {
            const engineArgs = [
                '--brand-title', 'english',
                '--no-kill',
                '--install-dir', installDir
            ];

            let healed = false;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                logger.log(`正在重新注入汉化 (第 ${attempt}/${maxAttempts} 次): ${engineArgs.join(' ')}`);
                const res = spawnSyncFn(
                    process.execPath,
                    [path.join(ROOT, 'localization_engine.js'), ...engineArgs],
                    { cwd: ROOT, encoding: 'utf8', timeout: 120000, windowsHide: true }
                );
                if (res && res.status === 0 && isLocalizedFn(asarPath)) {
                    logger.log('更新后汉化自动恢复成功。');
                    healed = true;
                    break;
                }
                const detail = String((res && (res.stderr || res.stdout)) || (res && res.error && res.error.message) || '').trim();
                logger.error(`第 ${attempt} 次注入失败 (退出码 ${res ? res.status : 'unknown'}): ${detail.slice(0, 500)}`);
                if (attempt < maxAttempts) await sleepFn(retryDelayMs);
            }
            if (!healed) exitCode = 1;
        } else {
            logger.log('app.asar 仍保持已汉化状态，无需重新注入。');
        }
    } else {
        logger.error('未找到 app.asar，跳过注入。');
        exitCode = 1;
    }

    // 阶段 4：若原更新需要重启，无论汉化是否成功都兜底拉起客户端，防止用户等待无果
    if (parsed.relaunch) {
        let runningNow = false;
        try {
            runningNow = isRunningFn(installDir, execFileSyncFn);
        } catch (_e) {
            runningNow = true;
        }
        if (!runningNow) {
            launchFn(installDir, logger, spawnFn, parsed.launchArgs);
        }
    }

    return exitCode;
}

function main(argv = process.argv.slice(2), deps = {}) {
    const platform = deps.platform || process.platform;
    const execFileSyncFn = deps.execFileSync || child_process.execFileSync;
    const spawnSyncFn = deps.spawnSync || child_process.spawnSync;
    const spawnFn = deps.spawn || child_process.spawn;

    let parsed;
    try {
        parsed = parseArgs(argv);
    } catch (e) {
        createLogger().error(`[错误] ${e.message}`);
        return 1;
    }

    const earlyLogger = createLogger();
    if (platform !== 'win32') {
        earlyLogger.log('[提示] 自检启动器目前仅支持 Windows；macOS 请在更新后重新运行 install-cn.command。');
        return 1;
    }

    if (parsed.afterUpdate) {
        return runAfterUpdate(parsed, deps);
    }

    let installDir;
    try {
        installDir = detectInstallDir(parsed.installDir, execFileSyncFn);
    } catch (e) {
        earlyLogger.error(`[错误] ${e.message}`);
        return 1;
    }
    if (!installDir) {
        earlyLogger.error('[错误] 未找到 Antigravity 安装目录，可用 --install-dir 指定。');
        return 1;
    }

    const asarPath = path.join(installDir, 'resources', 'app.asar');
    let localized = isLocalized(asarPath);
    const localVersion = deps.localVersion !== undefined ? deps.localVersion : readLocalVersion(ROOT);
    let injectedVersion = localized ? getInjectedVersion(asarPath) : null;
    let needsUpgrade = Boolean(localized && injectedVersion && localVersion && compareSemver(localVersion, injectedVersion) > 0);
    let upToDate = localized && !needsUpgrade && isLocalizationCurrent(asarPath);
    const logger = createLogger();

    let running;
    try {
        running = isRunning(installDir, execFileSyncFn);
    } catch (e) {
        logger.error(`[错误] ${e.message}`);
        return 1;
    }

    const pending = pendingUpdate();
    const statusText = !localized
        ? '未汉化（可能已被官方自动更新覆盖）'
        : (needsUpgrade
            ? `已汉化 (v${injectedVersion})，本地工具已更新至 v${localVersion}`
            : (upToDate ? '已汉化' : '已汉化（检测到本地词库或引擎已更新，需同步刷新）'));
    logger.log(`[检测] 安装目录: ${installDir}`);
    logger.log(`[检测] 汉化状态: ${statusText}`);
    logger.log(`[检测] 运行状态: ${running ? '正在运行' : '未运行'}`);
    if (pending) {
        logger.log(`[提示] 检测到已下载的官方更新包: ${pending}`);
        logger.log('       退出 Antigravity 时它会被静默安装并覆盖汉化；下次通过本启动器打开会自动修复。');
    }

    let fixFailed = false;
    if ((!localized || !upToDate) && parsed.fix) {
        if (running) {
            logger.log('[跳过] Antigravity 正在运行，为避免强制关闭您的会话，本次不自动修复。请完全退出后再运行。');
        } else {
            const engineArgs = [
                '--brand-title',
                'english',
                '--no-kill',
                '--install-dir',
                installDir
            ];
            for (const extra of parsed.passthrough) {
                if (extra !== '--no-kill') engineArgs.push(extra);
            }
            logger.log(`[修复] 正在重新注入汉化: node localization_engine.js ${engineArgs.join(' ')}`);
            const res = spawnSyncFn(
                process.execPath,
                [path.join(ROOT, 'localization_engine.js'), ...engineArgs],
                { stdio: 'inherit', cwd: ROOT }
            );
            localized = res.status === 0 && isLocalized(asarPath);
            injectedVersion = localized ? getInjectedVersion(asarPath) : null;
            needsUpgrade = Boolean(localized && injectedVersion && localVersion && compareSemver(localVersion, injectedVersion) > 0);
            upToDate = localized && !needsUpgrade && isLocalizationCurrent(asarPath);
            if (localized && upToDate) {
                logger.log('[√] 汉化已恢复。');
            } else {
                fixFailed = true;
                logger.error(`[×] 重新注入失败（退出码 ${res.status ?? 1}），已中止启动客户端，请查看上方信息。`);
                return 1;
            }
        }
    }

    if (parsed.launch) {
        if (running) {
            logger.log('[提示] Antigravity 已在运行，未重复启动。');
        } else if (!localized || fixFailed) {
            logger.error('[×] 客户端当前未汉化，已中止启动（请使用 --fix 自动修复后再启动）。');
            return 2;
        } else if (!launch(installDir, logger, spawnFn)) {
            return 1;
        }
    }

    return (localized && (upToDate || (!parsed.fix && parsed.launch))) ? 0 : 2;
}

if (require.main === module) {
    try {
        const ret = main();
        if (ret && typeof ret.then === 'function') {
            ret.then(
                code => { process.exitCode = typeof code === 'number' ? code : 0; },
                e => { console.error('[错误]', e.message); process.exitCode = 1; }
            );
        } else {
            process.exitCode = ret;
        }
    } catch (e) {
        console.error('[错误]', e.message);
        process.exitCode = 1;
    }
}

module.exports = {
    parseArgs,
    normalizeInstallDir,
    cleanRegistryIconPath,
    detectInstallDir,
    isRunning,
    readLocalVersion,
    compareSemver,
    getInjectedVersion,
    isLocalized,
    isPidAlive,
    hasUpdaterProcessRunning,
    getAfterUpdateLogPath,
    runAfterUpdate,
    buildExpectedInjectedBlock,
    isLocalizationCurrent,
    launch,
    main
};
