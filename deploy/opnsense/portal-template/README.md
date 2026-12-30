# OPNsense 26.7 Captive Portal 自定义模板（office-portal-v1）

## 1. 结论：OPNsense 能直接使用原来的两个 HTML 吗？

**不能直接使用。** 需要把两个页面改造成 OPNsense 的 API 版本；融合成一个
`index.html` 是可行的，本目录就是成品。

原文件不能直接用的原因：

- OPNsense 自定义模板是 **纯静态文件**，由 lighttpd chroot 提供，不支持
  PHP、服务端模板或变量替换。原登录页里的 `$PORTAL_ACTION$`、
  `$PORTAL_MESSAGE$`、`$PORTAL_REDIRURL$`、`$PORTAL_ZONE$` 是 pfSense
  风格占位符，OPNsense 不会替换，浏览器会原样提交或显示这些字符串。
- 原表单字段是 `auth_user` / `auth_pass`，而 OPNsense 登录 API 只读取
  `user` / `password`。
- 原表单 action 是占位符，不是 OPNsense 的
  `POST /api/captiveportal/access/logon/`。
- 原成功页是独立 HTML，靠 URL 参数和 `setTimeout` 假跳转；OPNsense
  没有“登录成功后由服务端渲染成功页”的回调，成功视图必须在同一个
  `index.html` 里由 JavaScript 根据 API 返回的 `clientState` 切换。
- 原成功页把百度写成默认目标，自动跳转代码只是被注释掉；且没有对
  `redirurl` 做协议/回环/Portal 自身校验，不适合直接上线。

## 2. 交付文件

| 文件 | 用途 |
| --- | --- |
| `index.html` | 融合后的单文件模板，登录视图 + 成功视图，CSS/JS 全部内联 |
| `office-portal-v1.zip` | 可直接在 OPNsense 模板页上传的 ZIP，根目录只有 `index.html` |
| `README.md` | 本说明 |

`index.html` 不引用任何外部 CDN、字体、图片或 JS/CSS 文件；不覆盖
OPNsense 默认模板里的 Bootstrap/jQuery。上传 ZIP 时只会新增/覆盖
`index.html` 这一项。

## 3. 页面行为

### 登录

- 用户名输入框：`name="user"`，`autocomplete="username"`。
- 密码输入框：`name="password"`，`autocomplete="current-password"`。
- 表单仍保留 `method="post"` 和 `action="/api/captiveportal/access/logon/"`，
  JavaScript 用 `fetch` 调用同一相对路径，提交
  `application/x-www-form-urlencoded` 的 `user` / `password`。
- OPNsense 的 lighttpd 会为 `/api/captiveportal/access/...` 请求自动注入
  `zoneid` 头，因此页面不需要、也不应该写死 zone 0。
- 提交后按钮进入“验证中...”，进度条和扫光动画持续到请求结束；超时为
  20 秒。认证超时通常由 OPNsense/RADIUS 侧决定，页面只负责等待。
- 页面加载时会先调用 `POST /api/captiveportal/access/status/`。若客户端
  已经是 `AUTHORIZED`，直接进入成功视图，不要求重复登录。
- 登录失败只显示中文通用提示：
  - 用户名或密码错误：`认证失败，请检查用户名和密码后重试。`
  - 网络/API 异常：`无法连接认证服务，请稍后重试。`
  - HTTP 5xx：`认证服务暂时不可用，请稍后重试或联系网络管理员。`
  不显示 RADIUS 具体原因，也不区分“账号不存在”和“密码错误”。

### 成功

- 只有 API 返回 `clientState === "AUTHORIZED"` 才切换成功视图；页面不刷新，
  隐藏登录卡片，显示“身份验证已通过，网络已接入”。
- 如果 URL 带有通过安全校验的 `redirurl`，显示 5 秒倒计时、目标站点和进度条，
  倒计时结束后用 `location.replace()` 返回原地址；也提供“立即跳转”按钮。
- 如果没有安全目标，**不会默认跳百度**。成功页显示“认证成功，可关闭此页面或
  直接访问网络。”以及“完成”按钮；点击“完成”会尝试关闭标签页，若浏览器阻止，
  会提示手动关闭。
- `fallbackHomeUrl` 默认是空字符串。只有管理员显式填入安全地址后，才会在没有
  可用 `redirurl` 时作为自定义目标；这仍然不是第三方默认主页。
- 成功页不会显示密码；密码输入框在成功后清空。

### 兼容的 API

- 登录：`POST /api/captiveportal/access/logon/`，字段 `user`、`password`。
- 状态：`POST /api/captiveportal/access/status/`。
- 登出：本模板没有实现登出按钮。需要断开时使用 OPNsense 默认模板/管理界面，
  或后续在本文件里增加 `POST /api/captiveportal/access/logoff/`。
- 登录 API 返回空响应、非 JSON 或超时时，页面会再查一次 `status`。如果此时
  `clientState` 已是 `AUTHORIZED`，仍然进入成功视图；否则显示连接类错误。
  这样可覆盖 OPNsense/RADIUS 偶尔“认证已成功但登录响应为空”的情况。

### 与原始两个 HTML 的差异

| 原始文件 | 本模板 |
| --- | --- |
| 表单 action 是 `$PORTAL_ACTION$`，字段 `auth_user` / `auth_pass` | 表单 action 是 `/api/captiveportal/access/logon/`，字段 `user` / `password` |
| 隐藏字段 `redirurl` / `zone` 使用 `$PORTAL_*` 占位符 | 删除占位符；OPNsense 的 lighttpd 自动注入 `zoneid`，`redirurl` 由页面 JS 读取 |
| 登录提交只做 `e.preventDefault()` + 1.5 秒假 `setTimeout` | 保留 `e.preventDefault()` 但真实调用 OPNsense 登录 API；加载状态跟随真实请求 |
| 错误框依赖服务端替换 `$PORTAL_MESSAGE$` | 由 JS 根据 API 响应显示中文通用错误，不泄露账号是否存在 |
| 成功页是独立 `登陆跳转.html`，靠 URL 参数和 5 秒假倒计时 | 合并进同一个 `index.html`，登录成功后由 JS 切换视图，不刷新页面 |
| 成功页把百度写成默认目标（跳转语句被注释） | 只在 `redirurl` 通过安全校验时倒计时跳转；否则显示“完成”按钮，不跳百度 |
| 成功页有 `$PORTAL_REDIRURL$` 占位符和未启用的跳转注释 | 解析真实 `redirurl`，支持嵌套解包、回环/Portal 自身拒绝、可选白名单 |
| 两个页面各自复制粒子背景，未处理高 DPI/减弱动画 | 合并为一份粒子背景，限制 DPR、按屏幕面积降粒子数；`prefers-reduced-motion` 时降低 DPR/粒子数/速度，但粒子背景仍持续运动 |
| 无 CSP/referrer 策略 | 增加内联 CSP、`no-referrer`、`noindex`，无外部资源 |
| 默认模板成功跳转会在目标后追加 `?refresh` | 本模板跳转保持原地址不变；若客户端缓存旧页，手动刷新即可 |

注意：本模板没有追加 OPNsense 默认模板的 `?refresh` 参数，因为该参数会改变
原始 URL（带查询串时还可能拼坏）。如果实机发现原页面因缓存没有刷新，建议
在客户端刷新一次，或按组织策略在代码里加固定的 cache-busting 参数。

## 4. `redirurl` 安全策略

OPNsense 的 `redirurl` 来自 lighttpd 的 302，格式通常是 `主机/路径`，**不带
协议**；还可能因为访问 Portal 时 Host 不带端口而出现嵌套参数，例如
`/index.html?redirurl=10.44.77.254/index.html?redirurl=...`。本模板的策略：

1. 只允许 `http:` / `https:`。显式拒绝 `javascript:`、`data:`、`vbscript:`、
   `file:`、`blob:` 等协议。
2. 拒绝带用户名/密码的 URL、控制字符、反斜杠、相对路径（单斜杠开头）以及
   超长地址（超过 4096 字符）。
3. 拒绝回环/未指定目标：`localhost`、`*.localhost`（含结尾点）、
   `127.0.0.0/8`、`0.0.0.0`、`[::]`、`[::1]`，以及会映射到
   `127/8` 或 `0.0.0.0` 的 IPv4-mapped IPv6（如
   `[::ffff:127.0.0.1]`）。
4. 识别 Portal 自身地址：
   - 同主机同端口的 `/`、`/index.html`、`/api/...`；
   - 同主机 `9000+zoneid` 端口的任意路径（纯 HTTP 302 入口；zone 0 为
     9000，代码从当前页面端口推导，非 zone 0 时为 9001、9002……）；
   - 同主机 HTTP 默认端口的 `/`、`/index.html`；
   - 任意主机在 Portal 主端口（`8000+zoneid`）或 302 端口上的 `/`、
     `/index.html`，用于识别 IP/域名混用；
   - 仅当“同主机 / 同 zone 端口 / IP 字面量”时才解包
     `/index.html?redirurl=...`，避免误吃普通站点的 `redirurl` 查询。
   命中后递归解包嵌套 `redirurl`，最多 4 层；解包后仍指向 Portal 或没有内层
   目标时，不自动跳转，显示“完成”按钮。
5. 默认允许任意 `http`/`https` 主机，这与 OPNsense 原生模板的返回行为一致。
   如需更严格，把内网域名/IP 填入 `CONFIG.allowedRedirectHosts`；数组非空即
   启用白名单：
   - 普通项精确匹配，例如 `portal.corp.example`、`10.44.77.254`；
   - 以点开头的项匹配自身及子域，例如 `.corp.example`；
   - 只比较主机名，端口会被忽略；IPv6 可写带或不带方括号；IDN 会按浏览器
     规则转成 punycode 后比较；
   - IP 按字面匹配，不支持 CIDR；
   - 白名单项不要带协议或路径。
6. OPNsense 提供的 `redirurl` 通常没有协议，裸主机按 `http://` 处理。若原站点
   只支持 HTTPS，自动跳转会失败，用户仍可手动访问；这是 OPNsense 302 不带
   原始 scheme 带来的限制，不是本模板能可靠推断的。
7. OPNsense/lighttpd 的 `redirurl` 没有对原 URL 内部的 `&` 做二次编码。原地址
   带多个查询参数时，浏览器可能只解析到第一个 `&` 之前；这是上游 302 的行为，
   默认模板同样存在。页面不会因此跳转到错误协议，但原地址的后续参数可能丢失。
8. lighttpd 的 302 只用 Host（不含端口）生成 `redirurl`，原地址的 scheme 和
   端口会丢失。例如访问 `host:8443` 被拦截后，`redirurl` 只剩 `host`，成功页
   会按 HTTP 80 处理。代码在手工参数/其他入口确实带 `host:port` 时能正确解析，
   但无法恢复 OPNsense 302 已经丢掉的端口。

代码中的 `CONFIG.allowedRedirectHosts` 和 `CONFIG.fallbackHomeUrl` 上方有同样
策略的中文注释，改完后重新打包 ZIP 即可。

## 5. 导入 OPNsense

以下步骤对应 OPNsense 26.7 的 Captive Portal 页面；不同小版本按钮文字可能略有
差异。

1. **备份**
   - 在 `Services → Captive Portal → Administration → Templates` 下载当前默认
     模板，保存一份；如果 zone 已使用其他自定义模板，也下载该模板备份。
   - 记录 zone 0 当前使用的 `Custom template` 值；默认通常是空/默认模板。
2. **上传模板**
   - 仍在 `Templates` 页，添加上传模板，选择本目录的
     `office-portal-v1.zip`，名称填 `office-portal-v1`，保存。
   - ZIP 的根目录必须是 `index.html`（本仓库提供的 ZIP 已满足）。OPNsense
     会在 `strip_template` 阶段去掉默认模板中未改动的文件；我们的
     `index.html` 与默认模板不同，会被保存进 `config.xml`。
   - 不要上传整个目录、不要带 `__MACOSX` 或 `.DS_Store`；本仓库 ZIP 已用
     `zip -X` 生成，不包含这些文件。
3. **绑定到 zone**
   - 进入 `Services → Captive Portal → Administration` 的 zone 0 编辑页。
   - 将 `Custom template` 设为 `office-portal-v1`，保存并应用。
   - 如果还有其他 zone，需要逐 zone 选择该模板；模板本身是全局的，zone 通过
     lighttpd 注入 `zoneid`，页面里的 API 路径保持相对路径即可。本模板只适配
     **用户名/密码认证**（RADIUS/LDAP 等）的 zone；无认证的匿名 zone 和
     Voucher zone 需要额外的 UI/API 逻辑，见“已知限制”。
4. **访问**
   - 无证书的 zone 0：`http://<OPNsense地址>:8000/index.html`。
   - 配了证书的 zone：8000 是 TLS 主监听，访问
     `https://<OPNsense地址>:8000/index.html`；也可以访问
     `http://<OPNsense地址>:9000/`，由 302 入口跳到 8000。
   - 页面里的 API 路径是相对路径，HTTP 和 HTTPS 两种 Portal 都不需要改代码。
5. **更新页面后**
   - 重新上传 ZIP 或修改模板内容并保存，再回到 zone 保存/应用。
   - 如果浏览器仍显示旧页，用隐私窗口/硬刷新；OPNsense 同时发送
     `Cache-Control: no-store` 和 6 小时 `expire`，个别客户端可能仍缓存旧页。
     必要时在 UI 里重启 Captive Portal 服务后重试。

**不要直接修改** `/var/captiveportal/zone0/htdocs/`：服务重启/模板重建会覆盖
该目录，自定义模板应保存在 OPNsense 配置中。

## 6. 回滚

1. 先把 zone 0 的 `Custom template` 改回默认/空值，保存并应用。
2. 确认 Portal 恢复默认页后，再删除上传的 `office-portal-v1` 模板。
3. 如果模板导致 Portal 异常，Web GUI 仍可访问；从 Web GUI 修改 zone 模板即可，
   不需要手工改 `htdocs` 或重启整个防火墙。
4. 如果改过 `CONFIG.allowedRedirectHosts` / `fallbackHomeUrl`，回滚时一并恢复
   原值并重新打包。

## 7. 升级注意事项

- 自定义模板内容保存在 `config.xml`，OPNsense 升级通常会保留；但默认模板可能
  更新，建议升级后重新下载默认模板对比，并重新上传一次本模板。
- 升级后先验证 `/api/captiveportal/access/logon/` 和
  `/api/captiveportal/access/status/` 的返回仍包含 `clientState`；若 OPNsense
  大版本改变 API，需要同步调整 `LOGON_PATH` / `STATUS_PATH` / 状态判断。
- 本仓库的 R3 补丁
  `deploy/opnsense/patches/captiveportal-xff-last-hop.patch` 会随 `/usr/local`
  被升级替换。升级后需要重新执行 `apply-patches.sh`（apply 模式），再用
  `apply-patches.sh --status` 验证；`--status` 本身只报告状态，不会重新打补丁。
  这与本模板无关，但同样影响 Portal 的客户端 IP 可信性。
- 如果升级后出现 Portal 500，先检查 `/conf/config.xml` 属主是否为
  `wwwonly:wheel 0640`，参见 `deploy/opnsense/README.md` 的 Portal 500 清单。

## 8. 测试清单

### 本仓库静态与浏览器验证（已执行）

- [x] `index.html` 能被 HTML 解析器读取，标签闭合、20 个 ID 唯一。
- [x] 全文没有 `$PORTAL_` 占位符。
- [x] 没有外部 `http(s)` 资源引用、`@import`、`<script src>`、
      `<link href>`、`<img src>`、`target="_blank"`；没有字面量 `http(s)://`。
- [x] 包含 `access/logon`、`clientState`、`AUTHORIZED`。
- [x] ZIP 根目录包含 `index.html`，无 `__MACOSX`/`.DS_Store`。
- [x] 内联 JS 通过 `node --check`（无语法错误）。
- [x] 本机 `file://` 直接打开能看到登录页；提交时因没有 OPNsense API 显示
      “无法连接认证服务，请稍后重试。”，没有 JS 语法/控制台错误。
- [x] 本地 mock API + Orca 内置浏览器验证：错误密码显示通用提示并恢复按钮；
      正确密码切换到成功视图；无 `redirurl` 时显示“完成”按钮；安全
      `redirurl` 显示 5 秒倒计时并实际导航；`javascript:` 被拒绝；嵌套
      `redirurl` 被解包；状态 API 已 `AUTHORIZED` 时直接进入成功视图；
      HTTP 500 显示“认证服务暂时不可用”；390px 移动端无横向溢出，
      输入框字号为 16px。
- [x] 慢状态竞态：状态请求未返回时用 `requestSubmit()` 提交错误凭据，迟到的
      `AUTHORIZED` 状态被忽略，页面保持登录视图并显示认证失败。
- [x] 粒子背景：登录页、成功视图切换后、正常模式与模拟
      `prefers-reduced-motion: reduce` 模式下，Canvas 像素校验和均随时间变化；
      resize 后 Canvas 尺寸更新且动画继续。
- [x] Node 逻辑测试覆盖：裸主机带端口（`host:8443`）、`localhost.`、
      IPv4-mapped IPv6、`[::]`、`mailto:`/`tel:`/`intent:`/`view-source:`、
      zone 0 与 zone 1 的 8000/9000 端口推导、跨主机 Portal 根地址、嵌套
      Portal 解包、IPv6/IDN/带端口白名单项。

### OPNsense 实机验证（未执行，导入后验收）

以下项目未在真实 OPNsense 上执行（本次没有部署、没有修改防火墙配置）：

1. 打开无证书 zone 的 `http://<OPNsense>:8000/index.html`；若 zone 配了证书，
   改用 `https://<OPNsense>:8000/index.html`，或用
   `http://<OPNsense>:9000/` 验证 302 入口。确认登录卡片、合规提示条、粒子
   背景和移动端布局正常。
2. 输入错误密码：显示通用错误，按钮恢复“立即认证”，密码清空，用户名保留。
3. 输入正确账号：显示“验证中...”，随后不刷新页面切换到
   “身份验证已通过，网络已接入”。
4. 带 `redirurl` 访问：成功页显示 5 秒倒计时，倒计时后回到原地址；点击
   “立即跳转”可立即返回。
5. 不带 `redirurl` 访问：成功页不自动跳百度，显示“完成”按钮；点击后能关闭
   或提示手动关闭。
6. 构造 `?redirurl=javascript:alert(1)`、`?redirurl=data:text/html,...`：
   成功页不得跳转。
7. 构造嵌套 `?redirurl=<Portal>/index.html?redirurl=<目标>`：应解包到安全目标，
   或显示“完成”按钮，不能回到登录页形成循环。
8. 已有会话时刷新页面：状态 API 返回 `AUTHORIZED`，直接显示成功视图。
9. 断开/模拟 API 500：显示通用连接错误，不显示原始 `errorMessage`。
10. 移动端：iOS/Android 浏览器检查 16px 输入框、安全区、横屏和小高度布局；
    密码显示/隐藏按钮可点击。
11. 慢状态请求竞态：在页面刚加载、状态请求尚未返回时立即提交登录，确认
    本次登录结果不会被迟到的旧 `AUTHORIZED` 状态覆盖；错误凭据应显示失败，
    而不是直接跳到成功页。

## 9. 已知限制

- **没有服务端登录成功回调**：OPNsense 只返回 JSON，成功页和倒计时完全由
  本页 JavaScript 驱动；禁用 JavaScript 时无法显示成功视图。表单仍会原生
  POST 到 API，但浏览器会停留在 JSON 响应上。
- 失败原因不可区分：OPNsense 不把 RADIUS 具体拒绝原因交给浏览器，页面只能
  显示通用错误。
- `redirurl` 不带原始 scheme：裸主机按 HTTP 处理，HTTPS-only 目标可能需要
  用户手动打开。
- 默认允许任意 HTTP/HTTPS 目标（与 OPNsense 原生行为一致）；如安全要求更高，
  必须配置 `allowedRedirectHosts` 白名单。
- 本模板只支持用户名/密码认证的 zone。匿名 zone（`authType: none`）在默认
  模板中显示“一键接入”，Voucher 等特殊 zone 的登录流程也不同；本模板要求
  非空用户名/密码，未实现这些 zone 的 UI。若需要，应在这些 zone 使用默认
  模板或另外扩展。
- `redirurl` 的 scheme、端口和内部 `&` 可能已被 OPNsense/lighttpd 的 302 丢失，
  本模板无法恢复；详见第 4 节。
- Portal 自身识别依赖标准 OPNsense 端口（`8000+zoneid` / `9000+zoneid`）。
  如果 Portal 通过反向代理改到 80/443，且 `redirurl` 使用另一主机名，跨主机
  识别会减弱；此时建议配置 `allowedRedirectHosts`，或确保用户从同一 Portal
  主机名进入。
- 为防止跳回 Portal，主端口/302 端口上的 `/` 或 `/index.html` 会被视为
  Portal 自身。如果内网另有站点恰好监听 8000/9000 且根路径是 `index.html`，
  它的自动跳转会被抑制；成功页仍可直接手动打开。
- 本模板不提供登出按钮，也不改变 OPNsense 的会话超时/空闲超时策略。
- 登录通过 `fetch` 提交，页面不发生整页跳转；部分浏览器的密码管理器可能因此
  不弹出“保存密码”提示。`autocomplete` 属性仍会帮助自动填充，认证本身不受
  影响。
- 某些 Captive Portal 辅助浏览器（Apple CNA、部分 Android/物联网设备）可能
  不执行完整 JavaScript；这类客户端仍可能需要依赖 OPNsense 默认行为或系统
  弹窗。
- 粒子背景使用 Canvas，低端设备已按屏幕面积降粒子数；启用
  `prefers-reduced-motion` 时会降低 DPR、粒子数和运动速度，但**不会冻结**
  背景，粒子仍持续运动。登录/成功视图切换不影响动画循环，窗口 resize 后会
  重建粒子并继续动画。
- 模板没有使用 OPNsense 默认的 Bootstrap/jQuery/Logo；如果要加公司 Logo，
  建议内联为 data URI 或作为 ZIP 内的本地文件，并同步调整 CSP。

## 10. 备选：拆分 CSS/JS

当前单文件约 47 KiB（48,057 字节），ZIP 约 13.4 KiB（13,691 字节），远低于
50 MB/1000 文件限制，不需要拆分。若后续要拆成 `index.html` + `portal.css` +
`portal.js`：

- 三个文件都放在 ZIP 根目录，`index.html` 用相对路径引用；
- 不要覆盖 `exclude.list` 里的 Bootstrap/jQuery；
- 仍然不要引用外部 CDN；
- 修改后按同样流程重新上传 ZIP 并重新选择 zone 模板。

单文件仍是首选：上传/回滚更简单，不存在相对路径和缓存不一致问题。

## 11. 故障排查

| 现象 | 排查 |
| --- | --- |
| 还是默认 OPNsense 登录页 | zone 是否选中 `office-portal-v1`；是否保存/应用；是否访问了错误的 zone 端口；浏览器是否缓存旧页 |
| 上传后模板列表没有内容 | ZIP 根目录是否有 `index.html`；是否超过 50 MB/1000 文件；是否误传了目录层级 |
| 登录后一直“验证中...” | 看浏览器开发者工具的网络请求；确认 `/api/captiveportal/access/logon/` 是否 200 且返回 JSON；检查 RADIUS 认证超时是否过长 |
| 登录 API 500 | 检查 `/conf/config.xml` 属主是否 `wwwonly:wheel 0640`；查看 `/var/lib/php/tmp/PHP_errors.log` |
| 登录成功但页面不切换 | API 是否返回 `clientState: "AUTHORIZED"`；是否有代理/缓存改写了响应；用状态 API 复核 |
| 成功页不跳转 | `redirurl` 是否被安全策略拒绝；是否嵌套指向 Portal 自身；目标是否 HTTPS-only 而按 HTTP 处理 |
| 跳转后又回到登录页 | 通常是 `redirurl` 嵌套/指向 Portal；本模板会拒绝或解包，检查是否改坏了 `isPortalLike` |
| 页面样式缺失 | 是否只上传了 `index.html` 但误用了外部 CSS；检查 CSP 是否被额外安全设备改写 |

## 12. 生成与验证命令

```bash
cd deploy/opnsense/portal-template

# 抽取内联脚本并检查语法
python3 - <<'PY'
import pathlib, re
src = pathlib.Path("index.html").read_text(encoding="utf-8")
scripts = re.findall(r"<script[^>]*>(.*?)</script>", src, re.S | re.I)
assert len(scripts) == 1
pathlib.Path("/tmp/portal-script.js").write_text(scripts[0], encoding="utf-8")
print("script blocks:", len(scripts))
PY
node --check /tmp/portal-script.js

# 禁止占位符、外部资源、新窗口
if grep -nE '\$PORTAL_|<script[^>]+src=|<link[^>]+href=|@import|target="_blank"|https?://' index.html; then
  echo "unexpected pattern found" >&2
  exit 1
fi

# 打包并确认 index.html 在 ZIP 根目录
zip -X office-portal-v1.zip index.html
unzip -l office-portal-v1.zip
```

HTML 标签闭合和 ID 唯一性使用 Python `html.parser` 检查；页面交互使用 Orca
内置浏览器 + 本地 mock API 验证，不依赖真实 OPNsense。完整结果见最终交付
报告。

本目录不包含部署脚本；本模板没有部署到任何 OPNsense，也没有修改防火墙配置。
