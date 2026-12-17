import { request } from '@/utils/request.js';
import { getUserInfo, clearLoginStatus } from '@/utils/user.js';
import { getReadHistory, MAX_HISTORY_COUNT } from '@/utils/history.js';
// 近期文件（上传成功后按用户本地保存，逻辑与最近阅读一致）
import { getRecentFiles, addRecentFile, MAX_RECENT_FILES } from '@/utils/recent-files.js';

// 单次最多可挂在待发送列表里的附件数（与近期文件队列长度保持一致）
const MAX_ATTACHED_FILES = 6;
import { streamRequest } from '@/utils/stream-request.js';
import hljs from 'highlight.js';
import 'highlight.js/styles/atom-one-light.css';
import { onLoad } from 'uview-ui/libs/mixin/mixin';
import { uploadSingleSpeciallyFile } from "@/utils/uploadFile.js"
// 跨端文件选择：App 端要用原生 Intent 唤起系统文件管理器，uni.chooseFile 在 App 上不生效
import { chooseFileForUpload, isChooseCancel, cleanupChosenFile } from '@/utils/choose-file.js'
import { openChatStream } from '@/utils/chat-socket.js';
// 底部 tab 切换的进入动画：每次 onShow 重新算一次方向
import { resolveTabEnterClass } from '@/utils/tab-transition.js';
// 引用计数的 Loading：并发请求下 show/hide 才配得上对
import { showLoading, hideLoading, resetLoading } from '@/utils/loading.js';

export default {
  data() {
    return {
      userInfo: null,
      // 抽屉「新建」防连点
      creatingSession: false,
      // 聊天消息列表
      messageList: [],
      nikeName: '',
      avatar: '',
      // 常用查询标签
      quickTags: [],

      // 侧边栏
      showSidebar: false,
      sessionList: [],
      groupedSessions: [],

      // 会话「…」气泡菜单：贴着被点的三个点弹出
      sessionMenuVisible: false,
      sessionMenuSession: null,
      sessionMenuStyle: { left: '0px', top: '0px' },
      sessionMenuCaretLeft: '0px',
      // 气泡在按钮下方（down）还是上方（up）：底部空间不够时翻转
      sessionMenuPlacement: 'down',

      // 重命名会话弹窗
      renameVisible: false,
      renameSession: null,
      renameText: '',
      renameSubmitting: false,

      inputText: '',
      lastDeletedText: '',

      currentSessionId: null,
      isStreaming: false,
      statusText: '',
      // 当前聊天流句柄（utils/chat-socket.js 返回），非响应式数据，仅用于主动断开
      chatStream: null,

      mermaidDiagrams: {},

      // u-parse 的标签样式，用于在富文本里保持与气泡一致的字体/换行/列表展示
      bubbleTagStyle: {
        h1: 'margin:12rpx 0;padding:0;font-size:36rpx;font-weight:700;line-height:1.4;color:#16202E;',
        h2: 'margin:10rpx 0;padding:0;font-size:34rpx;font-weight:600;line-height:1.4;color:#16202E;',
        h3: 'margin:8rpx 0;padding:0;font-size:32rpx;font-weight:600;line-height:1.4;color:#16202E;',
        h4: 'margin:6rpx 0;padding:0;font-size:30rpx;font-weight:600;line-height:1.4;color:#16202E;',
        h5: 'margin:6rpx 0;padding:0;font-size:28rpx;font-weight:600;line-height:1.4;color:#16202E;',
        h6: 'margin:6rpx 0;padding:0;font-size:26rpx;font-weight:600;line-height:1.4;color:#5A6B82;',

        p: 'margin:0;padding:0;font-size:30rpx;line-height:1.65;color:#16202E;word-break:break-word;',
        br: 'display:block;',
        strong: 'font-weight:700;',
        em: 'font-style:italic;',
        ol: 'margin:0;padding-left:44rpx;',
        ul: 'margin:0;padding-left:44rpx;',
        li: 'margin:6rpx 0;font-size:30rpx;line-height:1.65;',

        pre: 'background:#F1F5FB;padding:16rpx;border-radius:12rpx;overflow-x:auto;margin:10rpx 0;',
        code: 'font-family:monospace;font-size:26rpx;background:#EAF2FE;color:#0146AD;padding:2rpx 6rpx;border-radius:4rpx;',

        // 表格 / 引用 / 分隔线 / 链接 / 删除线 / 图片
        table: 'border-collapse:collapse;width:100%;margin:12rpx 0;font-size:26rpx;',
        th: 'border:1rpx solid #E6ECF5;padding:10rpx 14rpx;background:#F1F5FB;font-weight:600;color:#16202E;',
        td: 'border:1rpx solid #E6ECF5;padding:10rpx 14rpx;color:#16202E;',
        blockquote: 'margin:12rpx 0;padding:10rpx 20rpx;border-left:6rpx solid #E6ECF5;background:#F1F5FB;color:#5A6B82;border-radius:8rpx;',
        hr: 'border:none;border-top:1rpx solid #E6ECF5;margin:20rpx 0;',
        a: 'color:#2981F0;word-break:break-all;',
        del: 'color:#9AA8BD;',
        img: 'max-width:100%;border-radius:12rpx;margin:8rpx 0;'
      },

      scrollTop: 0,
      recentHistory: [],
      // 最近阅读最多保留条数（与 utils/history.js 保持一致）
      maxHistoryCount: MAX_HISTORY_COUNT,
      isHistoryExpanded: false,

      selectedNewsIds: [],

      showPlusMenu: false,
      recentFiles: [],
      showRecentFilesList: false,
      attachedFiles: [],

      // tab 切换时的进入动画 class，由 onShow 里重新计算（见 utils/tab-transition.js）
      tabEnterClass: '',

    };
  },
  computed: {
    // 输入框有内容才能发送（PRD 4.3：为空时发送按钮置灰不可点）。
    // 流式回复期间也置灰：同一时刻只允许一轮问答
    canSend() {
      return !!(this.inputText && this.inputText.trim()) && !this.isStreaming;
    }
  },
  onShow() {
    // 先刷新用户信息再决定要不要拉会话：token 被清掉后（退出登录、401 统一处理）
    // userInfo 可能还残留，这里会一并判掉，避免带着空 token 去请求
    this.loadUserInfo();
    this.loadRecentHistory();
    this.loadRecentFiles();
    // tab 切换动画：原生 tabBar 没有转场，靠这里给消息区重新播一遍进入动画
    this.tabEnterClass = resolveTabEnterClass('/pages/ai-chat/ai-chat');
    this.$nextTick(() => {
      this.initDefaultSession();
    });
  },
  onHide() {
    // 切到其它 Tab / 页面时收起「+」菜单，避免回来时还挂在输入框上方
    this.closePlusMenu();
  },
  onUnload() {
    // 离开页面时断开聊天流，避免后台空跑连接
    this.closeChatStream();
    // Loading 计数兜底清零：页面都走了还挂着 Loading 会把全局 Loading 卡死
    resetLoading();
  },

  methods: {
    // 遮罩上的 touchmove.stop.prevent 需要一个空处理器
    noop() {},

    // 「+」菜单：点 + 切换开关；点页面其他任意位置（消息区、输入框、会话等）也收起
    togglePlusMenu() {
      this.showPlusMenu = !this.showPlusMenu;
      // 收起整个「+」菜单时，右侧近期文件面板也一并复位
      if (!this.showPlusMenu) {
        this.showRecentFilesList = false;
      }
    },
    closePlusMenu() {
      this.showPlusMenu = false;
      this.showRecentFilesList = false;
    },
    // 页面根节点收到冒泡点击 = 点了菜单和 + 号之外的区域 -> 收起菜单
    onPageClick() {
      if (this.showPlusMenu) {
        this.closePlusMenu();
      }
    },
    toggleRecentFiles() {
      this.showRecentFilesList = !this.showRecentFilesList;
    },
    async handleUploadAttachment() {
      // 上传接口是 Bearer 鉴权的，本地没 token 时这一趟注定 401，
      // 而 401 会把用户踢回登录页，先拦下来别白跑
      if (!uni.getStorageSync('token')) {
        uni.showToast({ title: '请先登录后再上传附件', icon: 'none' });
        setTimeout(() => uni.reLaunch({ url: '/pages/login/login' }), 800);
        return;
      }
      // 最大上传10MB的文件
      const MAX_FILE_SIZE = 10 * 1024 * 1024;
      // 待发送附件数量上限：超过 6 个直接提示，不再唤起文件选择器
      if ((this.attachedFiles || []).length >= MAX_ATTACHED_FILES) {
        uni.showToast({ title: `最多上传${MAX_ATTACHED_FILES}个附件`, icon: 'none' });
        return;
      }
      try {
        // 选择文件：各端差异（H5 / 微信 / App 原生选择器）全部收在 utils/choose-file.js 里。
        // 以前这里是三段 #ifdef，App 分支被注释掉且没有任何提示，真机上点「上传附件」
        // 就是静默 return —— 看起来像「唤不起文件系统」，其实是压根没调选择器。
        const picked = await chooseFileForUpload({
          count: 1,
          extensions: ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pdf', '.txt', '.jpg', '.png']
        });

        if (!picked || !picked.path) {
          return;
        }

        const filePath = picked.path;
        const fileName = picked.name;
        const fileSize = picked.size;

        // 检查文件大小
        if (fileSize > MAX_FILE_SIZE) {
          uni.showToast({
            title: `文件大小超过限制(10MB)，当前: ${(fileSize / 1024 / 1024).toFixed(2)}MB`,
            icon: 'none',
            duration: 3000
          });
          return;
        }

        // 调用单文件上传工具。
        // 注意：第二个参数是 { token } 对象，不是文件名！
        // 这里曾经写成 uploadSingleSpeciallyFile(filePath, fileName)，
        // 于是请求头变成 Authorization: Bearer 报告.pdf，后端 HTTPBearer 一律 401，
        // 401 又触发清登录态回登录页 —— 重新登录后再上传依旧 401，就是这个死循环。
        // 不传第二个参数即可，工具内部会读本地缓存的 token。
        // Loading 由 uploadSingleSpeciallyFile 内部统一开关，这里不再重复 show/hide，
        // 否则引用计数会多算一次。
        const uploadResult = await uploadSingleSpeciallyFile(filePath);

        // App 端为了让 uni.uploadFile 能上传，先把 SAF 的 content:// 拷了一份到 _doc/upload/，
        // 传完就删掉，避免反复测试把手机空间占满（H5 / 小程序此调用为空操作）
        cleanupChosenFile(filePath);

        console.log('上传成功:', uploadResult);

        uni.showToast({
          title: '上传成功',
          icon: 'success'
        });

        // 上传成功：同时加入「待发送附件」和「近期文件」
        // 后端没回 filename 时用本地选中的文件名兜底，避免列表 / 气泡上显示 undefined
        const file = Object.assign({}, uploadResult || {});
        if (!file.filename) file.filename = fileName;
        this.attachedFiles.push(file);
        this.rememberRecentFile(file);
        // 上传成功即收起「+」菜单，避免文件选完后弹窗还挂在输入框上方
        this.closePlusMenu();

      } catch (err) {
        console.error('上传过程异常:', err);

        // 1. 用户取消选择：静默返回
        if (isChooseCancel(err)) {
          console.log('用户取消了文件选择');
          return;
        }

        // 2. 鉴权失败（401 / 本地无 token）已经由 auth.js 统一提示并跳登录页，
        //    这里再弹一句「上传失败」只会和它叠在一起，反而看不清真正原因
        if (err.isAuthError) {
          return;
        }

        // 3. 其他真实错误：把原因带出来（比如 App 端读文件失败），不要只丢一句「上传失败」
        uni.showToast({
          title: (err && (err.message || err.errMsg)) || '上传失败',
          icon: 'none',
          duration: 3000
        });
      }
    },
    // 读取当前用户的近期文件（按用户隔离，页面刷新 / 重启后仍在）
    loadRecentFiles() {
      if (this.userInfo && this.userInfo.id) {
        this.recentFiles = getRecentFiles(this.userInfo.id);
      } else {
        this.recentFiles = [];
      }
    },
    // 把上传成功（或选中的）文件记入近期文件：
    // 有 userId 走本地缓存（与最近阅读一致，最多 5 条、按 url 去重）；
    // 极端情况下拿不到 userId 时至少保留在当前页面内存里
    rememberRecentFile(file) {
      if (!file || !file.url) return;
      if (this.userInfo && this.userInfo.id) {
        this.recentFiles = addRecentFile(file, this.userInfo.id);
      } else {
        const rest = (this.recentFiles || []).filter(item => item && String(item.url) !== String(file.url));
        this.recentFiles = [file, ...rest].slice(0, MAX_RECENT_FILES);
      }
    },
    // 判断某个文件（通常来自近期文件列表）是否已经选中、会随下一条消息发送
    isFileAttached(file) {
      if (!file || !file.url) return false;
      return (this.attachedFiles || []).some(
        item => item && String(item.url) === String(file.url)
      );
    },
    selectRecentFile(file) {
      if (!file || !file.url) {
        uni.showToast({ title: '文件信息异常，请重新上传', icon: 'none' });
        return;
      }
      // 直接复用已上传的 url，不再重复上传一次
      if (this.isFileAttached(file)) {
        uni.showToast({ title: '该文件已在附件中', icon: 'none' });
        return;
      }
      if ((this.attachedFiles || []).length >= MAX_ATTACHED_FILES) {
        uni.showToast({ title: `最多添加${MAX_ATTACHED_FILES}个附件`, icon: 'none' });
        return;
      }
      this.attachedFiles = [
        ...(this.attachedFiles || []),
        { filename: file.filename || '', url: file.url }
      ];
      uni.showToast({ title: '已添加到附件', icon: 'none' });
    },
    // 点附件标签上的 ×：只从「即将发送的附件」中移除；
    // 近期文件的历史记录仍然保留，列表里的选中高亮会随之取消
    removeAttachedFile(file) {
      if (!file || !file.url) return;
      this.attachedFiles = (this.attachedFiles || []).filter(
        item => item && String(item.url) !== String(file.url)
      );
    },

    // 是否是图片附件：按文件名 / URL 后缀判断（先去掉 ?query / #hash）
    isImageFile(file) {
      if (!file) return false;
      const name = file.filename || file.url || '';
      const clean = String(name).split('?')[0].split('#')[0].toLowerCase();
      return /\.(png|jpe?g|gif|webp|bmp)$/.test(clean);
    },

    // 用户消息里带的图片附件（发送后显示在消息气泡上方）
    getMessageImages(msg) {
      if (!msg || msg.role !== 'user') return [];
      const source = Array.isArray(msg._fileItems)
        ? msg._fileItems
        : (Array.isArray(msg.files) ? msg.files : (Array.isArray(msg._files) ? msg._files : []));

      return source
        .map(item => {
          if (!item) return null;
          if (typeof item === 'string') return { filename: '', url: item };
          return { filename: item.filename || '', url: item.url || item.filename || '' };
        })
        .filter(item => item && item.url && this.isImageFile(item));
    },

    // 点击气泡上方的图片预览：全屏查看，支持左右切换多张
    previewMessageImage(msg, index) {
      const images = this.getMessageImages(msg);
      if (!images.length) return;
      const urls = images.map(item => item.url);
      const current = urls[index] || urls[0];
      uni.previewImage({ urls, current });
    },

    toggleNewsSelection(item) {
      const id = item.id;
      const index = this.selectedNewsIds.indexOf(id);

      if (index > -1) {
        // 已选中，则取消选中
        this.selectedNewsIds.splice(index, 1);
      } else {
        // 未选中，则加入
        // 可选：限制最大选中数量，例如最多5篇
        if (this.selectedNewsIds.length >= 5) {
          uni.showToast({ title: '最多同时参考5篇文章', icon: 'none' });
          return;
        }
        this.selectedNewsIds.push(id);
      }
    },
    clearSelectedNews() {
      this.selectedNewsIds = [];
    },
    clearInputWithBackup() {
      this.closePlusMenu();
      if (!this.inputText) return;

      // 1. 备份当前内容
      this.lastDeletedText = this.inputText;

      // 2. 清空输入框
      this.inputText = '';

      // 3. 可选：给个轻微提示
      uni.showToast({
        title: '已暂存，可点击恢复',
        icon: 'none',
        duration: 500
      });
    },
    clearInputWithbackUpBar() {
      this.closePlusMenu();
      if (!this.lastDeletedText) return;
      this.lastDeletedText = "";

    },
    restoreDeletedText() {
      if (this.lastDeletedText) {
        this.inputText = this.lastDeletedText;
      }
    },
    onInput(e) {
      // 输入框高度交给 textarea 的 auto-height 自己算，这里只同步值，
      // 保证「有内容才能发送」的按钮态和清空按钮及时更新
      this.inputText = e.detail.value;
    },
    toggleHistory() {
      this.isHistoryExpanded = !this.isHistoryExpanded;
    },
    loadRecentHistory() {
      if (this.userInfo && this.userInfo.id) {
        this.recentHistory = getReadHistory(this.userInfo.id);
      } else {
        this.recentHistory = [];
      }
    },

    // Markdown -> HTML（手写轻量实现，产物交给 u-parse 渲染）
    // 支持：标题 / 有序&无序列表（含续行）/ 表格 / 引用 / 分隔线 /
    //       加粗 / 斜体 / 粗斜体 / 删除线 / 行内代码 / 链接 / 图片 / 代码块(hljs) / mermaid 占位
    renderMarkdownToHtml(md) {
      if (!md) return '';

      const src = String(md)
        .replace(/\[\[END\]\]/g, '')
        .replace(/\[\[ERROR\]\]/g, '')
        .replace(/\r\n/g, '\n');

      const codeBlocks = [];
      const mermaidBlocks = [];
      let processed = src;

      // 1. 提取 Mermaid 代码块（小程序端渲染不了图表，先展示源码占位）
      processed = processed.replace(/```mermaid[ \t]*\n([\s\S]*?)```/g, (match, code) => {
        const id = `MERMAID_${mermaidBlocks.length}`;
        const cleanCode = code.replace(/\n+$/, '').trimEnd();
        mermaidBlocks.push({ id, code: cleanCode });
        return `\n<!--MERMAID_START--><div class="mermaid-placeholder" data-mermaid-id="${id}">${this.escapeHtml(cleanCode)}</div><!--MERMAID_END-->\n`;
      });

      // 2. 提取普通代码块；语言名允许 + # - .（c++ / objective-c / c# 等）
      processed = processed.replace(/```([\w+#.-]*)[ \t]*\n([\s\S]*?)```/g, (match, lang, code) => {
        if (lang.toLowerCase() === 'mermaid') return match;

        const id = `CODE_${codeBlocks.length}`;
        const cleanCode = code.replace(/\n+$/, '').trimEnd();

        let highlightedCode = '';
        if (lang && hljs.getLanguage(lang)) {
          try {
            highlightedCode = hljs.highlight(cleanCode, { language: lang }).value;
          } catch (e) {
            highlightedCode = this.escapeHtml(cleanCode);
          }
        } else {
          highlightedCode = this.escapeHtml(cleanCode);
        }

        codeBlocks.push({ id, lang: lang || 'text', code: cleanCode, highlighted: highlightedCode });

        return `\n<!--CODEBLOCK_START--><div class="code-block-wrapper" data-code-id="${id}">
          <div class="code-block-header">
            <span class="code-lang">${lang || 'text'}</span>
            <span class="code-copy-btn" data-code="${this.escapeHtml(cleanCode)}">复制</span>
          </div>
          <pre><code class="hljs ${lang ? 'language-' + lang : ''}">${highlightedCode}</code></pre>
        </div><!--CODEBLOCK_END-->\n`;
      });

      // 注意：行内代码放在 renderInline 里处理（先转义、后插标签）。
      // 不在这里全局替换——否则会污染代码块内容，且插入的标签会被二次转义。

      // 3. 逐行解析
      const lines = processed.split('\n');
      const out = [];
      let listType = null;   // 'ol' | 'ul'
      let liOpen = false;
      let inBlock = false;   // 是否处于代码块 / mermaid 占位 HTML 内部
      let inQuote = false;
      let tableRows = null;

      const closeLi = () => {
        if (liOpen) { out.push('</li>'); liOpen = false; }
      };
      const closeList = () => {
        if (listType) {
          closeLi();
          out.push(listType === 'ol' ? '</ol>' : '</ul>');
          listType = null;
        }
      };
      const closeQuote = () => {
        if (inQuote) { out.push('</blockquote>'); inQuote = false; }
      };
      const splitRow = (line) => {
        let s = line.trim();
        if (s.startsWith('|')) s = s.slice(1);
        if (s.endsWith('|')) s = s.slice(0, -1);
        return s.split('|').map(c => c.trim());
      };
      const isSepRow = (line) => {
        if (!line.includes('-') || !line.includes('|')) return false;
        const cells = splitRow(line);
        return cells.length > 0 && cells.every(c => /^:?-+:?$/.test(c));
      };
      const flushTable = () => {
        if (!tableRows) return;
        const rows = tableRows;
        tableRows = null;
        // 必须有「表头 + 分隔行」才算表格，否则按普通段落兜底
        if (rows.length < 2 || !isSepRow(rows[1])) {
          rows.forEach(r => out.push('<p>' + this.renderInline(r) + '</p>'));
          return;
        }
        const aligns = splitRow(rows[1]).map(c => {
          const left = c.startsWith(':');
          const right = c.endsWith(':');
          if (left && right) return 'center';
          if (right) return 'right';
          return 'left';
        });
        const cellStyle = i => `text-align:${aligns[i] || 'left'}`;
        const header = splitRow(rows[0]);
        let html = '<table><thead><tr>';
        header.forEach((c, i) => { html += `<th style="${cellStyle(i)}">${this.renderInline(c)}</th>`; });
        html += '</tr></thead><tbody>';
        rows.slice(2).forEach(r => {
          const cells = splitRow(r);
          html += '<tr>';
          header.forEach((_, i) => { html += `<td style="${cellStyle(i)}">${this.renderInline(cells[i] || '')}</td>`; });
          html += '</tr>';
        });
        html += '</tbody></table>';
        out.push(html);
      };
      const closeAll = () => { flushTable(); closeList(); closeQuote(); };

      const isOrderedItem = l => /^\s*\d+[.)]\s+/.test(l);
      const isUnorderedItem = l => /^\s*[-*+]\s+/.test(l);
      const isHr = l => /^\s{0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(l);

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];

        // 代码块 / mermaid 占位 HTML：原样透传
        if (rawLine.includes('<!--MERMAID_START-->') || rawLine.includes('<!--CODEBLOCK_START-->')) {
          closeAll();
          inBlock = true;
          out.push(rawLine.replace(/<!--(?:MERMAID|CODEBLOCK)_START-->/g, ''));
          continue;
        }
        if (rawLine.includes('<!--MERMAID_END-->') || rawLine.includes('<!--CODEBLOCK_END-->')) {
          out.push(rawLine.replace(/<!--(?:MERMAID|CODEBLOCK)_END-->/g, ''));
          inBlock = false;
          continue;
        }
        if (inBlock) { out.push(rawLine); continue; }

        const line = rawLine || '';

        // 表格：当前行含 | 且下一行是分隔行 → 开始收集；收集期间持续吃含 | 的行
        if (tableRows) {
          if (line.trim() && line.includes('|')) { tableRows.push(line); continue; }
          flushTable();
        } else if (line.includes('|') && i + 1 < lines.length && isSepRow(lines[i + 1])) {
          closeList(); closeQuote();
          tableRows = [line];
          continue;
        }

        // 分隔线（先于列表判断，避免 '- - -' 被当成列表项）
        if (isHr(line)) {
          closeList(); closeQuote();
          out.push('<hr/>');
          continue;
        }

        // 标题
        const headerMatch = line.match(/^(\#{1,6})\s+(.*)$/);
        if (headerMatch) {
          closeList(); closeQuote();
          const level = headerMatch[1].length;
          out.push(`<h${level}>${this.renderInline(headerMatch[2])}</h${level}>`);
          continue;
        }

        // 引用块
        const quoteMatch = line.match(/^\s{0,3}>\s?(.*)$/);
        if (quoteMatch) {
          closeList();
          if (!inQuote) { out.push('<blockquote>'); inQuote = true; }
          out.push('<p>' + this.renderInline(quoteMatch[1]) + '</p>');
          continue;
        }
        closeQuote();

        // 有序列表：用源序号作为 start，续行/空行不再把编号打断重启
        const om = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
        if (om) {
          if (listType !== 'ol') {
            closeList();
            out.push(`<ol start="${parseInt(om[1], 10)}">`);
            listType = 'ol';
          }
          closeLi();
          out.push('<li>' + this.renderInline(om[2] ?? ''));
          liOpen = true;
          continue;
        }

        // 无序列表
        const um = line.match(/^\s*[-*+]\s+(.*)$/);
        if (um) {
          if (listType !== 'ul') {
            closeList();
            out.push('<ul>');
            listType = 'ul';
          }
          closeLi();
          out.push('<li>' + this.renderInline(um[1] ?? ''));
          liOpen = true;
          continue;
        }

        // 列表项的缩进续行：并入上一个 li，不打断列表
        if (listType && liOpen && /^\s{2,}\S/.test(line)) {
          out[out.length - 1] += '<br/>' + this.renderInline(line.trim());
          continue;
        }

        // 空行
        if (!line.trim()) {
          if (listType) {
            // 下一个非空行仍是列表项 / 续行时保持列表打开，避免编号重启
            let j = i + 1;
            while (j < lines.length && !lines[j].trim()) j++;
            const next = lines[j] || '';
            if (!(isOrderedItem(next) || isUnorderedItem(next) || /^\s{2,}\S/.test(next))) {
              closeList();
            }
          } else if (out.length && out[out.length - 1] !== '<br/>') {
            out.push('<br/>');
          }
          continue;
        }

        // 普通段落
        closeList();
        out.push('<p>' + this.renderInline(line) + '</p>');
      }

      flushTable();
      closeList();
      closeQuote();
      return out.join('');
    },

    /**
     * 行内元素渲染：先转义、后插标签，避免插入的标签被二次转义
     */
    renderInline(text) {
      if (!text) return '';
      let t = this.escapeHtml(text);

      // 行内代码：先抽取保护，避免代码内容被加粗/斜体/链接规则改动
      const codes = [];
      t = t.replace(/`([^`]+)`/g, (m, code) => {
        codes.push(code);
        return `\uE000${codes.length - 1}\uE001`;
      });

      // 图片 ![alt](url)（放在链接前，否则 ! 会被留在外面）
      t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" />');
      // 链接 [text](url)：u-parse 处理点击（H5 打开 / 小程序复制链接）
      t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');

      // 粗斜体 → 加粗 → 斜体 → 删除线
      t = t.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
      t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      t = t.replace(/\*(.+?)\*/g, '<em>$1</em>');
      t = t.replace(/~~(.+?)~~/g, '<del>$1</del>');

      // 还原行内代码
      t = t.replace(/\uE000(\d+)\uE001/g, (m, i) => `<code inline>${codes[Number(i)]}</code>`);
      return t;
    },

    /**
     * HTML转义
     */
    escapeHtml(text) {
      return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    /**
     * 渲染Mermaid图表（如果平台支持）
     * 注意：小程序环境可能不支持动态渲染Mermaid
     */
    renderMermaid(id, code) {
      // 在小程序/H5环境中，Mermaid需要特殊处理
      // 这里返回一个包含原始代码的pre标签，或者使用图片替代
      return `<pre class="mermaid-code">${this.escapeHtml(code)}</pre>`;
    },

    // 后端 ws_chat_with_ai 目前会把同一条用户消息写两次（路由里写一次、ai_service 里又写一次），
    // 渲染历史时去掉相邻的重复用户消息；后端修好后这段逻辑不会有副作用。
    dedupeAdjacentUserMessages(list) {
      const result = [];
      (list || []).forEach(item => {
        const prev = result[result.length - 1];
        if (
          item && item.role === 'user' && prev && prev.role === 'user' &&
          (item.content || '') === (prev.content || '')
        ) {
          return;
        }
        result.push(item);
      });
      return result;
    },

    // 主动断开当前聊天流（新建会话 / 切换会话 / 页面卸载时调用）
    closeChatStream() {
      if (this.chatStream) {
        this.chatStream.close();
        this.chatStream = null;
      }
      // 让上一轮遗留的批量刷新定时器失效
      this._chatStreamSeq = (this._chatStreamSeq || 0) + 1;
      this.isStreaming = false;
      this.statusText = '';
    },

    // 与后端建立聊天流：/chatMessage/ws/chat_with_ai
    // 连接建立后先发一条首帧（业务字段 + token，token 由 openChatStream 统一注入），
    // 随后逐帧接收 JSON：
    //   analyzing / retrieving / reading -> 只更新状态文案
    //   generating                       -> 追加回答正文
    //   连接关闭                          -> 本轮结束（服务端不再补发 done 帧）
    startChatStream(payload, aiIndex) {
      const that = this;

      // 每次开流自增，用于丢弃上一轮遗留的批量刷新定时器
      const streamSeq = (this._chatStreamSeq || 0) + 1;
      this._chatStreamSeq = streamSeq;
      const isCurrentStream = () => that._chatStreamSeq === streamSeq;

      // 流式分片先攒起来，定时批量刷新，避免每个 token 都整篇重渲染
      // 注意：流式期间只更新纯文本 content，不做 markdown 解析。
      // u-parse 每次 content 变化都会整篇解析并起一个 350ms 的量测定时器
      // （内部用 uni.createSelectorQuery 量高），逐帧喂给它既卡又会刷出 createSelectorQuery 报错，
      // 所以等流结束（onDone）时再一次性解析成 renderedHtml。
      let pending = '';
      let pendingReasoning = '';
      let flushTimer = null;
      let reasoningStartAt = 0;
      let reasoningEnded = false;

      const flush = () => {
        flushTimer = null;
        if (!isCurrentStream()) {
          pending = '';
          pendingReasoning = '';
          return;
        }
        const msg = that.messageList[aiIndex];
        if (!msg) return;

        if (pendingReasoning) {
          const nextReasoning = (msg.reasoning || '') + pendingReasoning;
          pendingReasoning = '';
          that.$set(msg, 'reasoning', nextReasoning);
          if (msg.isReasoningExpanded) that.scrollToBottom();
        }
        if (pending) {
          const next = (msg.content || '') + pending;
          pending = '';
          that.$set(msg, 'content', next);
          that.scrollToBottom();
        }
      };

      const scheduleFlush = () => {
        if (flushTimer) return;
        flushTimer = setTimeout(flush, 80);
      };

      // 收尾前把剩下的分片刷进气泡
      const flushNow = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        flush();
      };

      // 思考过程结束（开始输出正文或整轮结束）时结算耗时
      const endReasoning = () => {
        if (reasoningEnded) return;
        reasoningEnded = true;
        if (!reasoningStartAt) return;
        const msg = that.messageList[aiIndex];
        if (msg) that.$set(msg, 'reasoningMs', Date.now() - reasoningStartAt);
      };

      this.chatStream = openChatStream({
        payload,
        onStatus(text) {
          if (text) that.statusText = text;
        },
        onReasoning(text) {
          if (!text) return;
          const msg = that.messageList[aiIndex];
          if (msg && !reasoningStartAt) {
            reasoningStartAt = Date.now();
            // 第一次拿到思考内容时自动展开，让用户看到进度（用户手动收起的除外）
            if (!msg.reasoningTouched) that.$set(msg, 'isReasoningExpanded', true);
          }
          pendingReasoning += text;
          scheduleFlush();
        },
        onChunk(text) {
          if (!text) return;
          // 正文开始了，思考阶段结束：用户没手动操作过就自动收起
          endReasoning();
          const msg = that.messageList[aiIndex];
          if (msg && msg.isReasoningExpanded && !msg.reasoningTouched) {
            that.$set(msg, 'isReasoningExpanded', false);
          }
          pending += text;
          scheduleFlush();
        },
        onDone(info) {
          that.chatStream = null;
          endReasoning();
          flushNow();
          that.isStreaming = false;
          that.statusText = '';

          const msg = that.messageList[aiIndex];
          if (!msg) return;
          if (!msg.content) {
            // 连接结束了却一个字都没收到：服务端异常 / 服务端没部署该接口 / 断流
            console.warn('[chat] 连接已关闭但未收到任何内容', info);
            // 不用假文案糊住，标成失败，让用户在消息旁点重试
            that.$set(msg, '_failed', true);
          }
          // 流结束后一次性解析成 markdown 再渲染
          that.$set(msg, 'renderedHtml', that.renderMarkdownToHtml(msg.content || ''));
          that.scrollToBottom();
        },
        onError(err) {
          that.chatStream = null;
          endReasoning();
          flushNow();
          that.isStreaming = false;
          that.statusText = '';

          console.error('[chat] 聊天连接异常', err);
          const msg = that.messageList[aiIndex];
          if (msg) {
            // 已收到的部分保留，整体标为失败并提供重试入口
            that.$set(msg, '_failed', true);
            if (!msg.renderedHtml) {
              that.$set(msg, 'renderedHtml', that.renderMarkdownToHtml(msg.content || ''));
            }
          }
          // WS 1008 session forbidden：会话不存在或不属于当前用户，
          // 丢弃失效的本地会话 id，重新拉会话列表（initDefaultSession 会选最新会话或新建）
          if (err && err.isSessionForbidden) {
            that.currentSessionId = null;
            that.messageList = [];
            that.initDefaultSession();
          }
          // unauthorized 已由 handleAuthExpired 统一提示并跳登录页，不要再叠一条 toast
          if (!(err && err.isAuthError)) {
            uni.showToast({ title: (err && err.message) || '发送失败', icon: 'none' });
          }
          that.scrollToBottom();
        }
      });
    },

    // 失败重试：把这条失败的回复清空，用同一个提问重新开流（不新增气泡）
    retryMessage(index) {
      if (this.isStreaming) {
        uni.showToast({ title: 'AI 正在回复，请稍候', icon: 'none' });
        return;
      }

      const msg = this.messageList[index];
      if (!msg || msg.role !== 'assistant') return;

      let userIndex = -1;
      for (let i = index - 1; i >= 0; i--) {
        if (this.messageList[i].role === 'user') {
          userIndex = i;
          break;
        }
      }
      if (userIndex < 0) return;

      if (!this.ensureLogin({ redirect: true })) return;

      const userMsg = this.messageList[userIndex];
      this.$set(msg, '_failed', false);
      this.$set(msg, 'content', '');
      this.$set(msg, 'renderedHtml', '');
      this.$set(msg, 'reasoning', '');
      this.$set(msg, 'reasoningMs', 0);
      this.$set(msg, 'isReasoningExpanded', false);

      this.isStreaming = true;
      this.statusText = '正在连接...';
      this.scrollToBottom();

      this.startChatStream({
        query: userMsg.content,
        user_id: parseInt(this.userInfo.id),
        session_id: this.currentSessionId || 0,
        news_ids: userMsg._newsIds || [],
        news_titles: userMsg._newsTitles || userMsg.llm_refer_data || [],
        files: userMsg._files || []
      }, index);
    },

    // 展开/折叠某条 AI 消息的思考过程
    toggleReasoning(index) {
      const msg = this.messageList[index];
      if (!msg || !msg.reasoning) return;
      // 标记用户手动操作过，后续不再自动展开/收起
      this.$set(msg, 'reasoningTouched', true);
      this.$set(msg, 'isReasoningExpanded', !msg.isReasoningExpanded);
    },

    // 思考区标题：思考中显示进度，结束后显示耗时
    reasoningHeaderText(msg, index) {
      const streaming = this.isStreaming && index === this.messageList.length - 1;
      if (streaming && !msg.content) return '正在深度思考…';
      const seconds = msg.reasoningMs ? Math.max(1, Math.round(msg.reasoningMs / 1000)) : 0;
      return seconds ? `已深度思考（用时 ${seconds} 秒）` : '已深度思考';
    },
    // 发送消息：直接走 WebSocket（/chatMessage/ws/chat_with_ai）
    // 不再先调 insert_message 换 task_id，用户消息由后端在收到 ChatMsg 后落库
    async sendMessage() {
      const content = this.inputText?.trim();
      if (!content) return;

      if (this.isStreaming) {
        uni.showToast({ title: 'AI 正在回复，请稍候', icon: 'none' });
        return;
      }

      if (!this.ensureLogin({ redirect: true })) return;

      // 检查会话ID (如果没有，先创建新会话)
      if (!this.currentSessionId) {
        await this.createAndInitNewSession();
        if (!this.currentSessionId) return; // 创建失败则中止
      }

      const llm_refer_data = this.getReferencedTitles();
      const newsIds = [...this.selectedNewsIds]; // 拷贝一份用于发送
      // 附件上传结果形如 { filename, url }，后端 files 字段只收地址列表
      const attached = this.attachedFiles || [];
      const files = attached
        .map(item => (item && (item.url || item.filename)) || '')
        .filter(Boolean);
      // 保留文件名 + 地址，供消息气泡上方的图片预览使用（files 里只有地址）
      const fileItems = attached
        .map(item => ({
          filename: (item && item.filename) || '',
          url: (item && (item.url || item.filename)) || ''
        }))
        .filter(item => !!item.url);

      const now = new Date();
      const dateLabel = this.dateLabelOf(now);

      // 1. 先加用户消息到列表
      const userMsg = {
        role: "user",
        content: content,
        created_time: this.formatMessageTime(now),
        _dateLabel: dateLabel,
        // 供「重新生成」「重试」复用上一轮的引用参数
        _newsIds: newsIds,
        _newsTitles: llm_refer_data,
        _files: files,
        _fileItems: fileItems,
        llm_refer_data: llm_refer_data,
        llm_refer_data_id: newsIds,
        isReferencesExpanded: false
      };
      this.messageList.push(userMsg);

      // 2. 加一个空的AI消息（用来流式打字）- 使用 $set 确保响应式
      const aiMsgIndex = this.messageList.length;
      const aiMsg = {
        role: "assistant",
        content: "",
        renderedHtml: "",
        // 思考过程（analyzing 帧），在气泡里可折叠展示
        reasoning: "",
        isReasoningExpanded: false,
        reasoningMs: 0,
        // 点赞 / 点踩：'' | 'like' | 'dislike'，互斥单选
        feedback: '',
        _dateLabel: dateLabel,
        llm_refer_data: [],
        created_time: this.formatMessageTime(now),
        suggestions: [],
        sources: []
      };
      this.messageList.push(aiMsg);

      // 确保 AI 消息是响应式的
      this.$set(this.messageList, aiMsgIndex, aiMsg);

      const aiIndex = aiMsgIndex; // 保存索引供后续使用

      console.log("发送消息:", content, "session_id:", this.currentSessionId || 0, "关联新闻ID:", newsIds, "附件:", files);

      this.inputText = "";
      this.selectedNewsIds = [];
      this.attachedFiles = [];

      this.isStreaming = true;
      this.statusText = '正在连接...';
      this.scrollToBottom();

      // 3. 建立 WebSocket，连上后把 ChatMsg 发过去，随后逐帧接收回答
      // news_titles 与 news_ids 一起发：后端把标题存进 llm_refer_data，
      // 刷新后从历史消息里才能还原「参考了 N 篇文章」
      this.startChatStream({
        query: content,
        user_id: parseInt(this.userInfo.id),
        session_id: this.currentSessionId || 0,
        news_ids: newsIds,
        news_titles: llm_refer_data,
        files: files
      }, aiIndex);
    },
    toggleUserReference(index) {
      if (this.messageList[index]) {
        // 使用 $set 确保响应式更新
        this.$set(this.messageList[index], 'isReferencesExpanded', !this.messageList[index].isReferencesExpanded);
      }
    },
    getReferencedTitles() {
      if (!this.selectedNewsIds.length) return [];
      // 按用户勾选的先后顺序返回标题，和 news_ids 的顺序保持一致：
      // 界面上角标 1/2/3 的编号就是勾选顺序，引用列表也照这个顺序读更自然
      return this.selectedNewsIds
        .map(id => (this.recentHistory || []).find(item => item && String(item.id) === String(id)))
        .filter(Boolean)
        .map(item => item.title)
        .filter(title => !!title);
    },

    // ---- 消息操作行 ----

    // 该条 AI 回复是否展示操作行：内容已产出、没失败，且不是正在流式输出的最后一条
    canShowActions(msg, index) {
      if (!msg || msg.role !== 'assistant') return false;
      if (!msg.content || msg._failed) return false;
      return !(this.isStreaming && index === this.messageList.length - 1);
    },

    // 复制整条回复
    copyMessage(msg) {
      const text = (msg && msg.content) || '';
      if (!text) {
        uni.showToast({ title: '暂无可复制内容', icon: 'none' });
        return;
      }
      uni.setClipboardData({
        data: text,
        success: () => uni.showToast({ title: '已复制', icon: 'none' }),
        fail: () => uni.showToast({ title: '复制失败，请重试', icon: 'none' })
      });
    },

    // 点赞 / 点踩：互斥单选，再次点击取消
    toggleFeedback(index, type) {
      const msg = this.messageList[index];
      if (!msg || msg.role !== 'assistant') return;
      const next = msg.feedback === type ? '' : type;
      this.$set(msg, 'feedback', next);
      // TODO: 反馈上报接口就绪后在这里提交（type: like / dislike / ''）
    },

    // 重新生成：基于该条回复对应的上一轮提问再问一次，原回复保留、新回复追加在末尾
    async regenerateMessage(index) {
      if (this.isStreaming) {
        uni.showToast({ title: 'AI 正在回复，请稍候', icon: 'none' });
        return;
      }

      const msg = this.messageList[index];
      if (!msg || msg.role !== 'assistant') return;

      // 往回找这条回复对应的提问
      let userIndex = -1;
      for (let i = index - 1; i >= 0; i--) {
        if (this.messageList[i].role === 'user') {
          userIndex = i;
          break;
        }
      }
      if (userIndex < 0) {
        uni.showToast({ title: '没有可重新生成的提问', icon: 'none' });
        return;
      }

      if (!this.ensureLogin({ redirect: true })) return;
      if (!this.currentSessionId) {
        await this.createAndInitNewSession();
        if (!this.currentSessionId) return;
      }

      const userMsg = this.messageList[userIndex];
      const aiMsgIndex = this.messageList.length;
      this.$set(this.messageList, aiMsgIndex, {
        role: 'assistant',
        content: '',
        renderedHtml: '',
        reasoning: '',
        isReasoningExpanded: false,
        reasoningMs: 0,
        feedback: '',
        _dateLabel: userMsg._dateLabel || this.dateLabelOf(new Date()),
        llm_refer_data: [],
        created_time: this.formatMessageTime(new Date()),
        suggestions: [],
        sources: []
      });

      this.isStreaming = true;
      this.statusText = '正在连接...';
      this.scrollToBottom();

      this.startChatStream({
        query: userMsg.content,
        user_id: parseInt(this.userInfo.id),
        session_id: this.currentSessionId || 0,
        news_ids: userMsg._newsIds || [],
        news_titles: userMsg._newsTitles || userMsg.llm_refer_data || [],
        files: userMsg._files || []
      }, aiMsgIndex);
    },

    // ---- 时间分组 ----

    // 消息流按天分组：返回该条消息前面是否需要插入分组时间
    showDateDivider(index) {
      const msg = this.messageList[index];
      if (!msg || !msg._dateLabel) return false;
      if (index === 0) return true;
      return msg._dateLabel !== this.messageList[index - 1]._dateLabel;
    },

    // 消息分组标签：M月D日
    dateLabelOf(value) {
      const date = this.parseMessageTime(value);
      if (!date) return '';
      return `${date.getMonth() + 1}月${date.getDate()}日`;
    },

    // 会话分组标题：今天 / 昨天 / 前天 / M月D日 / YYYY年M月D日（跨年才带年份）
    sessionGroupLabel(value) {
      const date = this.parseMessageTime(value);
      if (!date) return '更早';

      const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const now = new Date();
      const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);

      if (diffDays <= 0) return '今天';
      if (diffDays === 1) return '昨天';
      if (diffDays === 2) return '前天';

      const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
      // 去年的 12月3日 和今年的 12月3日 不能混成一个分组
      return date.getFullYear() === now.getFullYear()
        ? monthDay
        : `${date.getFullYear()}年${monthDay}`;
    },

    // 会话项里补的时刻：只有「今天 / 昨天 / 前天」三组的标题不带时刻，才需要 HH:mm；
    // 更早的分组标题已经是完整日期，再显示一遍日期就是重复信息
    sessionClockText(value) {
      const date = this.parseMessageTime(value);
      if (!date) return '';

      const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const diffDays = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
      if (diffDays > 2) return '';

      const pad = n => String(n).padStart(2, '0');
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    },
    async loadUserInfo() {
      const userInfo = getUserInfo();
      console.log('用户信息：', userInfo);
      if (userInfo) {
        this.nikeName = userInfo.nickname;
        // 用户头像：优先用登录信息里的头像，没有就用项目内的默认头像
        this.avatar = userInfo.avatar || '/static/default-avatar.png';
        this.userInfo = userInfo;
      } else {
        this.userInfo = null;
      }
    },

    // 是否已登录：userInfo 和 token 必须都在。
    // 只有 userInfo 没有 token 是「半登录」脏状态（退出登录 / 上传 401 只清了 token 就会这样），
    // 这时候发请求后端一定回 401「未登录」，所以本地先拦住。
    // 本页所有接口都挂 Depends(get_current_user)，没登录留在页面上什么也做不了，直接回登录页。
    ensureLogin(options = {}) {
      const token = uni.getStorageSync('token');
      if (this.userInfo && this.userInfo.id && token) return true;

      // 半登录态顺手清干净，别让残留的 userInfo 继续误导其它页面
      clearLoginStatus();

      if (!options.silent) {
        uni.showToast({ title: '请先登录', icon: 'none' });
      }

      setTimeout(() => {
        uni.reLaunch({ url: '/pages/login/login' });
      }, options.silent ? 0 : 600);

      return false;
    },
    scrollToBottom() {
      // 使用 $nextTick 确保 DOM 更新后再滚动
      this.$nextTick(() => {
        // 增加一点延迟，确保内容渲染完成
        setTimeout(() => {
          this.scrollTop = 999999;
        }, 50);
      });
    },
    async initDefaultSession() {
      // 正在流式接收回答时不要把列表刷掉（例如从其他页面切回来触发 onShow）
      if (this.isStreaming) return;

      // 没登录 / 半登录态就别发请求了：后端每个 session 接口都挂 Depends(get_current_user)，
      // 发了也只会拿到 401「未登录」。ensureLogin 会顺手清掉脏登录态并回登录页
      if (!this.ensureLogin({ silent: true })) {
        console.log('未登录或缺少 token，跳过会话初始化');
        return;
      }

      try {
        showLoading('加载中...');

        // 1. 获取所有会话
        const res = await request({
          url: '/session/get_sessions',
          method: "GET",
          data: { user_id: parseInt(this.userInfo.id) }
        });

        if (res.code === 200 || res.code === '200') {
          const sessions = res.data || [];

          if (sessions && sessions.length > 0) {
            // 2. 按 update_time 降序排列，取第一个（最新的）
            const sorted = this.sortSessionsByTime(sessions);

            const latestSession = sorted[0];
            console.log('加载最新会话:', latestSession);

            // 3. 设置当前会话 ID 并加载消息
            this.currentSessionId = latestSession.id;

            // 更新侧边栏数据（可选，为了保持状态一致）
            this.sessionList = sorted;
            this.groupSessionsByDate(this.sessionList);

            // 4. 加载该会话的消息
            await this.loadSessionMessages(latestSession.id);
          } else {
            // 如果没有历史会话，则创建一个新会话
            console.log('无历史会话，创建新会话');
            await this.createAndInitNewSession();
          }
        } else {
          // 获取列表失败，降级处理：创建新会话
          console.warn('获取会话列表失败，创建新会话');
          await this.createAndInitNewSession();
        }
      } catch (err) {
        console.error('初始化会话失败:', err);
        // 401 已经由 request.js 统一提示并跳登录页了，这里再补一次「创建新会话」
        // 只会又撞一次 401，白刷两条错误日志
        if (err && err.isAuthError) return;
        // 其它异常（网络抖动等）降级创建新会话，保证用户可用
        await this.createAndInitNewSession();
      } finally {
        hideLoading();
      }
    },

    // 【新增】加载指定会话的消息
    async loadSessionMessages(sessionId) {
      if (!sessionId) return;

      try {
        const res = await request({
          url: '/chatMessage/get_by_session_id',
          method: "GET",
          data: { session_id: sessionId }
        });

        if (res.code === 200 || res.code === '200') {
          // 统一格式化时间 + 生成 renderedHtml
          this.messageList = this.decorateHistoryMessages(res.data || []);

          // 滚动到底部
          this.scrollToBottom();
          console.log('会话消息加载完成，数量:', this.messageList.length);
        } else {
          uni.showToast({ title: res.msg || '拉取会话消息失败', icon: 'none' });
          this.messageList = []; // 失败则清空
        }
      } catch (err) {
        console.error('Load Session Messages Error:', err);
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '网络请求失败', icon: 'none' });
        }
        this.messageList = [];
      }
    },

    // 【修改】创建新会话并初始化（不直接操作 messageList，由调用者决定）
    async createAndInitNewSession() {
      if (!this.ensureLogin({ redirect: true })) return;

      try {
        const res = await request({
          url: '/session/new_session',
          method: 'PUT',
          data: { user_id: parseInt(this.userInfo.id) }
        });

        if (res.code === 200 || res.code === '200') {
          this.currentSessionId = res.data.id;
          this.messageList = []; // 新会话当然没有消息
          console.log('新会话创建成功 ID:', this.currentSessionId);
        } else {
          uni.showToast({ title: res.msg || '创建新会话失败', icon: 'none' });
        }
      } catch (err) {
        console.error('New Session Error:', err);
        // 401 已由 request.js 统一处理，这里不要再叠一条「网络请求失败」误导排查
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '网络请求失败', icon: 'none' });
        }
      }
    },
    async newSession() {
      // 防连点：连点两次会创建两个空会话
      if (this.creatingSession) return;
      this.creatingSession = true;
      try {
        this.closeChatStream();
        this.messageList = [];
        this.currentSessionId = null;

        await this.createAndInitNewSession();
      } finally {
        this.creatingSession = false;
      }
    },

    // 抽屉里的「新建」：开空白会话并收起抽屉
    async createSessionFromDrawer() {
      await this.newSession();
      this.closeSidebar();
    },

    async getSessions() {
      if (this.showSidebar) {
        this.closeSidebar();
        return;
      }

      if (!this.ensureLogin({ redirect: true })) return;

      try {
        showLoading('加载中...');

        const res = await request({
          url: '/session/get_sessions',
          method: "GET",
          data: { user_id: parseInt(this.userInfo.id) }
        });

        if (res.code === 200 || res.code === '200') {
          this.sessionList = this.sortSessionsByTime(res.data || []);
          this.groupSessionsByDate(this.sessionList);
          this.showSidebar = true;
        } else {
          uni.showToast({ title: res.msg || '拉取会话列表失败', icon: 'none' });
        }

      } catch (err) {
        console.error('Get Sessions Error:', err);
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '网络请求失败', icon: 'none' });
        }
      } finally {
        hideLoading();
      }
    },

    // 会话按更新时间倒序：分组依赖顺序，接口不保证有序时先自己排一遍
    sortSessionsByTime(list) {
      return (list || []).slice().sort((a, b) => {
        const timeA = (this.parseMessageTime(a.update_time || a.created_time) || new Date(0)).getTime();
        const timeB = (this.parseMessageTime(b.update_time || b.created_time) || new Date(0)).getTime();
        return timeB - timeA;
      });
    },

    // 按日期分组会话
    groupSessionsByDate(list) {
      if (!list || list.length === 0) {
        this.groupedSessions = [];
        return;
      }

      const groups = [];
      let lastLabel = '';

      list.forEach(item => {
        const rawTime = item.update_time || item.created_time;
        const label = this.sessionGroupLabel(rawTime);

        // 时刻提前算好挂在副本上：模板里不用再解析一次时间，
        // 没有时刻的项（更早的分组）直接不渲染那一行
        const withTime = { ...item, _timeText: this.sessionClockText(rawTime) };

        if (label !== lastLabel) {
          groups.push({ label, items: [withTime] });
          lastLabel = label;
        } else {
          groups[groups.length - 1].items.push(withTime);
        }
      });

      this.groupedSessions = groups;
    },
    // --- 点击蒙版或会话项关闭侧边栏 ---
    closeSidebar() {
      // 收起抽屉时把气泡菜单和重命名弹窗一起收掉，避免下次打开还残留
      this.closeSessionMenu();
      if (this.renameVisible) this.cancelRename();
      this.showSidebar = false;
    },

    // --- 点击某个会话 ---
    async selectSession(session) {
      if (!session) return;
      this.closeSessionMenu();

      // 点当前会话：只收起抽屉，不重载（避免打断正在流式输出的回答）
      if (session.id === this.currentSessionId) {
        this.closeSidebar();
        return;
      }

      this.closeSidebar();

      if (!this.ensureLogin({ redirect: true })) return;

      this.closeChatStream();
      this.currentSessionId = session.id;
      console.log('选中会话:', session);

      showLoading('加载中...');
      try {
        const res = await request({
          url: '/chatMessage/get_by_session_id',
          method: "GET",
          data: { session_id: session.id }
        });
        if (res.code === 200 || res.code === '200') {
          this.messageList = this.decorateHistoryMessages(res.data || []);
          this.scrollToBottom();
        } else {
          uni.showToast({ title: res.msg || '拉取会话消息失败', icon: 'none' });
        }
      } catch (err) {
        console.error('Get Session Messages Error:', err);
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '网络请求失败', icon: 'none' });
        }
      } finally {
        hideLoading();
      }
    },

    // --- 会话项「…」气泡菜单 ---
    // 气泡贴着被点的「…」弹出：用 selectorQuery 量出按钮位置，默认放在按钮下方；
    // 下方空间不够时（列表靠底部的项）翻到按钮上方，避免被 tabBar / 屏幕底边裁掉。
    // 三端统一走查询，不依赖各端点击事件坐标的差异。
    openSessionMenu(session) {
      if (!session) return;
      // 这个点击带了 .stop，不会冒泡到页面根节点，这里手动收起「+」菜单
      this.closePlusMenu();

      // 再点同一个「…」= 收起
      if (this.sessionMenuVisible && this.sessionMenuSession && this.sessionMenuSession.id === session.id) {
        this.closeSessionMenu();
        return;
      }

      const rpx = n => uni.upx2px(n);
      const winInfo = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync();
      const windowWidth = winInfo.windowWidth;
      const windowHeight = winInfo.windowHeight;
      const popWidth = rpx(208);
      const gap = rpx(12);
      // 气泡高度：上下 padding 8rpx*2 + 两项 76rpx*2 + 中间分隔线 1rpx ≈ 170rpx
      const popHeight = rpx(170);

      // 查询是异步的：连点不同「…」时，只认最后一次查询的结果
      const seq = (this._sessionMenuSeq = (this._sessionMenuSeq || 0) + 1);

      const applyPosition = (rect, panelRect) => {
        if (this._sessionMenuSeq !== seq) return;

        if (!rect) {
          // 量不到（极端情况）：退回到抽屉上部，至少别让气泡跑到屏幕外
          this.sessionMenuStyle = { left: rpx(40) + 'px', top: rpx(200) + 'px' };
          this.sessionMenuCaretLeft = rpx(120) + 'px';
          this.sessionMenuPlacement = 'down';
          this.sessionMenuSession = session;
          this.sessionMenuVisible = true;
          return;
        }

        // 气泡右缘贴齐按钮右缘，并留一点余量；超出屏幕时再夹回来
        let left = rect.right - popWidth + rpx(8);
        left = Math.max(rpx(8), Math.min(left, windowWidth - popWidth - rpx(8)));

        // 可用边界：优先用抽屉面板的实际区域（H5 的 tabBar 会占掉底部一段，
        // 直接用 windowHeight 会把气泡放进 tabBar 下面被挡住）
        const boundaryTop = panelRect && typeof panelRect.top === 'number' ? panelRect.top : 0;
        const boundaryBottom = panelRect && typeof panelRect.bottom === 'number'
          ? panelRect.bottom
          : (windowHeight || 0);
        const edge = rpx(8);

        // 默认在按钮下方；放不下就翻到按钮上方
        let placement = 'down';
        let top = rect.bottom + gap;
        if (top + popHeight > boundaryBottom - edge) {
          const above = rect.top - gap - popHeight;
          if (above >= boundaryTop + edge) {
            placement = 'up';
            top = above;
          } else {
            // 上下都放不下（极端）：哪边空间大放哪边，再夹回边界内
            const spaceBelow = boundaryBottom - edge - (rect.bottom + gap);
            const spaceAbove = (rect.top - gap) - (boundaryTop + edge);
            if (spaceAbove > spaceBelow) {
              placement = 'up';
              top = Math.max(boundaryTop + edge, rect.top - gap - popHeight);
            } else {
              top = Math.min(rect.bottom + gap, boundaryBottom - edge - popHeight);
            }
          }
        }

        // 小三角对准「…」按钮中心，限制在气泡宽度内
        const buttonCenter = rect.left + rect.width / 2;
        let caretLeft = buttonCenter - left;
        caretLeft = Math.max(rpx(20), Math.min(caretLeft, popWidth - rpx(20)));

        this.sessionMenuStyle = { left: left + 'px', top: top + 'px' };
        this.sessionMenuCaretLeft = caretLeft + 'px';
        this.sessionMenuPlacement = placement;
        this.sessionMenuSession = session;
        this.sessionMenuVisible = true;
      };

      const query = uni.createSelectorQuery();
      query.select('#session-more-' + session.id).boundingClientRect();
      query.select('.drawer-panel').boundingClientRect();
      query.exec(results => {
        const rect = results && results[0];
        const panelRect = results && results[1];
        applyPosition(rect, panelRect);
      });
    },

    closeSessionMenu() {
      // 让未返回的查询失效，避免关掉后又被迟到的回调弹出来
      this._sessionMenuSeq = (this._sessionMenuSeq || 0) + 1;
      this.sessionMenuVisible = false;
      this.sessionMenuSession = null;
    },

    // 气泡里点「重命名」：收起气泡，打开重命名弹窗
    openRenameDialog() {
      const session = this.sessionMenuSession;
      this.closeSessionMenu();
      if (!session) return;
      this.renameSession = session;
      this.renameText = session.session_topic || '';
      this.renameVisible = true;
    },

    cancelRename() {
      this.renameVisible = false;
      this.renameSession = null;
      this.renameText = '';
      this.renameSubmitting = false;
    },

    // 重命名会话：PUT /session/rename_session，返回重命名后的完整会话对象（含刷新后的 update_time）
    async submitRename() {
      if (this.renameSubmitting) return;

      const session = this.renameSession;
      if (!session || !session.id) return;

      const topic = (this.renameText || '').trim();
      if (!topic) {
        uni.showToast({ title: '请输入会话标题', icon: 'none' });
        return;
      }
      if (topic.length > 255) {
        uni.showToast({ title: '标题最多 255 个字', icon: 'none' });
        return;
      }
      // 没改动就不用请求
      if (topic === (session.session_topic || '').trim()) {
        this.cancelRename();
        return;
      }

      this.renameSubmitting = true;
      showLoading('保存中...');
      try {
        const res = await request({
          url: '/session/rename_session',
          method: 'PUT',
          data: { session_id: session.id, session_topic: topic }
        });

        if (res && (res.code === 200 || res.code === '200')) {
          const updated = res.data && typeof res.data === 'object' ? res.data : {};
          // 合并后端返回的完整会话对象：update_time 变了，会话可能换到别的日期分组/顺序
          const merged = (this.sessionList || []).map(item => (
            item.id === session.id ? { ...item, ...updated, session_topic: updated.session_topic || topic } : item
          ));
          this.sessionList = this.sortSessionsByTime(merged);
          this.groupSessionsByDate(this.sessionList);
          uni.showToast({ title: '已重命名', icon: 'none' });
          this.cancelRename();
        } else {
          uni.showToast({ title: (res && res.msg) || '重命名失败', icon: 'none' });
        }
      } catch (err) {
        console.error('Rename Session Error:', err);
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '重命名失败', icon: 'none' });
        }
      } finally {
        hideLoading();
        this.renameSubmitting = false;
      }
    },

    // 删除会话：/delete_sessions（DELETE，body: { session_ids: [] }）
    async deleteSession(session) {
      this.closeSessionMenu();
      if (!session || !session.id) return;

      const topic = session.session_topic || '未命名会话';
      const confirmed = await new Promise(resolve => {
        uni.showModal({
          title: '删除会话',
          content: `确定删除「${topic}」吗？删除后不可恢复。`,
          confirmText: '删除',
          confirmColor: '#E5484D',
          cancelText: '取消',
          success: res => resolve(!!res.confirm),
          fail: () => resolve(false)
        });
      });
      if (!confirmed) return;

      showLoading('删除中...');
      try {
        const res = await request({
          url: '/delete_sessions',
          method: 'DELETE',
          data: { session_ids: [session.id] }
        });

        if (res && (res.code === 200 || res.code === '200')) {
          this.sessionList = (this.sessionList || []).filter(item => item.id !== session.id);
          this.groupSessionsByDate(this.sessionList);

          // 删掉的是当前会话：回到空白新会话
          if (this.currentSessionId === session.id) {
            this.closeChatStream();
            this.currentSessionId = null;
            this.messageList = [];
          }
          uni.showToast({ title: '已删除', icon: 'none' });
        } else {
          uni.showToast({ title: (res && res.msg) || '删除失败', icon: 'none' });
        }
      } catch (err) {
        console.error('Delete Session Error:', err);
        if (!(err && err.isAuthError)) {
          uni.showToast({ title: '删除失败', icon: 'none' });
        }
      } finally {
        hideLoading();
      }
    },
    // 把后端返回的时间安全地解析成 Date。
    // 后端给的是 Python 的 ISO 字符串，形如 2026-11-24T10:34:55.171674（6 位微秒，无时区）。
    // iOS Safari 只认 3 位小数、也不认空格分隔，直接 new Date() 会得到 Invalid Date，
    // 所以这里先做归一化再解析。
    parseMessageTime(value) {
      if (value === null || value === undefined || value === '') return null;
      if (value instanceof Date) {
        return isNaN(value.getTime()) ? null : value;
      }
      if (typeof value === 'number') {
        const fromNumber = new Date(value);
        return isNaN(fromNumber.getTime()) ? null : fromNumber;
      }

      let text = String(value).trim();
      if (!text) return null;

      // 1. 小数秒截断到 3 位（.171674 -> .171）
      text = text.replace(/(\.\d{3})\d+/, '$1');
      // 2. 'YYYY-MM-DD HH:mm:ss' 换成 'T' 分隔，兼容 iOS
      if (/^\d{4}-\d{2}-\d{2}\s+\d/.test(text)) {
        text = text.replace(/\s+/, 'T');
      }
      // 3. 只有日期没有时间时补上 00:00，避免被当成 UTC 解析而差 8 小时
      if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        text += 'T00:00:00';
      }

      const date = new Date(text);
      return isNaN(date.getTime()) ? null : date;
    },

    // 消息时间展示：今天只显示时分，昨天加“昨天”，今年显示月日，跨年才显示完整年月日。
    // 比直接甩一个 2026-11-24T10:34:55.171674 可读得多。
    formatMessageTime(value) {
      const date = this.parseMessageTime(value);
      if (!date) return '';

      const pad = n => String(n).padStart(2, '0');
      const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

      const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const now = new Date();
      // 按“自然日”算差值，避免用毫秒除法在跨月/夏令时上算错
      const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);

      if (diffDays <= 0) return hm;              // 今天（含设备时钟略快的未来时间）
      if (diffDays === 1) return `昨天 ${hm}`;
      if (date.getFullYear() === now.getFullYear()) {
        return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
      }
      return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
    },

    // 历史消息统一补上格式化后的展示时间 + 分组日期（服务端返回的是原始 ISO 字符串）
    decorateHistoryMessages(list) {
      return this.dedupeAdjacentUserMessages(list).map(m => {
        if (!m) return m;
        const rawTime = m.created_time || m.created_at;
        const decorated = {
          ...m,
          created_time: this.formatMessageTime(rawTime),
          _dateLabel: this.dateLabelOf(rawTime)
        };
        if (m.role === 'user') {
          // 引用文章：后端现在会存 llm_refer_data（标题）和 llm_refer_data_id（ID），
          // 这里做一次归一化，模板和「重新生成 / 重试」都依赖这两个数组。
          const referTitles = Array.isArray(m.llm_refer_data)
            ? m.llm_refer_data.filter(t => typeof t === 'string' && t.trim())
            : [];
          const referIds = Array.isArray(m.llm_refer_data_id) ? m.llm_refer_data_id : [];

          decorated.llm_refer_data = referTitles;
          decorated.llm_refer_data_id = referIds;
          decorated._newsIds = referIds.slice();
          decorated._newsTitles = referTitles.slice();
          decorated.isReferencesExpanded = false;

          // 历史消息的附件：后端若返回 files（地址列表或 {filename,url}），
          // 统一成 _fileItems，气泡上方的图片预览即可复用同一套渲染逻辑
          const historyFiles = Array.isArray(m.files)
            ? m.files
            : (Array.isArray(m.file_items) ? m.file_items : []);
          const fileItems = historyFiles
            .map(item => {
              if (!item) return null;
              if (typeof item === 'string') return { filename: '', url: item };
              return { filename: item.filename || '', url: item.url || item.filename || '' };
            })
            .filter(item => item && item.url);
          decorated._fileItems = fileItems;
          decorated._files = fileItems.map(item => item.url);

          // 存量消息兜底：协议加 news_titles 之前发出的消息只有 ID。
          // 如果本地「最近阅读」还能按 ID 找到全部标题，就顺手还原出来；
          // 找不到就保持空，不显示半截引用信息。
          if (!referTitles.length && referIds.length) {
            const localTitles = referIds.map(id => {
              const hit = (this.recentHistory || []).find(
                item => item && String(item.id) === String(id)
              );
              return hit && hit.title ? hit.title : '';
            });
            if (localTitles.every(title => !!title)) {
              decorated.llm_refer_data = localTitles;
              decorated._newsTitles = localTitles.slice();
            }
          }
        }
        if (m.role === 'assistant') {
          decorated.renderedHtml = this.renderMarkdownToHtml(m.content || '');
          decorated.feedback = '';

          // 思考内容（reasoning_content）：后端持久化后才会出现在历史里。
          // 现在 /chatMessage/get_by_session_id 并不返回该字段，所以这里先做兼容映射，
          // 后端一旦补上 reasoning_content（或 reasoning），历史消息就能自动显示，
          // 不需要再改前端。
          const reasoningText = m.reasoning_content || m.reasoning || '';
          decorated.reasoning = reasoningText;
          // 历史消息默认收起：一屏里堆几段长思考会把正文挤没，用户点开再看
          decorated.isReasoningExpanded = false;
          decorated.reasoningTouched = false;
          // 后端若存了思考耗时（毫秒）就用来显示「用时 N 秒」，没有就只显示「已深度思考」
          decorated.reasoningMs = Number(m.reasoning_ms || m.reasoning_time || 0) || 0;
        }
        return decorated;
      });
    }
  }
};