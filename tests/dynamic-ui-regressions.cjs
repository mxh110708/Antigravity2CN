const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDom, loadRuntime } = require('./helpers/runtime-loader.cjs');

const settle = () => new Promise(resolve => setTimeout(resolve, 35));

test('v2.38.0 split-JSX API key link, banked reset splits, System Settings guide, and placeholder gaps translate cleanly', async t => {
    const html = [
        '<div data-testid="api-keys-section">',
        '  <h2>API Keys</h2>',
        '  <div id="api-subtitle">Add <span><a id="api-link" href="https://aistudio.google.com/apikey">your Google AI Studio key</a></span> to use Gemini models at API pricing for chats on this computer.</div>',
        '  <span id="api-saved-end">Saved Gemini API key ending in ab12</span>',
        '  <input id="api-input" placeholder="Enter API key" />',
        '  <span id="api-err-save">Failed to save API key. Please try again.</span>',
        '</div>',
        '<div id="banked-extra">',
        '  <span id="banked-count-split" data-testid="banked-resets-count">2<!-- --> available</span>',
        '  <span id="banked-redeemed">Redeemed Monthly Reset! Pro Quota is back to 100%.</span>',
        '  <span id="banked-expires">2026/12/31 · Expires Dec 31 (5d left)</span>',
        '  <span id="banked-ineligible">Your Gemini usage does not need a reset right now (all covered limits are already at 100%).</span>',
        '  <span id="banked-family">Only your Google One family plan manager can redeem banked resets.</span>',
        '  <span id="banked-unavailable">Banked resets cannot be used right now.</span>',
        '  <span id="banked-fail">Could not reset quota right now. Please try again in a moment.</span>',
        '</div>',
        '<div id="cua-sys-guide">',
        '  <span id="guide-drag" role="status">In System Settings, turn on <strong>Antigravity</strong>. If it isn\'t in the list, drag it in from the small window next to System Settings.</span>',
        '  <span id="guide-plus" role="status">In System Settings, click <strong>+</strong>, choose <strong>Antigravity</strong>, then turn it on.</span>',
        '  <span id="guide-readd-drag" role="status">Already on? Select <strong>Antigravity</strong>, click <strong>–</strong>, then<!-- --> <!-- -->drag it back in from the small window.</span>',
        '  <span id="guide-readd-plus" role="status">Already on? Select <strong>Antigravity</strong>, click <strong>–</strong>, then<!-- --> <!-- -->click <strong>+</strong> and add it again.</span>',
        '</div>',
        '<div id="split-misc">',
        '  <div id="ext-always" data-testid="external-link-confirm-always"><span>Always open <code>https:</code> links without asking</span></div>',
        '  <span id="hold-upload">Hold <kbd>Shift</kbd> to upload</span>',
        '  <span id="hold-agent">Hold <kbd>Shift</kbd> to add to Agent</span>',
        '  <div id="remote-enable">Remote Control isn\'t active on this instance. Enable it in <button>Settings</button>, then reopen this dialog.</div>',
        '  <div id="iframe-hint">Many external websites (such as Google Search, GitHub, or Wikipedia) restrict iframe embedding via <code>X-Frame-Options</code> or <code>CSP</code>. If a page fails to load, use the <span>Open in new tab</span> icon in the URL bar.</div>',
        '  <div id="del-mcp" data-testid="delete-mcp-modal"><div>Are you sure you want to delete <strong>my-mcp</strong>? This will remove it from your MCP configuration.</div></div>',
        '  <div id="del-skill-remote">Delete <strong>my-skill</strong>?<!-- --> <!-- -->This removes it from your remote personal skills.</div>',
        '  <div id="del-skill-config">Delete <strong>my-skill</strong>?<!-- --> <!-- -->This removes it from your config directory.</div>',
        '  <ol id="snap-list"><li id="snap-goto">Go to <b>Workspace &gt; Restore to Snapshot</b> in the top menu.</li><li id="snap-pick">Select the latest snapshot from the <b>quick pick</b>.</li></ol>',
        '  <p id="ai-studio-proj">Successfully imported project: <span>my-app</span> from AI Studio</p>',
        '  <span id="acct-switch">Signed in as user@example.com. To use another account, add it in the <a>Settings</a> and make it the default.</span>',
        '  <span id="acct-switch-split">Signed in as <!-- -->user@example.com<!-- -->. To use another account, add it in the <a>Accounts tab</a> and make it the default.</span>',
        '  <div id="commit-n"><span>Commit 3 file changes to</span></div>',
        '  <div id="commit-n-split"><span id="commit-n-split-span">Commit <!-- -->3<!-- --> file<!-- --> <!-- -->changes<!-- --> to</span></div>',
        '  <p id="ssh-empty">No hosts in ~/.ssh/config yet. Type one above.</p>',
        '  <div id="mcp-signin" data-testid="mcp-server-browser-sign-in">Finish signing in to GitHub in your browser.</div>',
        '  <div id="mcp-signin-split" data-testid="mcp-server-browser-sign-in"><span role="status">Finish signing in to <!-- -->GitHub<!-- --> in your browser.</span></div>',
        '  <span id="oauth-signin-split" role="status">Finish signing in to <!-- -->Linear<!-- --> in your browser.</span>',
        '  <button id="best-of-btn">Start Best-of-3</button>',
        '  <input id="eg-site" placeholder="e.g., example.com" />',
        '  <div id="run-sel" data-testid="running-selection-bar"><span id="run-sel-cnt">3 selected</span></div>',
        '  <span id="banked-expires-en">2 banked resets available · Expires Dec 31 (5d left)</span>',
        '</div>',
        '<div id="iso-v238-splits">',
        '  <span id="iso-avail">available</span>',
        '  <span id="iso-sel">selected</span>',
        '  <a id="iso-plain-link" href="https://example.com">your Google AI Studio key</a>',
        '</div>'
    ].join('\n');

    const dom = createDom(`<!doctype html><html><body>${html}</body></html>`);
    t.after(() => dom.window.close());
    const win = dom.window;
    win.eval(loadRuntime());
    await settle();
    const doc = win.document;

    assert.equal(doc.getElementById('api-subtitle').textContent, '添加您的 Google AI Studio 密钥，即可在此计算机上的对话中按 API 定价使用 Gemini 模型。');
    assert.equal(doc.getElementById('api-link').textContent, '您的 Google AI Studio 密钥');
    assert.equal(doc.getElementById('api-saved-end').textContent, '已保存结尾为 ab12 的 Gemini API 密钥');
    assert.equal(doc.getElementById('api-input').getAttribute('placeholder'), '输入 API 密钥');
    assert.equal(doc.getElementById('api-err-save').textContent, '保存 API 密钥失败，请重试。');
    assert.equal(doc.getElementById('banked-count-split').textContent, '2 次可用');
    assert.equal(doc.getElementById('banked-redeemed').textContent, '已兑换 Monthly Reset！Pro Quota 已恢复至 100%。');
    assert.equal(doc.getElementById('banked-expires').textContent, '2026/12/31 · 过期时间：Dec 31（剩余 5 天）');
    assert.equal(doc.getElementById('banked-ineligible').textContent, '您的 Gemini 用量当前无需重置（所有涵盖的额度均已为 100%）。');
    assert.equal(doc.getElementById('banked-family').textContent, '仅您的 Google One 家庭方案管理员可兑换储备重置。');
    assert.equal(doc.getElementById('banked-unavailable').textContent, '当前无法使用储备重置。');
    assert.equal(doc.getElementById('banked-fail').textContent, '当前无法重置配额，请稍后再试。');
    assert.equal(doc.getElementById('guide-drag').textContent, '在“系统设置”中，开启 Antigravity。如果列表中没有，请从“系统设置”旁的小窗口将它拖入。');
    assert.equal(doc.getElementById('guide-plus').textContent, '在“系统设置”中，点击 +，选择Antigravity，然后将其开启。');
    assert.equal(doc.getElementById('guide-readd-drag').textContent, '已经开启？请选择 Antigravity，点击 –，然后从小窗口将它重新拖入。');
    assert.equal(doc.getElementById('guide-readd-plus').textContent, '已经开启？请选择 Antigravity，点击 –，然后点击 + 重新添加。');
    assert.equal(doc.getElementById('ext-always').textContent, '始终打开https: 链接且不再询问');
    assert.equal(doc.getElementById('hold-upload').textContent, '按住Shift 以上传');
    assert.equal(doc.getElementById('hold-agent').textContent, '按住Shift 以添加到智能体');
    assert.equal(doc.getElementById('remote-enable').textContent, '当前实例未启用远程控制。请在以下位置启用：设置，然后重新打开此对话框。');
    assert.equal(doc.getElementById('iframe-hint').textContent, '许多外部网站（如 Google 搜索、GitHub 或维基百科）通过以下机制限制 iframe 内嵌：X-Frame-Options 或 CSP。如果页面加载失败，请使用地址栏中的在新标签页中打开图标。');
    assert.equal(doc.getElementById('del-mcp').textContent, '确定要删除my-mcp 吗？这将从您的 MCP 配置中移除它。');
    assert.equal(doc.getElementById('del-skill-remote').textContent, '删除my-skill 吗？这将从您的远程个人技能中移除它。');
    assert.equal(doc.getElementById('del-skill-config').textContent, '删除my-skill 吗？这将从您的配置目录中移除它。');
    assert.equal(doc.getElementById('snap-goto').textContent, '前往工作区 > 还原到快照（位于顶部菜单）。');
    assert.equal(doc.getElementById('snap-pick').textContent, '从以下位置选择最新快照：快速选择。');
    assert.equal(doc.getElementById('ai-studio-proj').textContent, '已成功导入项目：my-app（来自 AI Studio）');
    assert.equal(doc.getElementById('acct-switch').textContent, '当前已登录 user@example.com。如需使用其他账户，请在设置中添加该账户并将其设为默认。');
    assert.equal(doc.getElementById('acct-switch-split').textContent, '当前登录身份：user@example.com。如需使用其他账户，请在账户标签页中添加该账户并将其设为默认。');
    assert.equal(doc.getElementById('commit-n').textContent, '提交 3 个文件更改到');
    assert.equal(doc.getElementById('commit-n-split-span').textContent, '提交 3 个文件更改到');
    assert.equal(doc.getElementById('ssh-empty').textContent, '在 ~/.ssh/config 中尚无主机，请在上方输入。');
    assert.equal(doc.getElementById('mcp-signin').textContent, '请在浏览器中完成登录 GitHub。');
    assert.equal(doc.getElementById('mcp-signin-split').textContent, '请在浏览器中完成登录 GitHub。');
    assert.equal(doc.getElementById('oauth-signin-split').textContent, '请在浏览器中完成登录 Linear。');
    assert.equal(doc.getElementById('best-of-btn').textContent, '启动 Best-of-3');
    assert.equal(doc.getElementById('eg-site').getAttribute('placeholder'), '例如：example.com');
    assert.equal(doc.getElementById('run-sel-cnt').textContent, '已选择 3 项');
    assert.equal(doc.getElementById('banked-expires-en').textContent, '2 次可用储备重置 · 过期时间：Dec 31（剩余 5 天）');

    assert.equal(doc.getElementById('iso-avail').textContent, 'available');
    assert.equal(doc.getElementById('iso-sel').textContent, 'selected');
    assert.equal(doc.getElementById('iso-plain-link').textContent, 'your Google AI Studio key');
});

test('v2.39.0 Settings Search, sidebar team agents, Git push counts, split-JSX credits, and scoped UI terms translate cleanly in Simplified Chinese', async t => {
    const html = [
        '<div id="settings-search-palette">',
        '  <span id="palette-prefix">Settings</span>',
        '  <input id="palette-input" placeholder="Search settings..." />',
        '  <div id="palette-empty">Type to search settings</div>',
        '  <p id="palette-nomatch" data-testid="settings-search-empty">No settings match “foobar”</p>',
        '</div>',
        '<div id="v239-dynamic">',
        '  <button id="hide-agent" aria-label="Hide Planner from sidebar">Hide</button>',
        '  <button id="show-agent" aria-label="Show Planner in sidebar">Show</button>',
        '  <span id="git-pushed">Pushed 2 commits to main.</span>',
        '  <div id="trust-title">Trust folders in MyProj?</div>',
        '  <span id="live-timer" role="timer" aria-label="Live chat, 1m 10s">1m 10s</span>',
        '  <span id="google-search">Search Google for "antigravity"</span>',
        '  <span id="ckpt">Checkpoint #3 (Steps 4–7) (Intent Only)</span>',
        '  <div id="install-used">Install folder "/tmp/foo" is already in use</div>',
        '  <span id="turn-one">Turn 3</span>',
        '  <span id="turn-range">Turns 1–4</span>',
        '  <button id="del-sq" aria-label="Delete side question: Why?"></button>',
        '  <button id="env-pill" aria-label="Environment: Cloud"></button>',
        '  <span id="proj-opt">Project: Demo</span>',
        '  <span id="fork-cur">Fork in Current Folder</span>',
        '  <span id="fork-wt">Fork in New Git Worktree</span>',
        '  <span id="offline-auto">Connect an account so the agent can run automations while you\'re offline.</span>',
        '  <span id="pin-proj">Pin Project</span>',
        '  <span id="del-ws">Delete Workspace</span>',
        '</div>',
        '<div id="v239-splits">',
        '  <div id="credits-split">AI Credits are used when you\'ve exceeded your model quota.<!-- --> Keep track of your current AI Credits in the<!-- --> <button id="models-tab-btn" type="button">Models Tab</button>.</div>',
        '  <form id="mcp-auth-form"><fieldset><legend id="auth-legend">Authentication</legend></fieldset></form>',
        '  <button id="relaunch-btn" type="button">Relaunch</button>',
        '  <nav id="sidebar-nav"><span id="snoozed-sec">Snoozed</span></nav>',
        '  <h2 id="dictation-h2">Dictation</h2>',
        '  <button id="vis-toggle" type="button">Private</button>',
        '  <span id="iso-auth">Authentication</span>',
        '  <span id="iso-private">Private</span>',
        '  <p id="v239-plug-expo">Develop, verify, deploy, and monitor mobile apps with Expo and React Native, from Expo docs to EAS builds, TestFlight, and app stores.</p>',
        '  <p id="v239-plug-whenever">Build and manage Whenever workflow automations from Antigravity: write and save workflows, turn them on, and read the results of past runs.</p>',
        '</div>'
    ].join('\n');

    const dom = createDom(`<!doctype html><html><body>${html}</body></html>`);
    t.after(() => dom.window.close());
    const win = dom.window;
    win.eval(loadRuntime());
    await settle();
    const doc = win.document;

    assert.equal(doc.getElementById('palette-prefix').textContent, '设置');
    assert.equal(doc.getElementById('palette-input').getAttribute('placeholder'), '搜索设置...');
    assert.equal(doc.getElementById('palette-empty').textContent, '输入以搜索设置');
    assert.equal(doc.getElementById('palette-nomatch').textContent, '没有匹配“foobar”的设置');
    assert.equal(doc.getElementById('hide-agent').getAttribute('aria-label'), '在侧边栏隐藏 Planner');
    assert.equal(doc.getElementById('show-agent').getAttribute('aria-label'), '在侧边栏显示 Planner');
    assert.equal(doc.getElementById('git-pushed').textContent, '已推送 2 个提交至 main。');
    assert.equal(doc.getElementById('trust-title').textContent, '信任 MyProj 中的文件夹吗？');
    assert.equal(doc.getElementById('live-timer').getAttribute('aria-label'), '实时对话，1m 10s');
    assert.equal(doc.getElementById('google-search').textContent, '在 Google 中搜索“antigravity”');
    assert.equal(doc.getElementById('ckpt').textContent, '检查点 #3 (步骤 4–7)（仅意图）');
    assert.equal(doc.getElementById('install-used').textContent, '安装文件夹“/tmp/foo”已被使用');
    assert.equal(doc.getElementById('turn-one').textContent, '第 3 轮');
    assert.equal(doc.getElementById('turn-range').textContent, '第 1–4 轮');
    assert.equal(doc.getElementById('del-sq').getAttribute('aria-label'), '删除侧边提问：Why?');
    assert.equal(doc.getElementById('env-pill').getAttribute('aria-label'), '环境：Cloud');
    assert.equal(doc.getElementById('proj-opt').textContent, '项目：Demo');
    assert.equal(doc.getElementById('fork-cur').textContent, '在当前文件夹中分叉');
    assert.equal(doc.getElementById('fork-wt').textContent, '在新的 Git 工作树中分叉');
    assert.equal(doc.getElementById('offline-auto').textContent, '连接账户，以便智能体在您离线时运行自动化。');
    assert.equal(doc.getElementById('pin-proj').textContent, '置顶项目');
    assert.equal(doc.getElementById('del-ws').textContent, '删除工作区');
    assert.equal(doc.getElementById('credits-split').textContent, '超出模型配额时将使用 AI 额度。您可以在此查看当前的 AI 额度：模型选项卡。');
    assert.equal(doc.getElementById('auth-legend').textContent, '身份验证');
    assert.equal(doc.getElementById('relaunch-btn').textContent, '重新启动');
    assert.equal(doc.getElementById('snoozed-sec').textContent, '已延后');
    assert.equal(doc.getElementById('dictation-h2').textContent, '语音听写');
    assert.equal(doc.getElementById('vis-toggle').textContent, '私密');
    assert.equal(doc.getElementById('iso-auth').textContent, 'Authentication');
    assert.equal(doc.getElementById('iso-private').textContent, 'Private');
    // Individual plugin descriptions stay in English per marketplace policy
    assert.equal(doc.getElementById('v239-plug-expo').textContent, 'Develop, verify, deploy, and monitor mobile apps with Expo and React Native, from Expo docs to EAS builds, TestFlight, and app stores.');
    assert.equal(doc.getElementById('v239-plug-whenever').textContent, 'Build and manage Whenever workflow automations from Antigravity: write and save workflows, turn them on, and read the results of past runs.');
});

test('v2.40.0 project invitations, rewind steps, model selector, quota, and watch-live translate cleanly in SC', async t => {
    const dom = createDom(`<!DOCTYPE html><html><body>
        <div data-testid="project-invite-row-a1">
            <div>
                <span id="inv-name">Alpha</span>
                <span id="inv-admin">Admin</span>
                <span id="inv-member">Member</span>
            </div>
            <span id="inv-by">Invited by @<!-- -->alice</span>
            <button id="inv-decline" aria-label="Decline invitation to Alpha">Declining\u2026</button>
            <button id="inv-accept" aria-label="Accept invitation to Alpha">Joining\u2026</button>
        </div>
        <div data-testid="rewind-request-step">
            <span id="rw-label">Rewind</span>
            <span id="rw-before">Rewind to before</span>
            <span id="rw-quote">fix auth bug</span>
        </div>
        <div id="rw-dyn">Rewind to before fix auth bug</div>
        <button id="mode-back" aria-label="Back to modes, choose model for Planning">Choose model</button>
        <div id="choose-for">Choose model for Coding</div>
        <div id="models-for">Models for Coding</div>
        <button id="watch-live" aria-label="Starting Browser, Watch live"><span id="watch-badge">Watch live</span></button>
        <div id="quota-model">Your quota for Gemini 4 has been reached.</div>
        <div id="quota-reset">Your quota for Gemini 4 resets at 5:00 PM.</div>
        <div id="side-q">Ask a side question</div>
        <div id="mute-tab">Mute Tab</div>
        <div id="sinch-desc">Antigravity CLI plugin for Sinch: Conversation API (SMS, RCS, WhatsApp), Voice, Verification, Fax, Numbers, 10DLC, Email (Mailgun, Mailjet), and more</div>
        <div id="iso-admin">Admin</div>
        <div id="iso-rewind">Rewind</div>
    </body></html>`);
    t.after(() => dom.window.close());

    const win = dom.window;
    win.eval(loadRuntime());
    const doc = win.document;
    for (let i = 0; i < 20 && doc.getElementById('side-q').textContent === 'Ask a side question'; i++) {
        await settle();
    }

    assert.equal(doc.getElementById('inv-admin').textContent, '管理员');
    assert.equal(doc.getElementById('inv-member').textContent, '成员');
    assert.equal(doc.getElementById('inv-by').textContent, '邀请人：@alice');
    assert.equal(doc.getElementById('inv-decline').getAttribute('aria-label'), '拒绝加入 Alpha 的邀请');
    assert.equal(doc.getElementById('inv-decline').textContent, '正在拒绝…');
    assert.equal(doc.getElementById('inv-accept').getAttribute('aria-label'), '接受加入 Alpha 的邀请');
    assert.equal(doc.getElementById('inv-accept').textContent, '正在加入…');
    assert.equal(doc.getElementById('rw-label').textContent, '回退');
    assert.equal(doc.getElementById('rw-before').textContent, '回退至此之前');
    assert.equal(doc.getElementById('rw-dyn').textContent, '回退至此之前：fix auth bug');
    assert.equal(doc.getElementById('mode-back').getAttribute('aria-label'), '返回模式选择，为 Planning 选择模型');
    assert.equal(doc.getElementById('mode-back').textContent, '选择模型');
    assert.equal(doc.getElementById('choose-for').textContent, '为 Coding 选择模型');
    assert.equal(doc.getElementById('models-for').textContent, 'Coding 可用模型');
    assert.equal(doc.getElementById('watch-live').getAttribute('aria-label'), '正在启动 Browser，实时观看');
    assert.equal(doc.getElementById('watch-badge').textContent, '实时观看');
    assert.equal(doc.getElementById('quota-model').textContent, '您的 Gemini 4 配额已用完。');
    assert.equal(doc.getElementById('quota-reset').textContent, '您的 Gemini 4 配额将于 5:00 PM 重置。');
    assert.equal(doc.getElementById('side-q').textContent, '提出侧边问题');
    assert.equal(doc.getElementById('mute-tab').textContent, '静音标签页');
    assert.equal(doc.getElementById('iso-admin').textContent, 'Admin');
    assert.equal(doc.getElementById('iso-rewind').textContent, 'Rewind');
    // Individual plugin descriptions stay in English per marketplace policy
    assert.equal(
        doc.getElementById('sinch-desc').textContent,
        'Antigravity CLI plugin for Sinch: Conversation API (SMS, RCS, WhatsApp), Voice, Verification, Fax, Numbers, 10DLC, Email (Mailgun, Mailjet), and more'
    );
});

test('v2.41.3 context usage panel, cross-origin iframe errors, ICU counts, and UI additions translate cleanly in SC', async t => {
    const dom = createDom(`<!doctype html><html><body>
        <div data-testid="context-usage-panel">
            <div id="ctx-title">Context Window</div>
            <span id="ctx-pct">42% used</span>
            <span id="ctx-tokens">12.4k of 128k tokens</span>
            <span id="ctx-inst">Instructions and tools</span>
            <span id="ctx-conv">Conversation</span>
            <span id="ctx-free">Free</span>
        </div>
        <div id="iframe-err1">UNSUPPORTED_IN_CROSS_ORIGIN_FRAME: Cross-site subframe (f2) is redacted and raw input cannot be delivered there. Act on it through page.frameLocator('iframe'), which reveals it.</div>
        <div id="iframe-err2">UNSUPPORTED_IN_CROSS_ORIGIN_FRAME: Raw click at (120, 240) lands in a cross-origin frame and cannot be delivered there. Act on its elements through refs instead, for example page.locator('ref=e12')</div>
        <div id="icu-items">5 items</div>
        <div id="icu-selected">3 items selected</div>
        <div id="icu-tools-on">4 tools enabled</div>
        <div id="icu-tools-off">1 tool excluded</div>
        <div id="icu-rem">Show 10 more (25 remaining)</div>
        <div id="icu-stop">Stop 2 selected</div>
        <div id="icu-queue">Moved queued message to position 2 of 4</div>
        <div id="dyn-credits">Available AI credits: 500</div>
        <div id="dyn-agent">Agent: Gemini Flash. Change it in the model menu.</div>
        <div id="dyn-allow-plugin">Allow the Firecrawl plugin to read web pages?</div>
        <div id="dyn-del-ws">Are you sure you want to delete the workspace feature-x?</div>
        <div id="dyn-del-hook">Are you sure you want to delete the hook "pre-commit"?</div>
        <div id="dyn-added">Added "Obsidian". Please continue.</div>
        <div id="dyn-adding">Adding... Firecrawl</div>
        <div id="dyn-back">Back to Obsidian</div>
        <div id="stat-back">Back to Customizations</div>
        <div id="stat-hooks">Hooks run local commands automatically during agent lifecycle events with access to conversation context.</div>
        <div id="stat-ws-agent">Workspace Agent</div>
        <div id="stat-payg">Pay-as-you-go enabled.</div>
        <div id="mp-cad">3D mechanical &amp; electrical CAD, PCB layout, FEA, CFD, thermal, and circuit simulation with an interactive 3D STEP/STL/GLB viewer. Build parametric parts and assemblies, run real physics solvers, and automate DFM checks.</div>
        <div id="mp-gcloud">Build, deploy, and manage Google Cloud with gcloud CLI safety, IAM/ADC authentication, project onboarding, and grounded docs. Includes Developer Knowledge MCP and on-demand skills for Cloud Run, GKE, BigQuery, Gemini platform, and more.</div>
    </body></html>`);
    t.after(() => dom.window.close());

    const win = dom.window;
    win.eval(loadRuntime());
    const doc = win.document;
    for (let i = 0; i < 20 && doc.getElementById('ctx-free').textContent === 'Free'; i++) {
        await settle();
    }

    assert.equal(doc.getElementById('ctx-pct').textContent, '42% 已用');
    assert.equal(doc.getElementById('ctx-tokens').textContent, '12.4k / 128k Token');
    assert.equal(doc.getElementById('ctx-free').textContent, '空闲');
    assert.equal(doc.getElementById('dyn-back').textContent, '返回 Obsidian');
    assert.ok(doc.getElementById('iframe-err1').textContent.includes('不支持跨源框架：跨站子框架（f2）'));
    assert.ok(doc.getElementById('iframe-err2').textContent.includes('不支持跨源框架：位于（120, 240）的原始 click'));
    assert.equal(doc.getElementById('icu-items').textContent, '5 项');
    assert.equal(doc.getElementById('icu-selected').textContent, '已选择 3 项');
    assert.equal(doc.getElementById('icu-tools-on').textContent, '4 个工具已启用');
    assert.equal(doc.getElementById('icu-tools-off').textContent, '1 个工具已排除');
    assert.equal(doc.getElementById('icu-rem').textContent, '再显示 10 项（还剩 25 项）');
    assert.equal(doc.getElementById('icu-stop').textContent, '停止所选的 2 项');
    assert.equal(doc.getElementById('icu-queue').textContent, '已将排队消息移至第 2 / 4 位');
    assert.equal(doc.getElementById('dyn-credits').textContent, '可用 AI 额度：500');
    assert.equal(doc.getElementById('dyn-agent').textContent, '智能体：Gemini Flash。请在模型菜单中更改。');
    assert.equal(doc.getElementById('dyn-allow-plugin').textContent, '要允许 Firecrawl 插件 read web pages 吗？');
    assert.equal(doc.getElementById('dyn-del-ws').textContent, '您确定要删除工作区 feature-x 吗？');
    assert.equal(doc.getElementById('dyn-del-hook').textContent, '确定要删除 Hook“pre-commit”吗？');
    assert.equal(doc.getElementById('dyn-added').textContent, '已添加“Obsidian”，请继续。');
    assert.equal(doc.getElementById('dyn-adding').textContent, '正在添加 Firecrawl');
    assert.equal(doc.getElementById('stat-back').textContent, '返回自定义');
    assert.ok(doc.getElementById('stat-hooks').textContent.includes('Hook 会在智能体生命周期事件期间自动运行本地命令'));
    assert.equal(doc.getElementById('stat-ws-agent').textContent, '工作区智能体');
    assert.equal(doc.getElementById('stat-payg').textContent, '已启用按量付费。');
    // Individual plugin descriptions stay in English per marketplace policy
    assert.equal(
        doc.getElementById('mp-cad').textContent,
        '3D mechanical & electrical CAD, PCB layout, FEA, CFD, thermal, and circuit simulation with an interactive 3D STEP/STL/GLB viewer. Build parametric parts and assemblies, run real physics solvers, and automate DFM checks.'
    );
    assert.equal(
        doc.getElementById('mp-gcloud').textContent,
        'Build, deploy, and manage Google Cloud with gcloud CLI safety, IAM/ADC authentication, project onboarding, and grounded docs. Includes Developer Knowledge MCP and on-demand skills for Cloud Run, GKE, BigQuery, Gemini platform, and more.'
    );
});
