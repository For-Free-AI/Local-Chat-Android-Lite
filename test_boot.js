// 启动冒烟测试：完整执行 chat.html 脚本 + 模拟核心交互
const fs = require("fs");
const vm = require("vm");
const HTML_PATH = fs.existsSync(__dirname + "/ChatApp/assets/chat.html")
  ? __dirname + "/ChatApp/assets/chat.html" : __dirname + "/assets/chat.html";
const html = fs.readFileSync(HTML_PATH, "utf8");
const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function makeEl(id) {
  const el = {
    id, dataset: {}, style: { setProperty: (k, v) => { el.style[k] = v; } }, children: [], _qs: {},
    _cls: new Set(), _handlers: {},
    value: "", textContent: "", scrollTop: 0, scrollHeight: 100,
    classList: {
      add: c => el._cls.add(c), remove: c => el._cls.delete(c),
      contains: c => el._cls.has(c),
      toggle: (c, f) => { if (f === undefined) { el._cls.has(c) ? el._cls.delete(c) : el._cls.add(c); } else { f ? el._cls.add(c) : el._cls.delete(c); } }
    },
    addEventListener: (ev, fn) => { (el._handlers[ev] ||= []).push(fn); },
    removeEventListener: () => {},
    appendChild: c => { el.children.push(c); return c; },
    append: (...c) => el.children.push(...c),
    remove: () => {},
    focus: () => {}, select: () => {},
    blur: () => { el._blurred = (el._blurred || 0) + 1; },
    querySelector: sel => el._qs[sel] ||= makeEl(id + "-q" + sel),
    querySelectorAll: () => [],
    closest: () => ({ dataset: {} }),
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0 })
  };
  let inner = "";
  Object.defineProperty(el, "innerHTML", {
    get: () => inner,
    set: v => { inner = v; el.children = []; }
  });
  return el;
}

function boot(extraStore, sysDarkVal) {
  const els = {}, requests = [], cancels = [], docHandlers = {}, timers = [];
  const sandbox = {
    console,
    URL, URLSearchParams,
    setTimeout: fn => { timers.push(fn); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1] = null; },
    requestAnimationFrame: fn => fn(),
    __timers: timers,
    localStorage: {
      _m: Object.assign({}, extraStore),
      getItem(k) { return this._m[k] ?? null; },
      setItem(k, v) { this._m[k] = String(v); }
    },
    navigator: { userAgent: "Android", clipboard: undefined },
    document: {
      getElementById: id => els[id] || (els[id] = makeEl(id)),
      createElement: tag => makeEl("dyn-" + tag),
      body: makeEl("body"),
      addEventListener: (ev, fn) => { (docHandlers[ev] ||= []).push(fn); },
      documentElement: { dataset: {} }
    },
    AndroidBridge: {
      stream: (id, url, method, body, tmo) => requests.push({ id, url, method, body, tmo }),
      probe: (id, url, tmo) => requests.push({ id, url, tmo, probe: true }),
      cancel: id => cancels.push(id),
      setStatusBarColor: () => {},
      ttsSpeak: () => {}, ttsStop: () => {},
      takePhoto: () => {}, pickImage: () => {}, pickDoc: () => {},
      sysDark: () => sysDarkVal === undefined ? true : !!sysDarkVal,
      shareText: () => {}, pickFile: () => {}, openUrl: () => {}
    },
    atob: s => Buffer.from(s, "base64").toString("latin1"),
    btoa: s => Buffer.from(s, "latin1").toString("base64"),
    prompt: () => null, alert: () => {}, confirm: () => {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: "chat.html" });
  // 预建面板元素：手势处理器可能在访问 $("sidebar") 之前就提前 return
  ["sidebar", "drawer", "lmask", "mask", "log", "dot", "toast", "actions", "atts", "upSheet"]
    .forEach(id => { els[id] ||= makeEl(id); });
  return { els, requests, sandbox, store: sandbox.localStorage._m, cancels, docHandlers, timers,
    runTimers: () => timers.forEach((fn, i) => { if (fn) timers[i] = null, fn(); }) };
}

/* 手势模拟：依次触发 document 上的 touchstart/touchmove/touchend */
function swipe(docHandlers, x0, y0, x1, y1, target) {
  const t = { clientX: x0, clientY: y0 };
  const mk = (x, y) => ({ touches: [{ clientX: x, clientY: y }], target: target || {} });
  (docHandlers.touchstart || []).forEach(fn => fn(mk(x0, y0)));
  (docHandlers.touchmove || []).forEach(fn => fn(mk(x1, y1)));
  (docHandlers.touchend || []).forEach(fn => fn({}));
}

let failed = 0;
function check(name, fn) {
  try { fn(); console.log("PASS " + name); }
  catch (e) { failed++; console.error("FAIL " + name + ":", e.message || e); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };

/* 1. 初始化 + 发送 + 流式 */
{
  const t = boot({ "chat.model": "m1" });
  check("1a 初始化无异常（TDZ）", () => {});
  check("1b 发送触发 /chat/completions", () => {
    t.els.input.value = "你好";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    assert(r, "未发起请求");
    assert(r.body.includes("你好"), "请求体缺少用户消息");
    assert(typeof r.tmo === "number", "缺超时参数");
    t.rid = r.id;
  });
  check("1c SSE 流式写历史并持久化", () => {
    vm.runInContext(`__chunk(${JSON.stringify(t.rid)}, 'data: {"choices":[{"delta":{"content":"hi"}}]}\\n')`, t.sandbox);
    vm.runInContext(`__done(${JSON.stringify(t.rid)}, 200)`, t.sandbox);
    const sess = JSON.parse(t.store["chat.sessions"]);
    const cur = sess.find(s => s.id === t.store["chat.cur"]);
    assert(cur.hist.some(m => m.role === "assistant" && m.content === "hi"), "回复未写入历史");
  });
}

/* 2. 上下文修剪：assistant 开头应被前推到 user 起始 */
{
  const t = boot({ "chat.model": "m1",
    "chat.sessions": JSON.stringify([{ id: "s1", name: "测试", hist: [
      { role: "assistant", content: "孤立的AI回复" },
      { role: "user", content: "q1" }, { role: "assistant", content: "a1" },
      { role: "user", content: "q2" }
    ]}]), "chat.cur": "s1" });
  check("2 上下文修剪到 user 起始", () => {
    t.els.input.value = "q3";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const msgs = JSON.parse(r.body).messages;
    assert(msgs[msgs.length - 1].content === "q3", "最后一条应为新消息");
    assert(msgs[0].role !== "assistant", "上下文不应以 assistant 开头");
  });
}

/* 3. 单协议：一律 OpenAI 兼容端点 */
{
  const t = boot({ "chat.model": "qwen",
    "chat.url": "http://192.168.137.61:8000/v1" });
  check("3 任何地址都走 /chat/completions 且带 max_tokens", () => {
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat"));
    assert(r.url === "http://192.168.137.61:8000/v1/chat/completions",
      "端点错误: " + r.url);
    const p = JSON.parse(r.body);
    assert(p.temperature !== undefined && p.top_p !== undefined, "缺少采样参数");
  });
}

/* 4. 网络异常自动重试一次 */
{
  const t = boot({ "chat.model": "m1" });
  check("4 网络异常自动重试一次后报错", () => {
    t.els.input.value = "x";
    t.els.send._handlers.click[0]();
    const r1 = t.requests[0];
    vm.runInContext(`__error(${JSON.stringify(r1.id)}, 'Connection refused')`, t.sandbox);
    assert(t.requests.length === 2, "应自动重发一次");
    vm.runInContext(`__error(${JSON.stringify(t.requests[1].id)}, 'Connection refused')`, t.sandbox);
    assert(t.requests.length === 2, "重试只允许一次");
  });
}

/* 5. Markdown：列表 / 表格 / 代码 */
{
  const t = boot({ "chat.model": "m1" });
  check("5 Markdown 列表/表格/代码渲染", () => {
    const mdSrc = "md(" + JSON.stringify("### 标题\n- 甲\n- 乙\n1. 一\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x=1\n```") + ")";
    const html = vm.runInContext(mdSrc, t.sandbox);
    assert(html.includes("letter-spacing"), "标题");
    assert(html.includes("<ul>") && html.includes("<li>甲</li>") && html.includes("<ol>"), "列表");
    assert(html.includes("<table>") && html.includes("<th>a</th>") && html.includes("<td>1</td>"), "表格");
    assert(html.includes("<pre>") && html.includes("let x=1"), "代码块");
  });
}

/* 6. 流式中点击收起思考块，状态不被流式重渲染覆盖 */
{
  const t = boot({ "chat.model": "m1" });
  check("6 r.think 与 body._think 同引用，收起状态在流式中保持", () => {
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    const rid = t.requests[0].id;
    vm.runInContext(`__chunk(${JSON.stringify(rid)}, 'data: {"choices":[{"delta":{"content":"<think>思考中..."}}]}\\n')`, t.sandbox);
    vm.runInContext(`__chunk(${JSON.stringify(rid)}, 'data: {"choices":[{"delta":{"content":"继续"}}]}\\n')`, t.sandbox);
    const r = vm.runInContext("Object.values(openReqs)[0]", t.sandbox);
    assert(r && r.think && r.body._think && r.think === r.body._think,
      "r.think 与 body._think 不是同一对象，折叠状态会丢失");
    // 用户点击收起 → 状态写入共享对象 → 下一次流式渲染保持折叠
    r.think[0] = false;
    vm.runInContext(`__chunk(${JSON.stringify(rid)}, 'data: {"choices":[{"delta":{"content":"x"}}]}\\n')`, t.sandbox);
    assert(r.think[0] === false, "流式重渲染不应重置折叠状态");
    const bodyHtml = r.body.innerHTML;
    assert(/class="think[ "]/.test(bodyHtml) && !/class="think open/.test(bodyHtml),
      "折叠后仍渲染为展开状态");
  });
}

/* 7. 思考块折叠 */
{
  const t = boot({ "chat.model": "m1" });
  check("7a 已结束的 think 默认折叠", () => {
    const html = vm.runInContext("md(" + JSON.stringify("前言<think>内部推理</think>答案") + ")", t.sandbox);
    assert(html.includes('class="think"'), "缺少 think 容器: " + html.slice(0, 120));
    assert(!/class="think open/.test(html), "已结束的思考块应默认折叠");
    assert(html.includes("内部推理"), "思考内容缺失");
    assert(html.includes("思考过程"), "缺少标题");
  });
  check("7b 未闭合 think 默认展开并标记思考中", () => {
    const html = vm.runInContext("md(" + JSON.stringify("<think>还在想") + ")", t.sandbox);
    assert(/class="think open stream"/.test(html), "未闭合应展开: " + html.slice(0, 120));
    assert(html.includes("思考中"), "应显示思考中");
  });
  check("7c 折叠状态可由 st 覆盖", () => {
    const html = vm.runInContext("md(" + JSON.stringify("<think>x</think>y") + ", {0:true})", t.sandbox);
    assert(/class="think open"/.test(html), "状态未生效");
  });
}

/* 8. 代码块增强 */
{
  const t = boot({ "chat.model": "m1" });
  check("8 代码块带语言标签与复制按钮", () => {
    const html = vm.runInContext("md(" + JSON.stringify("```python\nprint(1)\n```") + ")", t.sandbox);
    assert(html.includes('class="cb"'), "缺少 cb 容器");
    assert(html.includes('class="lang">python'), "缺少语言标签");
    assert(html.includes('class="copy"'), "缺少复制按钮");
    assert(html.includes("<pre><code>"), "缺少 pre/code");
    assert(html.includes("print(1)"), "代码内容缺失");
  });
  check("8b 未闭合代码块仍可渲染", () => {
    const html = vm.runInContext("md(" + JSON.stringify("```js\nlet a=1") + ")", t.sandbox);
    assert(html.includes('class="cb open"') && html.includes("let a=1"), "流式代码块渲染失败");
  });
}

/* 9. 复杂 Markdown */
{
  const t = boot({ "chat.model": "m1" });
  check("9 嵌套列表 / 任务 / 引用 / 分隔线", () => {
    const src = "- 一级\n  - 二级\n- [x] 已完成\n- [ ] 待办\n\n> 引用行\n\n---";
    const html = vm.runInContext("md(" + JSON.stringify(src) + ")", t.sandbox);
    assert(html.includes("<ul>") && html.includes("二级"), "嵌套列表失败");
    assert(html.includes("☑") && html.includes("☐"), "任务清单失败");
    assert(html.includes("<blockquote>") && html.includes("引用行"), "引用失败");
    assert(html.includes("<hr>"), "分隔线失败");
  });
  check("9b 表格对齐与行内格式", () => {
    const src = "| 左 | 中 | 右 |\n|:--|:--:|--:|\n| **粗** | `c` | ~~删~~ |";
    const html = vm.runInContext("md(" + JSON.stringify(src) + ")", t.sandbox);
    assert(html.includes("text-align:center") && html.includes("text-align:right"), "对齐未生效");
    assert(html.includes("<b>粗</b>") && html.includes("<code>c</code>") && html.includes("<s>删</s>"), "行内格式失败");
  });
  check("9c 链接与 HTML 转义", () => {
    const html = vm.runInContext("md(" + JSON.stringify("[官网](https://a.com/x) <script>alert(1)</script>") + ")", t.sandbox);
    assert(/<a href="https:\/\/a\.com\/x"/.test(html), "链接未渲染");
    assert(!html.includes("<script>"), "HTML 未转义");
  });
}

/* 10. 思考内容不回传模型 */
{
  const t = boot({ "chat.model": "m1",
    "chat.sessions": JSON.stringify([{ id: "s1", name: "t", hist: [
      { role: "user", content: "q1" },
      { role: "assistant", content: "<think>秘密推理</think>公开答案" },
      { role: "user", content: "q2" }
    ]}]), "chat.cur": "s1" });
  check("10 请求体中剔除 think 内容", () => {
    t.els.input.value = "q3";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const msgs = JSON.parse(r.body).messages;
    const asst = msgs.find(m => m.role === "assistant");
    assert(asst && asst.content === "公开答案", "think 未剔除: " + JSON.stringify(asst));
    assert(!r.body.includes("秘密推理"), "请求体仍含思考内容");
  });
}

/* 11. 获取模型列表 / 设置 / 取消 */
{
  const t = boot({ "chat.url": "http://127.0.0.1:8080/v1", "chat.model": "m1" });
  check("11a 获取模型使用输入框地址并回填模型名", () => {
    t.els.fUrl.value = "http://192.168.137.61:8000/v1";
    t.els.btnFetchModels.onclick();
    const r = t.requests[0];
    assert(r.probe, "应走专用 probe 通道");
    assert(r.url === "http://192.168.137.61:8000/v1/models", "用了旧地址: " + r.url);
    const body = JSON.stringify('{"data":[{"id":"m8"},{"id":"m9"}]}');
    vm.runInContext("__probeResult(" + JSON.stringify(vm.runInContext("PROBE.id", t.sandbox))
      + "," + JSON.stringify(r.url) + ",200," + body + ")", t.sandbox);
    assert(t.store["chat.model"] === "m8", "探测结果未持久化: " + t.store["chat.model"]);
    assert(t.els.fModel.value === "m8", "模型名未回填输入框");
    // 过期重复回调应被忽略
    const before = t.store["chat.model"];
    vm.runInContext("__probeResult(" + JSON.stringify("p-stale") + "," + JSON.stringify(r.url)
      + ',200,' + body + ")", t.sandbox);
    assert(t.store["chat.model"] === before, "过期回调未被忽略");
  });
  check("11b 探测失败后状态复位且可再次发起", () => {
    t.els.fUrl.value = "http://192.168.137.61:8000/v1";
    const n0 = t.requests.length;
    t.els.btnFetchModels.onclick();
    const r0 = t.requests[t.requests.length - 1];
    vm.runInContext("__probeFail(" + JSON.stringify(vm.runInContext("PROBE.id", t.sandbox))
      + "," + JSON.stringify(r0.url) + ',"Failed to connect to /192.168.137.61:8000")', t.sandbox);
    assert(vm.runInContext("PROBE.busy", t.sandbox) === false, "失败后未解锁");
    t.els.btnFetchModels.onclick();
    assert(t.requests.length === n0 + 2, "失败后无法再次发起");
  });
  check("11c 设置输入实时生效（无需保存）", () => {
    t.els.fModel.value = "live-model";
    t.els.fModel._handlers.input[0]();
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    assert(r && JSON.parse(r.body).model === "live-model", "设置未实时生效");
  });
  check("11d 停止按钮真正取消底层连接", () => {
    t.els.input.value = "x2";
    t.els.send._handlers.click[0]();
    const rid = t.requests[t.requests.length - 1].id;
    t.els.send._handlers.click[0]();
    assert(t.cancels.includes(rid), "未调用 cancel: " + JSON.stringify(t.cancels));
  });
}

/* 12. 全屏滑动手势 */
{
  const t = boot({ "chat.model": "m1" });
  check("12a 全屏右滑呼出左侧会话栏", () => {
    swipe(t.docHandlers, 150, 400, 260, 402);
    assert(t.els.sidebar.classList.contains("open"), "右滑未打开会话栏");
    assert(t.els.lmask.classList.contains("show"), "遮罩未显示");
  });
  check("12b 全屏左滑呼出右侧设置栏", () => {
    const t2 = boot({ "chat.model": "m1" });
    swipe(t2.docHandlers, 300, 400, 180, 401);
    assert(t2.els.drawer.classList.contains("open"), "左滑未打开设置栏");
    assert(t2.els.mask.classList.contains("show"), "遮罩未显示");
    assert(!t2.els.sidebar.classList.contains("open"), "左滑误开会话栏");
  });
  check("12c 竖向滑动不触发面板", () => {
    const t2 = boot({ "chat.model": "m1" });
    swipe(t2.docHandlers, 200, 300, 210, 500);
    assert(!t2.els.sidebar.classList.contains("open"), "竖滑误开会话栏");
    assert(!t2.els.drawer.classList.contains("open"), "竖滑误开设置栏");
    swipe(t2.docHandlers, 200, 300, 195, 500);
    assert(!t2.els.sidebar.classList.contains("open"), "竖滑（向上）误开会话栏");
  });
  check("12d 横向滚动区（表格/短语条）与输入框内不触发", () => {
    const t3 = boot({ "chat.model": "m1" });
    const inTbl = { closest: sel => sel.includes("tbl") ? {} : null };
    swipe(t3.docHandlers, 100, 400, 220, 402, inTbl);
    assert(!t3.els.sidebar.classList.contains("open"), "表格横滑误开会话栏");
    const inInput = { closest: sel => sel.includes("input") ? {} : null };
    swipe(t3.docHandlers, 100, 400, 220, 402, inInput);
    assert(!t3.els.sidebar.classList.contains("open"), "输入框内横滑误开会话栏");
  });
  check("12e 面板打开时反向滑动关闭", () => {
    const t4 = boot({ "chat.model": "m1" });
    swipe(t4.docHandlers, 150, 400, 280, 401);
    assert(t4.els.sidebar.classList.contains("open"), "未打开");
    swipe(t4.docHandlers, 250, 400, 120, 401); // 左滑关闭会话栏
    assert(!t4.els.sidebar.classList.contains("open"), "反向滑动未关闭会话栏");
    swipe(t4.docHandlers, 200, 400, 60, 401);
    assert(t4.els.drawer.classList.contains("open"), "未打开设置栏");
    swipe(t4.docHandlers, 100, 400, 240, 401); // 右滑关闭设置栏
    assert(!t4.els.drawer.classList.contains("open"), "反向滑动未关闭设置栏");
  });
}

/* 13. 停止清光标 + 裸链接标点 */
{
  const t = boot({ "chat.model": "m1" });
  check("13a 停止时无内容清掉光标", () => {
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    t.els.send._handlers.click[0](); // 立即停止（raw 为空）
    const r = vm.runInContext("Object.values(openReqs)", t.sandbox);
    assert(r.length === 0, "请求未清理");
  });
  check("13b 裸链接尾随标点被剥离", () => {
    const html = vm.runInContext("md(" + JSON.stringify("详见 https://a.com/docs。") + ")", t.sandbox);
    assert(/href="https:\/\/a\.com\/docs"/.test(html), "句号未剥离: " + html);
    assert(html.includes("</a>。"), "句号应保留在链接外");
  });
}

/* 14. 手势阈值 40px / 竖滑容忍 30px / 呼出面板收起输入栏 */
{
  check("14a 滑动 40px 阈值生效", () => {
    const t = boot({ "chat.model": "m1" });
    swipe(t.docHandlers, 200, 400, 239, 402); // 39px 不足
    assert(!t.els.sidebar.classList.contains("open"), "39px 不应触发");
    swipe(t.docHandlers, 200, 400, 246, 402); // 46px 足够
    assert(t.els.sidebar.classList.contains("open"), "46px 应触发");
  });
  check("14b 竖滑容忍度 30px：横向占优仍触发，竖向占优放弃", () => {
    const t = boot({ "chat.model": "m1" });
    swipe(t.docHandlers, 200, 300, 245, 335); // dx=45, dy=35（横向占优）
    assert(t.els.sidebar.classList.contains("open"), "横向占优的斜滑未触发");
    const t2 = boot({ "chat.model": "m1" });
    swipe(t2.docHandlers, 200, 300, 220, 332); // dx=20, dy=32（竖向占优）
    assert(!t2.els.sidebar.classList.contains("open"), "竖向占优不应触发");
  });
  check("14c 手势呼出面板时输入栏失焦（收起键盘）", () => {
    const t = boot({ "chat.model": "m1" });
    const before = t.els.input._blurred || 0;
    swipe(t.docHandlers, 150, 400, 260, 402);
    assert((t.els.input._blurred || 0) > before, "右滑开会话栏未 blur 输入框");
    const t2 = boot({ "chat.model": "m1" });
    const b2 = t2.els.input._blurred || 0;
    swipe(t2.docHandlers, 300, 400, 180, 401);
    assert((t2.els.input._blurred || 0) > b2, "左滑开设置栏未 blur 输入框");
    // 按钮点击路径也走同一函数
    t2.els.menuBtn.onclick();
    assert((t2.els.input._blurred || 0) > b2 + 1, "按钮打开会话栏未 blur 输入框");
    t2.els.gear.onclick();
    assert((t2.els.input._blurred || 0) > b2 + 2, "按钮打开设置栏未 blur 输入框");
  });
}

/* 15. 默认地址迁移 + 主题跟随系统 */
{
  check("15a 旧默认地址静默迁移到 localhost:8000", () => {
    const t = boot({ "chat.url": "http://127.0.0.1:8080/v1" });
    assert(vm.runInContext("S.url", t.sandbox) === "http://localhost:8000/v1",
      "旧默认地址未迁移: " + vm.runInContext("S.url", t.sandbox));
    const t2 = boot({ "chat.url": "http://192.168.137.61:8000/v1" });
    assert(vm.runInContext("S.url", t2.sandbox) === "http://192.168.137.61:8000/v1",
      "用户自定义地址不应被改写");
  });
  check("15b 主题跟随系统（Java 夜间模式桥）+ 旧默认值迁移", () => {
    const t = boot({});
    assert(vm.runInContext("S.theme", t.sandbox) === "auto", "默认主题应为 auto");
    assert(t.sandbox.document.documentElement.dataset.theme === "dark",
      "系统深色（sysDark=true）应得深色");
    // 系统浅色 → auto 得浅色
    const t4 = boot({}, false);
    assert(t4.sandbox.document.documentElement.dataset.theme === "light",
      "系统浅色（sysDark=false）应得浅色");
    // v1.8 持久化过的旧默认 "dark" 应迁移为 auto
    const t3 = boot({ "chat.theme": "dark" });
    assert(vm.runInContext("S.theme", t3.sandbox) === "auto", "旧默认 dark 未迁移为 auto");
    assert(t3.sandbox.document.documentElement.dataset.theme === "dark",
      "迁移后系统深色应得深色");
    // 用户手动选过的浅色不受迁移影响
    const t2 = boot({ "chat.theme": "light" });
    assert(vm.runInContext("S.theme", t2.sandbox) === "light", "手动浅色被误迁移");
    assert(t2.sandbox.document.documentElement.dataset.theme === "light", "浅色设置未生效");
  });
}

/* 16. 上传附件：图片多模态 payload / 文件文本拼入 / 二进制拒绝 */
{
  check("16a 图片附件按 OpenAI vision 格式发送", () => {
    const t = boot({ "chat.model": "m1" });
    const b64 = Buffer.from("fakejpeg").toString("base64");
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "cat.jpg", mime: "image/jpeg", kind: "image", data: b64 }))})`, t.sandbox);
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 1, "附件未入列");
    assert(t.els.atts.classList.contains("show"), "附件条未显示");
    t.els.input.value = "这是什么";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const msgs = JSON.parse(r.body).messages;
    const last = msgs[msgs.length - 1];
    assert(Array.isArray(last.content), "带图消息应为多模态数组");
    const imgPart = last.content.find(p => p.type === "image_url");
    assert(imgPart && imgPart.image_url.url === "data:image/jpeg;base64," + b64, "图片 data URL 缺失");
    assert(last.content[0].type === "text" && last.content[0].text === "这是什么", "文本部分缺失");
    // 历史里留存附件且显示串带标记
    const sess = JSON.parse(t.store["chat.sessions"]);
    const cur = sess.find(s => s.id === t.store["chat.cur"]);
    assert(cur.hist[0].atts && cur.hist[0].atts.length === 1, "附件未写入历史");
    assert(cur.hist[0].content.includes("cat.jpg"), "显示串缺附件标记");
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 0, "发送后附件未清空");
  });
  check("16b 文本文件内容拼进消息", () => {
    const t = boot({ "chat.model": "m1" });
    const b64 = Buffer.from("第一行内容\n第二行内容", "utf8").toString("base64");
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "notes.txt", mime: "text/plain", kind: "text", data: b64 }))})`, t.sandbox);
    t.els.input.value = "总结附件";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const msgs = JSON.parse(r.body).messages;
    const last = msgs[msgs.length - 1];
    assert(Array.isArray(last.content), "带文件消息应为数组");
    const txt = last.content.find(p => p.type === "text").text;
    assert(txt.includes("总结附件"), "用户文本缺失");
    assert(txt.includes("[附件 notes.txt]") && txt.includes("第二行内容"), "文件内容未拼入");
  });
  check("16c 二进制文件被拒绝", () => {
    const t = boot({ "chat.model": "m1" });
    const b64 = Buffer.from("PK\x03\x04binaryjunk\x00\x01\x02").toString("base64");
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "a.zip", mime: "application/zip", kind: "text", data: b64 }))})`, t.sandbox);
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 0, "二进制不应入列");
    assert(!t.els.atts.classList.contains("show"), "附件条不应显示");
  });
  check("16d 历史轮次的旧附件消息只发文本占位", () => {
    const t = boot({ "chat.model": "m1",
      "chat.sessions": JSON.stringify([{ id: "s1", name: "t", hist: [
        { role: "user", content: "q-old\n🖼 old.jpg", text: "q-old",
          atts: [{ kind: "image", name: "old.jpg", mime: "image/jpeg", data: "AAAA" }] }
      ]}]), "chat.cur": "s1" });
    t.els.input.value = "q-new";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const msgs = JSON.parse(r.body).messages;
    assert(!r.body.includes("data:image/jpeg;base64,AAAA"), "旧图片不应重复上传");
    assert(msgs[0].content.includes("q-old"), "旧消息文本应保留");
    const last = msgs[msgs.length - 1];
    assert(last.content === "q-new", "最新消息应为纯文本");
  });
  check("16e 仅附件无文本也可发送并自动命名", () => {
    const t = boot({ "chat.model": "m1" });
    const b64 = Buffer.from("fakepng").toString("base64");
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "截图.png", mime: "image/png", kind: "image", data: b64 }))})`, t.sandbox);
    t.els.input.value = "";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    assert(r, "仅附件应可发送");
    const msgs = JSON.parse(r.body).messages;
    const last = msgs[msgs.length - 1];
    assert(Array.isArray(last.content) && last.content[0].text === "（见图片）", "空文本兜底缺失");
    const sess = JSON.parse(t.store["chat.sessions"]);
    const cur = sess.find(s => s.id === t.store["chat.cur"]);
    assert(cur.name === "截图.png", "会话未按附件名命名: " + cur.name);
  });
  check("16f 上传错误回调有提示且不崩溃", () => {
    const t = boot({ "chat.model": "m1" });
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify({ err: "无法启动相机" }))})`, t.sandbox);
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 0, "错误不应入列");
    vm.runInContext("__att('not-json')", t.sandbox); // 异常数据不崩溃
  });
}

/* 17. 附件卡片渲染 + 图片全屏查看器 */
{
  const b64 = Buffer.from("fakejpeg").toString("base64");
  function addImg(t) {
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "cat.jpg", mime: "image/jpeg", kind: "image", data: b64 }))})`, t.sandbox);
  }
  check("17a 图片附件渲染为缩略图卡片", () => {
    const t = boot({ "chat.model": "m1" });
    addImg(t);
    const card = t.els.atts.children[0];
    assert(card && card.children[0].className === "thumb", "缺缩略图");
    assert(card.children[0].src === "data:image/jpeg;base64," + b64, "缩略图 data URL 错误");
    assert(card.children[1].textContent === "JPG", "类型角标错误: " + card.children[1].textContent);
    assert(card.children[2].className === "ax", "缺删除角标");
    assert(t.els.atts.children.length === 1, "卡片数量错误");
  });
  check("17b 点缩略图打开全屏查看器，点击关闭", () => {
    const t = boot({ "chat.model": "m1" });
    addImg(t);
    const img = t.els.atts.children[0].children[0];
    img.onclick();
    assert(t.els.viewer.classList.contains("show"), "查看器未打开");
    assert(t.els.viewerImg.src === "data:image/jpeg;base64," + b64, "查看器图片错误");
    t.els.viewer.onclick();
    assert(!t.els.viewer.classList.contains("show"), "查看器未关闭");
  });
  check("17c 文本附件只写名称卡片（无图标）+ 类型角标", () => {
    const t = boot({ "chat.model": "m1" });
    const b64t = Buffer.from("内容", "utf8").toString("base64");
    vm.runInContext(`__att(${JSON.stringify(JSON.stringify(
      { name: "notes.md", mime: "text/markdown", kind: "text", data: b64t }))})`, t.sandbox);
    const card = t.els.atts.children[0];
    assert(card.children[0].className === "nm" && card.children[0].textContent === "notes.md",
      "第一子元素应为文件名（不要图标）");
    assert(card.children[1].textContent === "MD", "类型角标错误: " + card.children[1].textContent);
    assert(card.children.length === 3, "应只有 名称+角标+删除 三个子元素");
  });
  check("17d 删除角标移除对应附件", () => {
    const t = boot({ "chat.model": "m1" });
    addImg(t); addImg(t);
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 2, "两个附件未入列");
    t.els.atts.children[0].children[t.els.atts.children[0].children.length - 1].onclick();
    assert(vm.runInContext("pendingAtts.length", t.sandbox) === 1, "删除失败");
    assert(t.els.atts.children.length === 1, "卡片未同步刷新");
  });
  check("17e 附件区/查看器内横滑不触发侧边栏手势", () => {
    const t = boot({ "chat.model": "m1" });
    const inAtts = { closest: sel => sel.includes("atts") ? {} : null };
    swipe(t.docHandlers, 100, 400, 240, 402, inAtts);
    assert(!t.els.sidebar.classList.contains("open"), "附件区右滑误开会话栏");
    swipe(t.docHandlers, 240, 400, 100, 402, inAtts);
    assert(!t.els.drawer.classList.contains("open"), "附件区左滑误开设置栏");
    const inViewer = { closest: sel => sel.includes("viewer") ? {} : null };
    swipe(t.docHandlers, 100, 400, 240, 402, inViewer);
    assert(!t.els.sidebar.classList.contains("open"), "查看器内右滑误开会话栏");
    swipe(t.docHandlers, 240, 400, 100, 402, inViewer);
    assert(!t.els.drawer.classList.contains("open"), "查看器内左滑误开设置栏");
  });
}

/* 18. 超时中断保留部分内容 / 纯文本复制 / 表格复制按钮 / 双击操作条 */
{
  check("18a 超时中断时已生成内容保留入历史并标注", () => {
    const t = boot({ "chat.model": "m1" });
    t.els.input.value = "长文本";
    t.els.send._handlers.click[0]();
    const rid = t.requests[0].id;
    vm.runInContext(`__chunk(${JSON.stringify(rid)}, 'data: {"choices":[{"delta":{"content":"部分回答已生成"}}]}\\n')`, t.sandbox);
    vm.runInContext(`__error(${JSON.stringify(rid)}, 'timeout')`, t.sandbox);
    const sess = JSON.parse(t.store["chat.sessions"]);
    const cur = sess.find(s => s.id === t.store["chat.cur"]);
    assert(cur.hist.some(m => m.role === "assistant" && m.content === "部分回答已生成"),
      "中断后部分内容丢失");
    assert(t.els.dot.className === "", "中断后状态点应为非成功态");
    assert(vm.runInContext("S.busy", t.sandbox) === false, "中断后应结束忙碌态");
    const t2 = boot({ "chat.model": "m1" });
    t2.els.input.value = "hi";
    t2.els.send._handlers.click[0]();
    vm.runInContext(`__error(${JSON.stringify(t2.requests[0].id)}, 'timeout')`, t2.sandbox);
    assert(t2.requests.length === 2, "空内容超时仍应自动重试一次");
  });
  check("18b mdToPlain 转纯文本（去 markdown 符号与思考块）", () => {
    const t = boot({ "chat.model": "m1" });
    const src = "<think>内部推理</think>### 标题\n**加粗**和*斜体*与`代码`\n[链接](https://a.com)\n- 列表项\n| a | b |\n|---|---|\n| 1 | 2 |";
    const out = vm.runInContext("mdToPlain(" + JSON.stringify(src) + ")", t.sandbox);
    assert(out.includes("标题") && !out.includes("###"), "标题号未去除");
    assert(out.includes("加粗") && !out.includes("**"), "加粗未去除");
    assert(out.includes("代码") && !out.includes("`"), "行内代码反引号未去除");
    assert(out.includes("链接（https://a.com）"), "链接未转为文本: " + out);
    assert(out.includes("列表项") && !/-\s+列表项/.test(out), "列表符号未去除");
    assert(out.includes("| a | b |") && out.includes("| 1 | 2 |"), "表格行应保留");
    assert(!out.includes("内部推理"), "思考块未剔除");
  });
  check("18c 表格带左下角复制按钮，点击复制 TSV", () => {
    const t = boot({ "chat.model": "m1" });
    const html = vm.runInContext("md(" + JSON.stringify("| a | b |\n|---|---|\n| 1 | 2 |") + ")", t.sandbox);
    assert(html.includes('class="tblwrap"'), "缺 tblwrap 容器");
    assert(html.includes('class="tblcopy"'), "缺复制按钮");
    const cap = [];
    t.sandbox.navigator.clipboard = { writeText: s => { cap.push(s); return { catch: () => {} }; } };
    // 构造可查 DOM 的表格卡片，走点击委托逻辑
    const card = t.sandbox.document.createElement("div");
    card.innerHTML = html;
    card._qs["table"] = { rows: [
      { cells: [{ textContent: " a " }, { textContent: " b " }] },
      { cells: [{ textContent: " 1 " }, { textContent: " 2 " }] }
    ] };
    const btn = { parentElement: card };
    const fakeEvt = { target: { closest: sel => sel === ".tblcopy" ? btn : null } };
    (t.els.log._handlers.click || []).forEach(fn => { fn(fakeEvt); });
    assert(cap.length === 1 && cap[0] === "a\tb\n1\t2", "TSV 内容错误: " + JSON.stringify(cap));
  });
  check("18d 长按消息弹操作条，拖动（touchmove）取消", () => {
    const t = boot({ "chat.model": "m1" });
    const msgStub = { dataset: { idx: "0" }, closest: () => msgStub };
    const mkEv = () => ({ target: msgStub, touches: [{ clientX: 100, clientY: 200 }] });
    const ts = t.els.log._handlers.touchstart || [];
    assert(ts.length > 0, "缺 touchstart 长按处理器");
    ts.forEach(fn => fn(mkEv()));
    assert(!t.els.actions.classList.contains("open"), "长按未到时长不应弹条");
    t.runTimers();
    assert(t.els.actions.classList.contains("open"), "长按未弹操作条");
    const t2 = boot({ "chat.model": "m1" });
    const m2 = { dataset: { idx: "1" }, closest: () => m2 };
    (t2.els.log._handlers.touchstart || []).forEach(fn => fn({ target: m2, touches: [{ clientX: 100, clientY: 200 }] }));
    (t2.els.log._handlers.touchmove || []).forEach(fn => fn({ touches: [{ clientX: 100, clientY: 260 }] }));
    t2.runTimers();
    assert(!t2.els.actions.classList.contains("open"), "拖动选择文本时不应弹条");
  });
  check("18e 操作条复制回退为复制原文", () => {
    const t = boot({ "chat.model": "m1",
      "chat.sessions": JSON.stringify([{ id: "s1", name: "t", hist: [
        { role: "assistant", content: "<think>秘密</think>**答案**内容" }
      ]}]), "chat.cur": "s1" });
    const cap = [];
    t.sandbox.navigator.clipboard = { writeText: s => { cap.push(s); return { catch: () => {} }; } };
    vm.runInContext("showActions(0)", t.sandbox);
    t.els.aCopy.onclick();
    assert(cap.length === 1 && cap[0] === "**答案**内容",
      "复制应保留原文（仅去思考块）: " + JSON.stringify(cap));
  });
}

/* 19. 设置面板重构：按钮位置 / 删除保存清空 / 滑条 / 更改即生效并收起 */
{
  const html = require("fs").readFileSync((require("fs").existsSync(__dirname + "/ChatApp/assets/chat.html") ? __dirname + "/ChatApp/assets/chat.html" : __dirname + "/assets/chat.html"), "utf8");
  check("19a 获取模型按钮位于模型名称之后，保存/清空按钮已移除", () => {
    const drawer = html.slice(html.indexOf('id="drawer"'), html.indexOf('id="toast"'));
    const iModel = drawer.indexOf('id="fModel"');
    const iFetch = drawer.indexOf('id="btnFetchModels"');
    assert(iModel >= 0 && iFetch > iModel, "获取模型按钮不在模型名称下方");
    assert(!drawer.includes('id="btnSave"'), "保存按钮未移除");
    assert(!drawer.includes('id="btnClear"'), "清空按钮未移除");
    assert(html.includes('id="btnClear"') === false || html.indexOf('id="btnClear"') < 0,
      "全页不应再有清空按钮");
  });
  check("19b temperature/top_p/max_tokens 等改为滑条", () => {
    const drawer = html.slice(html.indexOf('id="drawer"'), html.indexOf('id="toast"'));
    ['id="fTemp" type="range"', 'id="fTopP" type="range"', 'id="fMax" type="range"',
     'id="fRounds" type="range"', 'id="fTimeout" type="range"'].forEach(s =>
      assert(drawer.includes(s), "缺滑条: " + s));
    assert(drawer.includes('id="vTemp"') && drawer.includes('id="vMax"'), "缺数值角标");
  });
  check("19c 设置 change 后自动收起侧边栏且立即生效", () => {
    const t = boot({ "chat.model": "m1" });
    vm.runInContext("openDrawer()", t.sandbox);
    assert(t.els.drawer.classList.contains("open"), "未打开");
    t.els.fTheme.value = "light";
    (t.els.fTheme._handlers.change || []).forEach(fn => fn());
    assert(vm.runInContext("S.theme", t.sandbox) === "light", "设置未生效");
    assert(t.sandbox.document.documentElement.dataset.theme === "light", "主题未立即应用");
    assert(!t.els.drawer.classList.contains("open"), "change 后未收起设置栏");
    t.runTimers(); // 防抖 400ms 到期后持久化
    assert(t.store["chat.theme"] === "light", "设置未持久化");
  });
  check("19d 滑条值写入 S 并实时生效", () => {
    const t = boot({ "chat.model": "m1" });
    t.els.fTemp.value = "1.5";
    (t.els.fTemp._handlers.input || []).forEach(fn => fn());
    assert(vm.runInContext("S.temp", t.sandbox) === "1.5", "滑条值未生效");
    t.els.fMax.value = "512";
    (t.els.fMax._handlers.input || []).forEach(fn => fn());
    assert(vm.runInContext("S.max", t.sandbox) === 512, "max_tokens 滑条未生效");
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    const r = t.requests.find(r => r.url.includes("/chat/completions"));
    const p = JSON.parse(r.body);
    assert(p.temperature === 1.5 && p.max_tokens === 512, "请求体参数未更新");
  });
  check("19e temperature/top_p 为 0 时不被默认值吞掉", () => {
    const t = boot({ "chat.model": "m1", "chat.temp": "0", "chat.topP": "0" });
    t.els.input.value = "hi";
    t.els.send._handlers.click[0]();
    const p = JSON.parse(t.requests.find(r => r.url.includes("/chat/completions")).body);
    assert(p.temperature === 0, "temperature=0 被吞成默认值: " + p.temperature);
    assert(p.top_p === 0, "top_p=0 被吞成默认值: " + p.top_p);
  });
}

/* ===== 20. 滑条体验与恢复默认 ===== */
{
  check("20a 滑条 change（松手）不收起设置栏", () => {
    const t = boot({ "chat.model": "m1" });
    vm.runInContext("openDrawer()", t.sandbox);
    t.els.fTemp.value = "1.2";
    (t.els.fTemp._handlers.change || []).forEach(fn => fn({ target: { type: "range" } }));
    assert(vm.runInContext("S.temp", t.sandbox) === "1.2", "滑条 change 未生效");
    assert(t.els.drawer.classList.contains("open"), "滑条松手不应收起设置栏");
    assert((t.els.fTemp.style["--p"] || "").includes("%"), "填充比例未更新: " + JSON.stringify(t.els.fTemp.style));
    // 对比：下拉选择 change 仍收起
    t.els.fTheme.value = "dark";
    (t.els.fTheme._handlers.change || []).forEach(fn => fn({ target: { type: "select-one" } }));
    assert(!t.els.drawer.classList.contains("open"), "下拉选择后未收起");
  });
  check("20b 恢复默认值：参数复位、地址/模型名保留", () => {
    const t = boot({ "chat.model": "my-model", "chat.url": "http://192.168.137.61:8000/v1",
      "chat.temp": "1.8", "chat.max": "4096", "chat.theme": "light", "chat.sys": "你是个机器人" });
    vm.runInContext("openDrawer()", t.sandbox);
    t.els.btnReset.onclick();
    const S = vm.runInContext("({temp:S.temp,max:S.max,theme:S.theme,sys:S.sys,stream:S.stream,url:S.url,model:S.model})", t.sandbox);
    assert(S.temp === "0.7" && S.max === 0, "参数未复位: " + JSON.stringify(S));
    assert(S.theme === "auto" && S.sys === "", "主题/系统提示词未复位");
    assert(S.stream === true, "流式未复位");
    assert(S.url === "http://192.168.137.61:8000/v1" && S.model === "my-model", "地址/模型名不应被重置");
    assert(String(t.els.fTemp.value) === "0.7" && String(t.els.fMax.value) === "0", "滑条控件未同步");
    assert(t.els.drawer.classList.contains("open"), "恢复默认不应收起面板");
    t.runTimers();
    assert(t.store["chat.temp"] === "0.7" && t.store["chat.theme"] === "auto", "复位未持久化");
  });
}

if (failed) { console.error("=== " + failed + " FAILED ==="); process.exit(1); }
console.log("=== SMOKE TEST ALL PASS ===");
